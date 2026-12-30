/**
 * Flow C: tenant reports a hazard. Steps 1-6 of the PRD flow, as a single
 * wizard screen with internal state (kept as one component rather than
 * router-driven sub-routes, since "saves drafts" (FR-05) means every step
 * transition is really just local state plus an optional draft POST, not
 * real navigation).
 */
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import { getTenantCaseContext, resolveTenantCaseContext, setTenantUnlinkedContext } from '../lib/tenant-context';
import { EmergencyBanner } from '../components/EmergencyBanner';
import { Field, Checkbox, ErrorSummary, Stepper } from '../components/Field';
import { IconCamera } from '../components/Icons';
import { HazardIcon } from '../components/HazardIcon';
import type { HazardCategory } from '../lib/types';

type WizardStep = 'hazard' | 'details' | 'photos' | 'review';
const STEP_ORDER: WizardStep[] = ['hazard', 'details', 'photos', 'review'];
const STEP_NAMES: Record<WizardStep, string> = {
  hazard: 'What is the problem',
  details: 'Tell us more',
  photos: 'Add photos',
  review: 'Check your report',
};

/**
 * HL-001: tenants choose a plain-English option. Each option maps to a
 * hazard category plus the tenant's "I think this is an emergency" flag
 * (DECISIONS.md D11). Staff still decide the real classification.
 */
interface HazardOption {
  readonly id: string;
  readonly title: string;
  readonly hint: string;
  readonly category: HazardCategory;
  readonly emergency: boolean;
}

const HAZARD_OPTIONS: readonly HazardOption[] = [
  { id: 'damp_mould', title: 'Damp and mould', hint: 'Black spots, a musty smell, peeling paint or wet walls', category: 'damp_mould', emergency: false },
  { id: 'water_leak', title: 'Water leak', hint: 'Water coming through a ceiling, wall or pipe', category: 'damp_mould', emergency: true },
  { id: 'gas_smell', title: 'Gas smell', hint: 'A smell of gas, or your carbon monoxide alarm has gone off', category: 'fire_explosion', emergency: true },
  { id: 'fire_risk', title: 'Fire safety problem', hint: 'A broken smoke alarm or fire door, or something that could catch fire', category: 'fire_explosion', emergency: false },
  { id: 'electrical_danger', title: 'Electrical danger', hint: 'Sparking sockets, burning smells or exposed wires', category: 'electrical', emergency: true },
  { id: 'no_heating', title: 'No heating or hot water', hint: 'Your boiler or heating has stopped working', category: 'excess_cold', emergency: true },
  { id: 'too_cold', title: 'Home is too cold', hint: 'Draughts, broken windows or heating that cannot keep the home warm', category: 'excess_cold', emergency: false },
  { id: 'too_hot', title: 'Home is too hot', hint: 'Rooms that overheat and you cannot cool them down', category: 'excess_heat', emergency: false },
  { id: 'falls', title: 'Risk of a fall', hint: 'Broken stairs, loose handrails, uneven floors or unsafe windows', category: 'falls', emergency: false },
  { id: 'structural_danger', title: 'Structural danger', hint: 'Cracks, a sagging ceiling, or something about to fall', category: 'structural_collapse', emergency: true },
  { id: 'hygiene', title: 'Pests, rubbish or drains', hint: 'Mice, rats or insects, blocked drains, or nowhere safe to keep rubbish', category: 'domestic_hygiene', emergency: false },
  { id: 'other_emergency', title: 'Other emergency', hint: 'Something else that could hurt someone', category: 'other_hhsrs', emergency: true },
];

const ROOMS = ['Bedroom', 'Bathroom', 'Kitchen', 'Living room', 'Hallway', 'Other'];
const DURATIONS = ['Less than a week', '1-4 weeks', '1-6 months', 'More than 6 months'];
const MAX_PHOTOS = 10;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface PhotoUpload {
  readonly id: string;
  readonly file: File;
  readonly url: string;
  readonly attachmentId?: string;
  readonly status: 'pending' | 'uploading' | 'checking' | 'checked' | 'error';
  readonly tip?: string;
}

export function ReportWizardPage() {
  // Read from session context (lib/tenant-context.ts) rather than as
  // component props — App.tsx renders this page via a plain <Route>
  // with no way to pass data through from TenantStartPage. A returning
  // tenant in a fresh browser session has no saved context, so it is
  // resolved from the API on mount.
  const [destination, setDestination] = useState(getTenantCaseContext);
  const [destinationLoaded, setDestinationLoaded] = useState(Boolean(destination.orgId || destination.unlinkedRepairsEmail));
  const [manualRepairsEmail, setManualRepairsEmail] = useState('');
  const { orgId } = destination;
  const unlinkedRepairsEmail = destination.unlinkedRepairsEmail ?? (manualRepairsEmail.trim() || undefined);
  const needsRepairsEmail = destinationLoaded && !destination.orgId && !destination.unlinkedRepairsEmail;
  const navigate = useNavigate();
  const [step, setStep] = useState<WizardStep>('hazard');
  const [hazardOptionId, setHazardOptionId] = useState<string | undefined>();
  const hazardOption = HAZARD_OPTIONS.find((o) => o.id === hazardOptionId);
  const [room, setRoom] = useState('');
  const [areaSize, setAreaSize] = useState('');
  const [duration, setDuration] = useState('');
  const [gettingWorse, setGettingWorse] = useState(false);
  const [higherHealthRisk, setHigherHealthRisk] = useState(false);
  const [description, setDescription] = useState('');
  const [previouslyReported, setPreviouslyReported] = useState(false);
  const [photos, setPhotos] = useState<PhotoUpload[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | undefined>();
  const headingRef = useRef<HTMLHeadingElement>(null);

  const isEmergency = hazardOption?.emergency ?? false;
  const stepIndex = STEP_ORDER.indexOf(step) + 1;

  useEffect(() => {
    if (destinationLoaded) return;
    let cancelled = false;
    resolveTenantCaseContext()
      .then((ctx) => {
        if (!cancelled) setDestination(ctx);
      })
      .catch(() => undefined) // fall through to asking the tenant for their landlord's email
      .finally(() => {
        if (!cancelled) setDestinationLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [destinationLoaded]);

  // Move focus to the new heading on every step change, so screen-reader
  // and keyboard users land at the top of the new content.
  useEffect(() => {
    headingRef.current?.focus();
    window.scrollTo({ top: 0 });
  }, [step]);

  // Revoke preview URLs when photos are removed or the page unmounts.
  const urls = useMemo(() => photos.map((p) => p.url), [photos]);
  useEffect(() => () => urls.forEach((u) => URL.revokeObjectURL(u)), [urls]);

  function goTo(next: WizardStep): void {
    setErrors({});
    setFormError(undefined);
    setStep(next);
  }

  function addPhotos(files: FileList | null): void {
    if (!files) return;
    const room_ = MAX_PHOTOS - photos.length;
    const accepted = Array.from(files)
      .filter((f) => ['image/jpeg', 'image/png', 'image/heic'].includes(f.type) || f.name.toLowerCase().endsWith('.heic'))
      .slice(0, room_)
      .map((file) => ({ id: `${file.name}-${file.size}-${Math.random()}`, file, url: URL.createObjectURL(file), status: 'pending' as const }));
    setPhotos((prev) => [...prev, ...accepted]);
  }

  function removePhoto(id: string): void {
    setPhotos((prev) => prev.filter((p) => p.id !== id));
  }

  async function uploadAndCheckPhoto(photo: PhotoUpload, caseId: string): Promise<void> {
    const update = (patch: Partial<PhotoUpload>) => setPhotos((prev) => prev.map((p) => (p.id === photo.id ? { ...p, ...patch } : p)));
    update({ status: 'uploading' });
    try {
      const mimeType = photo.file.type || 'image/heic';
      const presign = await api.post<{ attachmentId: string; s3Key: string; uploadUrl: string }>(`/cases/${caseId}/attachments/presign`, {
        mimeType,
      });
      await fetch(presign.uploadUrl, { method: 'PUT', body: photo.file, headers: { 'Content-Type': mimeType } });
      await api.post(`/cases/${caseId}/attachments/confirm`, { attachmentId: presign.attachmentId, s3Key: presign.s3Key, mimeType });
      update({ status: 'checking', attachmentId: presign.attachmentId });

      // AC-09: if this call fails/times out, the report has ALREADY been
      // accepted (the case + attachment are already persisted above) — AI
      // is purely additive, never a submission gate.
      try {
        const ai = await api.post<{ skipped: boolean; result?: { tenant_tip: string } }>(
          `/cases/${caseId}/attachments/${presign.attachmentId}/ai-check?s3Key=${encodeURIComponent(presign.s3Key)}&mimeType=${encodeURIComponent(mimeType)}`,
        );
        const tip = ai.skipped ? undefined : ai.result?.tenant_tip;
        update(tip ? { status: 'checked', tip } : { status: 'checked' });
      } catch {
        update({ status: 'checked' });
      }
    } catch {
      update({ status: 'error' });
    }
  }

  function submitHazard(e: FormEvent): void {
    e.preventDefault();
    if (!hazardOption) {
      setErrors({ hazard: 'Choose the problem that best describes it' });
      return;
    }
    goTo('details');
  }

  function submitDetails(e: FormEvent): void {
    e.preventDefault();
    if (!room) {
      setErrors({ room: 'Choose the room, or "Other" if it is somewhere else' });
      return;
    }
    goTo('photos');
  }

  async function handleSubmit(): Promise<void> {
    if (!hazardOption) return;
    if (!destinationLoaded) {
      setFormError('Still checking where to send your report. Please try again in a moment.');
      return;
    }
    if (!orgId && !unlinkedRepairsEmail) {
      setErrors({ landlordEmail: "Enter your landlord's repairs email, like repairs@example.co.uk" });
      return;
    }
    if (needsRepairsEmail && !EMAIL_RE.test(manualRepairsEmail.trim())) {
      setErrors({ landlordEmail: "Enter a real email address, like repairs@example.co.uk" });
      return;
    }
    if (needsRepairsEmail) setTenantUnlinkedContext(manualRepairsEmail.trim());
    setSubmitting(true);
    setFormError(undefined);
    try {
      const result = await api.post<{ caseId: string }>('/cases', {
        hazardCategory: hazardOption.category,
        reportedAsEmergency: hazardOption.emergency,
        ...(orgId ? { orgId } : { unlinkedRepairsEmail }),
        room,
        ...(areaSize.trim() ? { areaSize: areaSize.trim() } : {}),
        ...(duration ? { duration } : {}),
        gettingWorse,
        higherHealthRisk,
        description: description.trim(),
        previouslyReported,
      });

      // Photos upload AFTER the report is accepted — PRD Flow C step 6
      // sets the awareness timestamp and starts the clocks on submission
      // itself, so a slow/failed photo upload must never delay that moment.
      await Promise.all(photos.map((p) => uploadAndCheckPhoto(p, result.caseId)));

      // Pre-generate the staff-facing AI summary (PRD section 7 item 2) so
      // it's ready when staff open the case. Fire-and-forget: the tenant
      // never waits on it and never sees its text.
      if (orgId) void api.post(`/cases/${result.caseId}/ai-summary`).catch(() => undefined);

      navigate(`/cases/${result.caseId}`);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'We could not send your report. Please try again.');
      setSubmitting(false);
    }
  }

  const header = (
    <div className="stack-5">
      {step !== 'hazard' && (
        <button type="button" className="back-link" onClick={() => goTo(STEP_ORDER[stepIndex - 2]!)}>
          Back
        </button>
      )}
      <Stepper current={stepIndex} total={STEP_ORDER.length} label={STEP_NAMES[step]} />
    </div>
  );

  if (step === 'hazard') {
    return (
      <main className="page page--narrow">
        <form className="stack-6" onSubmit={submitHazard} noValidate>
          {header}
          <fieldset className={`field${errors['hazard'] ? ' field--error' : ''}`} aria-describedby={errors['hazard'] ? 'hazard-error' : undefined}>
            <legend className="field__label" style={{ padding: 0 }}>
              <h1 className="t-display" ref={headingRef} tabIndex={-1}>
                What's the problem?
              </h1>
            </legend>
            <p className="field__hint">Choose the one that fits best. You can describe it in your own words later.</p>
            {errors['hazard'] && (
              <p className="field__error error-message" id="hazard-error">
                <span className="visually-hidden">Error: </span>
                {errors['hazard']}
              </p>
            )}
            <div className="field__control choice-grid">
              {HAZARD_OPTIONS.map((option) => (
                <label key={option.id} className="choice">
                  <input
                    type="radio"
                    name="hazard"
                    className="visually-hidden"
                    checked={hazardOptionId === option.id}
                    onChange={() => {
                      setHazardOptionId(option.id);
                      setErrors({});
                    }}
                  />
                  <span className="choice__radio" aria-hidden="true" />
                  <HazardIcon category={option.category} emergency={option.emergency} />
                  <span>
                    <span className="choice__title">
                      {option.title}
                      {option.emergency && <span className="choice__tag">Emergency</span>}
                    </span>
                    <span className="choice__hint">{option.hint}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          {isEmergency && <EmergencyBanner />}
          <div className="btn-row">
            <button type="submit" className="btn btn--primary">
              Continue
            </button>
          </div>
        </form>
      </main>
    );
  }

  if (step === 'details') {
    return (
      <main className="page page--narrow">
        <form className="stack-6" onSubmit={submitDetails} noValidate>
          {header}
          {isEmergency && <EmergencyBanner />}
          <h1 className="t-h1" ref={headingRef} tabIndex={-1}>
            Tell us more
          </h1>
          <div>
            <Field label="Which room?" error={errors['room']}>
              {({ id, describedBy, invalid }) => (
                <div className="select-wrap">
                  <select
                    id={id}
                    className="select"
                    value={room}
                    onChange={(e) => setRoom(e.target.value)}
                    aria-describedby={describedBy}
                    aria-invalid={invalid}
                  >
                    <option value="">Choose a room</option>
                    {ROOMS.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </Field>
            <Field label="Roughly how big is the affected area?" hint="For example, the size of a dinner plate or a door" optional>
              {({ id, describedBy }) => (
                <input id={id} className="input" value={areaSize} onChange={(e) => setAreaSize(e.target.value)} aria-describedby={describedBy} />
              )}
            </Field>
            <Field label="How long has this been happening?" optional>
              {({ id, describedBy }) => (
                <div className="select-wrap">
                  <select id={id} className="select" value={duration} onChange={(e) => setDuration(e.target.value)} aria-describedby={describedBy}>
                    <option value="">Choose</option>
                    {DURATIONS.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </Field>
            <fieldset className="checkbox-group field" style={{ border: 0 }}>
              <legend className="field__label" style={{ padding: 0 }}>
                Tick any that apply
              </legend>
              <div className="field__control">
                <Checkbox checked={gettingWorse} onChange={setGettingWorse}>
                  It's getting worse
                </Checkbox>
                <Checkbox
                  checked={higherHealthRisk}
                  onChange={setHigherHealthRisk}
                  hint="For example a child under 5, someone over 65, pregnancy, or a breathing condition"
                >
                  Someone at home may be at higher health risk
                </Checkbox>
                <Checkbox checked={previouslyReported} onChange={setPreviouslyReported}>
                  I've already reported this before
                </Checkbox>
              </div>
            </fieldset>
            <Field label="Anything else to add?" hint="In your own words. What it looks like, when it started, what you've tried." optional>
              {({ id, describedBy }) => (
                <textarea id={id} className="textarea" value={description} onChange={(e) => setDescription(e.target.value)} aria-describedby={describedBy} />
              )}
            </Field>
          </div>
          <div className="btn-row">
            <button type="submit" className="btn btn--primary">
              Continue
            </button>
          </div>
        </form>
      </main>
    );
  }

  if (step === 'photos') {
    const full = photos.length >= MAX_PHOTOS;
    return (
      <main className="page page--narrow">
        <div className="stack-6">
          {header}
          <div className="stack-3">
            <h1 className="t-h1" ref={headingRef} tabIndex={-1}>
              Add some photos
            </h1>
            <p className="t-body" style={{ color: 'var(--ink-2)' }}>
              Photos help your landlord understand the problem straight away. Try to take:
            </p>
            <ul className="t-body" style={{ paddingLeft: 24, color: 'var(--ink-2)' }}>
              <li>one wide shot of the whole room</li>
              <li>one close-up of the problem</li>
              <li>one of where it seems to start</li>
            </ul>
            <p className="t-hint">Try not to include people in your photos.</p>
          </div>

          {!full && (
            <label className="dropzone">
              <input
                type="file"
                className="dropzone__input"
                accept="image/jpeg,image/png,image/heic,.heic"
                multiple
                onChange={(e) => {
                  addPhotos(e.target.files);
                  e.target.value = '';
                }}
              />
              <span className="dropzone__icon" aria-hidden="true">
                <IconCamera />
              </span>
              <span className="dropzone__title">Take or choose photos</span>
              <span className="t-hint">
                JPEG, PNG or HEIC, up to 10 MB each. {MAX_PHOTOS - photos.length} of {MAX_PHOTOS} left.
              </span>
            </label>
          )}

          {photos.length > 0 && (
            <ul className="photo-grid" aria-label={`${photos.length} photo${photos.length === 1 ? '' : 's'} added`}>
              {photos.map((p, i) => (
                <li key={p.id} className="photo">
                  <img className="photo__img" src={p.url} alt={`Photo ${i + 1}`} />
                  <div className="photo__body">
                    <span className="photo__name">Photo {i + 1}</span>
                    <button type="button" className="btn--link photo__remove" onClick={() => removePhoto(p.id)}>
                      Remove<span className="visually-hidden"> photo {i + 1}</span>
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}

          <div className="btn-row">
            <button type="button" className="btn btn--primary" onClick={() => goTo('review')}>
              Continue
            </button>
            {photos.length === 0 && (
              <button type="button" className="btn btn--link" onClick={() => goTo('review')}>
                Skip photos for now
              </button>
            )}
          </div>
        </div>
      </main>
    );
  }

  // review
  const changeLink = (target: WizardStep, what: string) => (
    <button type="button" className="btn--link summary-list__action" style={{ minHeight: 0 }} onClick={() => goTo(target)}>
      Change<span className="visually-hidden"> {what}</span>
    </button>
  );
  const ticks = [
    gettingWorse && "It's getting worse",
    higherHealthRisk && 'Someone at home may be at higher health risk',
    previouslyReported && 'Reported before',
  ].filter(Boolean) as string[];

  return (
    <main className="page page--narrow">
      <div className="stack-6">
        {header}
        <div className="stack-3">
          <h1 className="t-h1" ref={headingRef} tabIndex={-1}>
            Check your report
          </h1>
          <p className="t-body" style={{ color: 'var(--ink-2)' }}>
            {orgId
              ? 'This goes straight to your landlord. Their time limit for dealing with it starts when you send it.'
              : unlinkedRepairsEmail
                ? `We'll email this to ${unlinkedRepairsEmail}. Their time limit starts when it arrives.`
                : 'Check everything is right before you send it.'}
          </p>
        </div>

        {formError && <ErrorSummary title="Your report has not been sent">{formError}</ErrorSummary>}

        {needsRepairsEmail && (
          <div className="card stack-3">
            <h2 className="t-h3">Where should we send it?</h2>
            <p className="t-hint">We couldn't find your landlord on your account. We'll email your report to them, and you can follow it here.</p>
            <Field label="Your landlord's repairs email" error={errors['landlordEmail']}>
              {({ id, describedBy, invalid }) => (
                <input
                  id={id}
                  type="email"
                  className="input"
                  value={manualRepairsEmail}
                  onChange={(e) => setManualRepairsEmail(e.target.value)}
                  aria-describedby={describedBy}
                  aria-invalid={invalid}
                  autoComplete="off"
                />
              )}
            </Field>
          </div>
        )}

        <dl className="summary-list">
          <div className="summary-list__row">
            <dt className="summary-list__key">Problem</dt>
            <dd className="summary-list__value">{hazardOption?.title}</dd>
            <dd>{changeLink('hazard', 'problem')}</dd>
          </div>
          <div className="summary-list__row">
            <dt className="summary-list__key">Room</dt>
            <dd className="summary-list__value">{room || 'Not given'}</dd>
            <dd>{changeLink('details', 'room')}</dd>
          </div>
          <div className="summary-list__row">
            <dt className="summary-list__key">How big</dt>
            <dd className="summary-list__value">{areaSize.trim() || 'Not given'}</dd>
            <dd>{changeLink('details', 'size')}</dd>
          </div>
          <div className="summary-list__row">
            <dt className="summary-list__key">How long</dt>
            <dd className="summary-list__value">{duration || 'Not given'}</dd>
            <dd>{changeLink('details', 'how long')}</dd>
          </div>
          {ticks.length > 0 && (
            <div className="summary-list__row">
              <dt className="summary-list__key">Also</dt>
              <dd className="summary-list__value">
                {ticks.map((t) => (
                  <span key={t} style={{ display: 'block' }}>
                    {t}
                  </span>
                ))}
              </dd>
              <dd>{changeLink('details', 'extra details')}</dd>
            </div>
          )}
          {description.trim() && (
            <div className="summary-list__row">
              <dt className="summary-list__key">Your words</dt>
              <dd className="summary-list__value">{description.trim()}</dd>
              <dd>{changeLink('details', 'description')}</dd>
            </div>
          )}
          <div className="summary-list__row">
            <dt className="summary-list__key">Photos</dt>
            <dd className="summary-list__value">{photos.length === 0 ? 'None' : `${photos.length} added`}</dd>
            <dd>{changeLink('photos', 'photos')}</dd>
          </div>
        </dl>

        {isEmergency && <EmergencyBanner />}

        <div className="btn-row">
          <button
            type="button"
            className="btn btn--primary"
            onClick={() => {
              if (!submitting) void handleSubmit();
            }}
            aria-busy={submitting}
            style={{ minWidth: 200 }}
          >
            {submitting ? 'Sending…' : 'Send report'}
          </button>
        </div>
      </div>
    </main>
  );
}
