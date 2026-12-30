/**
 * HL-002: staff log a hazard report that reached the landlord by another
 * route (phone, letter, visit, contractor, letter of claim, Ombudsman...).
 *
 * The legal clock starts when the landlord became AWARE, so staff enter that
 * date and time (default: now). If it was more than 1 working day ago, the
 * API asks for a reason. The time it was logged is recorded separately and
 * both show on the timeline. Tenant contact details and reporter names are
 * not collected (DECISIONS.md D14).
 */
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import { Field, Checkbox, ErrorSummary } from '../components/Field';
import { HazardIcon } from '../components/HazardIcon';
import { HAZARD_CATEGORY_LABELS, type HazardCategory } from '../lib/types';
import { CHANNEL_LABELS, REPORTER_LABELS, STAFF_CHANNELS } from '../lib/channel-labels';

interface PropertyOption {
  readonly propertyId: string;
  readonly addressLines: readonly string[];
  readonly postcode: string;
  readonly unitRef?: string;
}

/** Staff wording for the categories (the tenant wizard uses plain-English options). */
const STAFF_CATEGORY_LABELS: Record<HazardCategory, string> = {
  damp_mould: 'Damp and mould',
  excess_cold: 'Excess cold',
  excess_heat: 'Excess heat',
  falls: 'Falls',
  structural_collapse: 'Structural collapse',
  fire_explosion: 'Fire or explosion (including gas)',
  electrical: 'Electrical hazard',
  domestic_hygiene: 'Domestic hygiene, pests or refuse',
  other_hhsrs: 'Something else dangerous (emergencies only)',
};
const CATEGORIES = Object.keys(HAZARD_CATEGORY_LABELS) as HazardCategory[];
const REPORTER_ROLES = Object.keys(REPORTER_LABELS);

/** "YYYY-MM-DDTHH:mm" in the browser's local time, for <input type="datetime-local">. */
function localNow(): string {
  const d = new Date();
  d.setSeconds(0, 0);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function StaffLogReportPage({ orgId }: { orgId: string }) {
  const navigate = useNavigate();
  const [properties, setProperties] = useState<PropertyOption[]>([]);
  const [loadError, setLoadError] = useState<string | undefined>();
  const [propertyId, setPropertyId] = useState('');
  const [channel, setChannel] = useState('phone');
  const [awareness, setAwareness] = useState(localNow);
  const [awarenessReason, setAwarenessReason] = useState('');
  const [reporterRole, setReporterRole] = useState('tenant');
  const [category, setCategory] = useState<HazardCategory | ''>('');
  const [emergency, setEmergency] = useState(false);
  const [description, setDescription] = useState('');
  const [gettingWorse, setGettingWorse] = useState(false);
  const [higherHealthRisk, setHigherHealthRisk] = useState(false);
  const [previouslyReported, setPreviouslyReported] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | undefined>();
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    api
      .get<{ properties: PropertyOption[] }>(`/orgs/${orgId}/properties`)
      .then((r) => setProperties(r.properties))
      .catch(() => setLoadError('We could not load your properties. Refresh the page to try again.'));
  }, [orgId]);

  const awarenessDate = awareness ? new Date(awareness) : undefined;
  const hoursAgo = awarenessDate ? (Date.now() - awarenessDate.getTime()) / 3_600_000 : 0;
  // A hint only; the API decides using working days and bank holidays.
  const mayNeedReason = hoursAgo > 24;
  const isEmergency = emergency || category === 'other_hhsrs';

  async function uploadAttachment(caseId: string, file: File): Promise<boolean> {
    try {
      const mimeType = file.type || 'application/octet-stream';
      const presign = await api.post<{ attachmentId: string; s3Key: string; uploadUrl: string }>(`/cases/${caseId}/attachments/presign`, { mimeType });
      await fetch(presign.uploadUrl, { method: 'PUT', body: file, headers: { 'Content-Type': mimeType } });
      await api.post(`/cases/${caseId}/attachments/confirm`, { attachmentId: presign.attachmentId, s3Key: presign.s3Key, mimeType });
      return true;
    } catch {
      return false;
    }
  }

  async function submit(e: FormEvent): Promise<void> {
    e.preventDefault();
    const next: Record<string, string> = {};
    if (!propertyId) next['property'] = 'Choose the property';
    if (!awarenessDate || Number.isNaN(awarenessDate.getTime())) next['awareness'] = 'Enter when your organisation first heard about it';
    else if (awarenessDate.getTime() > Date.now() + 120_000) next['awareness'] = 'This cannot be in the future';
    if (!category) next['category'] = 'Choose the hazard';
    setErrors(next);
    if (Object.keys(next).length > 0 || !awarenessDate || !category) return;

    setSubmitting(true);
    setFormError(undefined);
    try {
      const result = await api.post<{ caseId: string }>(`/orgs/${orgId}/cases`, {
        propertyId,
        channel,
        awarenessAt: awarenessDate.toISOString(),
        ...(awarenessReason.trim() ? { awarenessReason: awarenessReason.trim() } : {}),
        reportedBy: { role: reporterRole },
        hazardCategory: category,
        reportedAsEmergency: isEmergency,
        description: description.trim(),
        householdFlags: { gettingWorse, higherHealthRisk, previouslyReported },
      });
      // The case and its clocks exist now; a failed upload never undoes that.
      const uploaded = await Promise.all(files.map((f) => uploadAttachment(result.caseId, f)));
      if (uploaded.includes(false)) window.alert('The report was logged, but some files could not be uploaded. Add them again from the case page.');
      navigate(`/cases/${result.caseId}`);
    } catch (err) {
      const message = err instanceof ApiError ? String(err.message) : 'We could not log this report. Please try again.';
      if (/awarenessReason/.test(message)) setErrors({ reason: 'Say why this is being recorded now. It was more than a working day ago, or before the property was added.' });
      setFormError(message);
      setSubmitting(false);
    }
  }

  return (
    <main className="page page--narrow">
      <form className="stack-6" onSubmit={(e) => void submit(e)} noValidate>
        <Link to={`/landlord/dashboard?orgId=${orgId}`} className="back-link">
          All cases
        </Link>
        <div className="stack-2">
          <h1 className="s-h1">Log a report</h1>
          <p className="s-meta">
            For a problem reported by phone, letter, email, on a visit, by a contractor, a representative, a solicitor or the Ombudsman. The time
            limits start from when your organisation first heard about it, not from when you type it in.
          </p>
        </div>

        {loadError && <p className="error-message">{loadError}</p>}
        {formError && <ErrorSummary title="The report has not been logged">{formError}</ErrorSummary>}

        <div>
          <Field label="Property" error={errors['property']}>
            {({ id, describedBy, invalid }) => (
              <div className="select-wrap">
                <select id={id} className="select" value={propertyId} onChange={(e) => setPropertyId(e.target.value)} aria-describedby={describedBy} aria-invalid={invalid}>
                  <option value="">Choose a property</option>
                  {properties.map((p) => (
                    <option key={p.propertyId} value={p.propertyId}>
                      {[p.unitRef, ...p.addressLines, p.postcode].filter(Boolean).join(', ')}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </Field>

          <Field label="How did it reach us?">
            {({ id, describedBy }) => (
              <div className="select-wrap">
                <select id={id} className="select" value={channel} onChange={(e) => setChannel(e.target.value)} aria-describedby={describedBy}>
                  {STAFF_CHANNELS.map((c) => (
                    <option key={c} value={c}>
                      {CHANNEL_LABELS[c]}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </Field>
          {channel === 'letter_of_claim' && (
            <p className="s-meta">A letter of claim is “Day Zero”: enter the date and time it was received.</p>
          )}

          <Field label="Who reported it?">
            {({ id, describedBy }) => (
              <div className="select-wrap">
                <select id={id} className="select" value={reporterRole} onChange={(e) => setReporterRole(e.target.value)} aria-describedby={describedBy}>
                  {REPORTER_ROLES.map((r) => (
                    <option key={r} value={r}>
                      {REPORTER_LABELS[r]}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </Field>

          <Field
            label="When did we first hear about it?"
            hint="Your local time. Use the time of the call, visit or letter, not the time you are typing this in."
            error={errors['awareness']}
          >
            {({ id, describedBy, invalid }) => (
              <input
                id={id}
                type="datetime-local"
                className="input"
                value={awareness}
                max={localNow()}
                onChange={(e) => setAwareness(e.target.value)}
                aria-describedby={describedBy}
                aria-invalid={invalid}
              />
            )}
          </Field>

          <Field
            label="Why is it being logged now?"
            hint="Needed if we heard about it more than a working day ago. It is shown on the case next to both times."
            optional={!mayNeedReason}
            error={errors['reason']}
          >
            {({ id, describedBy, invalid }) => (
              <textarea id={id} className="textarea" rows={3} value={awarenessReason} onChange={(e) => setAwarenessReason(e.target.value)} aria-describedby={describedBy} aria-invalid={invalid} />
            )}
          </Field>
        </div>

        <fieldset className={`field${errors['category'] ? ' field--error' : ''}`} style={{ border: 0, padding: 0 }}>
          <legend className="field__label" style={{ padding: 0 }}>
            What is the hazard?
          </legend>
          {errors['category'] && <p className="field__error error-message">{errors['category']}</p>}
          <div className="field__control choice-grid">
            {CATEGORIES.map((c) => (
              <label key={c} className="choice">
                <input type="radio" name="category" className="visually-hidden" checked={category === c} onChange={() => setCategory(c)} />
                <span className="choice__radio" aria-hidden="true" />
                <HazardIcon category={c} emergency={c === 'other_hhsrs'} />
                <span className="choice__title">{STAFF_CATEGORY_LABELS[c]}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <Checkbox checked={isEmergency} onChange={setEmergency} hint="This records how it was reported. You decide how serious it is on the case page.">
          Reported as an emergency
        </Checkbox>

        {isEmergency && (
          <section className="emergency" role="region" aria-label="Emergency">
            <div className="emergency__head">
              <span className="emergency__icon" aria-hidden="true">
                !
              </span>
              <h2 className="emergency__title">This may be an emergency</h2>
            </div>
            <p className="emergency__strong">If anyone is in danger right now, tell them to call 999.</p>
            <p>Emergencies must be checked and made safe within 24 hours of when we first heard about them. Send someone straight away.</p>
          </section>
        )}

        <div>
          <Field label="What were we told?" hint="The details as reported: where it is, how long, how bad they say it is." optional>
            {({ id, describedBy }) => (
              <textarea id={id} className="textarea" rows={5} value={description} onChange={(e) => setDescription(e.target.value)} aria-describedby={describedBy} />
            )}
          </Field>
          <fieldset className="checkbox-group field" style={{ border: 0 }}>
            <legend className="field__label" style={{ padding: 0 }}>
              Tick any that apply
            </legend>
            <div className="field__control">
              <Checkbox checked={gettingWorse} onChange={setGettingWorse}>
                It is getting worse
              </Checkbox>
              <Checkbox checked={higherHealthRisk} onChange={setHigherHealthRisk} hint="For example a child under 5, someone over 65, pregnancy, or a breathing condition">
                Someone in the household may be at higher health risk
              </Checkbox>
              <Checkbox checked={previouslyReported} onChange={setPreviouslyReported}>
                It has been reported before
              </Checkbox>
            </div>
          </fieldset>
          <Field label="Photos and documents" hint="JPEG, PNG, HEIC or PDF (for example a letter of claim), up to 10 MB each." optional>
            {({ id, describedBy }) => (
              <input
                id={id}
                type="file"
                className="input"
                multiple
                accept="image/jpeg,image/png,image/heic,.heic,application/pdf"
                onChange={(e) => setFiles(Array.from(e.target.files ?? []).slice(0, 10))}
                aria-describedby={describedBy}
              />
            )}
          </Field>
        </div>

        <div className="btn-row">
          <button type="submit" className="btn btn--primary" aria-busy={submitting} disabled={submitting}>
            {submitting ? 'Logging…' : 'Log report'}
          </button>
        </div>
      </form>
    </main>
  );
}
