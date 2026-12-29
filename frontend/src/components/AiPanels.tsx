/**
 * Staff-only AI panels (PRD section 7):
 *  - AiSummaryPanel: the staff-facing report summary, labelled "AI summary,
 *    check against photos". Descriptive only; staff classify.
 *  - InvestigationForm: the findings that feed the written summary.
 *  - WrittenSummaryForm: the Awaab's Law written summary, optionally started
 *    from an AI draft. Nothing is sent until staff press "Send".
 */
import { useEffect, useState } from 'react';
import { api, ApiError } from '../lib/api';
import { Field } from './Field';
// Same renderer the server uses (pure, no imports), so the preview is exactly what is given and hashed.
import {
  ACTION_KINDS,
  FREE_TEXT_SECTIONS,
  findPlaceholders,
  londonLongDate,
  renderWrittenSummary,
  type ActionKind,
  type FreeTextSection,
  type WrittenSummaryInput,
} from '../../../backend/src/notifications/written-summary-template';

interface AiSummaryView {
  readonly label: string;
  readonly summary: string;
  readonly keyFacts: readonly string[];
  readonly photoObservations: readonly string[];
  readonly modelId: string;
  readonly generatedAt: string;
  readonly photoCount: number;
}

type SummaryResponse = { status: 'ready'; result: AiSummaryView } | { status: 'unavailable'; reason?: string };

export function AiSummaryPanel({ caseId }: { caseId: string }) {
  const [state, setState] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const [summary, setSummary] = useState<AiSummaryView | undefined>();

  async function load(): Promise<void> {
    setState('loading');
    try {
      const res = await api.post<SummaryResponse>(`/cases/${caseId}/ai-summary`);
      if (res.status === 'ready') {
        setSummary(res.result);
        setState('ready');
      } else {
        setState('unavailable');
      }
    } catch {
      setState('unavailable');
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [caseId]);

  return (
    <section className="card stack-3 ai-panel" aria-labelledby="ai-summary-heading">
      <div className="ai-panel__head">
        <h2 className="panel-title" id="ai-summary-heading">
          Report summary
        </h2>
        <span className="badge badge--attention">AI summary, check against photos</span>
      </div>
      {state === 'loading' && <p className="s-meta">Summarising the report…</p>}
      {state === 'unavailable' && (
        <div className="stack-2">
          <p className="s-meta">No AI summary is available for this report. Read the tenant's answers and photos in the chronology.</p>
          <div className="btn-row">
            <button type="button" className="btn btn--secondary" onClick={() => void load()}>
              Try again
            </button>
          </div>
        </div>
      )}
      {state === 'ready' && summary && (
        <div className="stack-3">
          <p className="t-body">{summary.summary}</p>
          {summary.keyFacts.length > 0 && (
            <div className="stack-1">
              <p className="s-meta">From the tenant's answers</p>
              <ul className="ai-panel__list">
                {summary.keyFacts.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
            </div>
          )}
          {summary.photoObservations.length > 0 && (
            <div className="stack-1">
              <p className="s-meta">
                Visible in {summary.photoCount} photo{summary.photoCount === 1 ? '' : 's'}
              </p>
              <ul className="ai-panel__list">
                {summary.photoObservations.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
            </div>
          )}
          <p className="s-meta">The AI describes the report only. It does not assess the hazard; you make that decision.</p>
        </div>
      )}
    </section>
  );
}

export function InvestigationForm({ busy, onSubmit }: { busy: boolean; onSubmit: (findings: string) => Promise<boolean> }) {
  const [findings, setFindings] = useState('');
  const [error, setError] = useState<string | undefined>();
  async function submit(): Promise<void> {
    if (!findings.trim()) {
      setError('Describe what the investigation found. This is used for the written summary.');
      return;
    }
    setError(undefined);
    if (await onSubmit(findings.trim())) setFindings('');
  }
  return (
    <div className="stack-3">
      <Field label="Investigation findings" hint="What you found, what you'll do and when. This goes in the tenant's written summary." error={error}>
        {({ id, describedBy, invalid }) => (
          <textarea
            id={id}
            className="textarea"
            rows={6}
            value={findings}
            onChange={(e) => setFindings(e.target.value)}
            aria-describedby={describedBy}
            aria-invalid={invalid}
          />
        )}
      </Field>
      <button type="button" className="btn btn--primary" aria-busy={busy} onClick={() => void submit()}>
        {busy ? 'Saving…' : 'Log investigation'}
      </button>
    </div>
  );
}

interface DraftResponse {
  readonly status: 'ready' | 'unavailable';
  readonly draft?: { subject: string; body: string; sections?: Partial<Record<FreeTextSection, string>>; outputHash: string };
  readonly reason?: string;
}

const SECTION_LABELS: Record<FreeTextSection, { label: string; hint: string }> = {
  safety_steps: { label: '2. Safety steps taken', hint: 'Temporary measures already taken, for example sealing an area.' },
  staying_safe: { label: '3. Staying safe during repairs', hint: 'What the household should do while work is done.' },
  follow_up: { label: '4. Follow-up investigations', hint: 'Any further investigation, and who will do it.' },
  fixing: { label: '5. Fixing the problem', hint: 'The safety work. Add it as an action below with target dates.' },
  preventing: { label: '6. Stopping the problem coming back', hint: 'Supplementary preventative work. Add it as an action below.' },
  somewhere_else: { label: '7. Somewhere else to stay', hint: 'Only if offered, or if safety work may not be done in time.' },
};

const ACTION_KIND_LABELS: Record<ActionKind, string> = {
  temporary_measure: 'Temporary safety measure',
  follow_up_investigation: 'Follow-up investigation',
  safety_work: 'Safety work (fixing the problem)',
  preventative_work: 'Preventative work (stopping it coming back)',
  alternative_accommodation: 'Somewhere else to stay',
};

const METHOD_LABELS: Record<string, string> = {
  email: 'Email',
  post: 'Post',
  in_person: 'In person',
  text: 'Text message',
  left_at_home: 'Left at their home',
};

/** "YYYY-MM-DDTHH:mm" in local time, for datetime-local inputs. */
function localNow(): string {
  const d = new Date();
  d.setSeconds(0, 0);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

type FormAction = { kind: ActionKind; description: string; targetBegin: string; targetComplete: string };

/**
 * HL-005: the written summary, in the sections of the government template
 * ([G1] 7.2). Staff fill the structured contents the Regulations require
 * ([G1] 7.1); the server renders the letter. The preview uses the same
 * renderer, so it shows exactly what will be given and hashed.
 */
export function WrittenSummaryForm({
  caseId,
  busy,
  hazardLabel,
  reportedOn,
  onSend,
}: {
  caseId: string;
  busy: boolean;
  hazardLabel: string;
  reportedOn: string;
  onSend: (payload: Record<string, unknown>) => Promise<boolean>;
}) {
  const [hazardFound, setHazardFound] = useState<'' | 'significant' | 'emergency' | 'none'>('');
  const [finding, setFinding] = useState('');
  const [sections, setSections] = useState<Partial<Record<FreeTextSection, string>>>({});
  const [actions, setActions] = useState<FormAction[]>([]);
  const [noActionReason, setNoActionReason] = useState('');
  const [landlordContact, setLandlordContact] = useState(() => localStorage.getItem('hl_landlord_contact') ?? '');
  const [complaintsProcess, setComplaintsProcess] = useState('');
  const [method, setMethod] = useState('email');
  const [givenAt, setGivenAt] = useState(localNow);
  const [givenAtReason, setGivenAtReason] = useState('');
  const [draft, setDraft] = useState<{ outputHash: string; sections: Partial<Record<FreeTextSection, string>> } | undefined>();
  const [drafting, setDrafting] = useState(false);
  const [note, setNote] = useState<string | undefined>();
  const [errors, setErrors] = useState<string[]>([]);

  const input: WrittenSummaryInput = {
    hazardFound: hazardFound === '' ? undefined : hazardFound !== 'none',
    ...(hazardFound === 'significant' || hazardFound === 'emergency' ? { hazardLevel: hazardFound } : {}),
    finding,
    sections,
    actions,
    ...(noActionReason.trim() ? { noActionReason } : {}),
    landlordContact,
    ...(complaintsProcess.trim() ? { complaintsProcess } : {}),
  };
  const givenDate = givenAt ? new Date(givenAt) : new Date();
  const preview = renderWrittenSummary(input, {
    caseRef: `HL-${caseId.slice(0, 8).toUpperCase()}`,
    hazardLabel,
    reportedOn,
    orgName: '[Your organisation]',
    letterDate: londonLongDate(givenDate.toISOString()),
  }).text;

  async function draftWithAi(): Promise<void> {
    setDrafting(true);
    setNote(undefined);
    try {
      const res = await api.post<DraftResponse>(`/cases/${caseId}/written-summary/draft`, {});
      if (res.status === 'ready' && res.draft?.sections) {
        setSections(res.draft.sections);
        setDraft({ outputHash: res.draft.outputHash, sections: res.draft.sections });
        setNote('AI draft of sections 2 to 7. Check every fact, add the actions with dates, and fill in anything in [BRACKETS].');
      } else {
        setNote('The AI draft is not available right now. You can write the summary yourself.');
      }
    } catch (err) {
      setNote(err instanceof ApiError ? String(err.message) : 'The AI draft is not available right now.');
    } finally {
      setDrafting(false);
    }
  }

  const updateAction = (i: number, patch: Partial<FormAction>) => setActions((prev) => prev.map((a, j) => (j === i ? { ...a, ...patch } : a)));

  async function send(): Promise<void> {
    const local: string[] = [];
    if (!hazardFound) local.push('Say whether the investigation identified a significant or emergency hazard.');
    if (!finding.trim()) local.push('Write what the investigation found.');
    if (actions.length === 0 && !noActionReason.trim()) local.push('Add at least one action with target dates, or say why no action is required.');
    if (!landlordContact.trim()) local.push('Say how the tenant can contact you.');
    const left = findPlaceholders(preview);
    if (left.length > 0) local.push(`Fill in or remove every placeholder: ${[...new Set(left)].join(', ')}`);
    setErrors(local);
    if (local.length > 0) return;

    localStorage.setItem('hl_landlord_contact', landlordContact.trim());
    const ok = await onSend({
      ...input,
      hazardFound: hazardFound !== 'none',
      method,
      givenAt: givenDate.toISOString(),
      ...(givenAtReason.trim() ? { givenAtReason: givenAtReason.trim() } : {}),
      ...(draft ? { ai_draft_output_hash: draft.outputHash, ai_draft_edited: JSON.stringify(draft.sections) !== JSON.stringify(sections) } : {}),
    });
    if (ok) {
      setFinding('');
      setSections({});
      setActions([]);
      setNoActionReason('');
      setDraft(undefined);
      setNote(undefined);
    }
  }

  return (
    <div className="stack-3">
      <p className="s-meta">
        Awaab's Law: give the tenant a written summary within 3 working days of the investigation. It follows the government template. The
        deadline is met by the date it is given, not the date you record it.
      </p>
      <button type="button" className="btn btn--secondary" aria-busy={drafting} onClick={() => void draftWithAi()}>
        {drafting ? 'Drafting…' : 'Draft sections 2 to 7 with AI'}
      </button>
      {note && <p className="s-meta ai-panel__note">{note}</p>}

      <Field label="1. What we found: did the investigation identify a hazard?">
        {({ id, describedBy }) => (
          <div className="select-wrap">
            <select id={id} className="select" value={hazardFound} onChange={(e) => setHazardFound(e.target.value as typeof hazardFound)} aria-describedby={describedBy}>
              <option value="">Choose</option>
              <option value="significant">Yes, a significant hazard</option>
              <option value="emergency">Yes, an emergency hazard</option>
              <option value="none">No significant or emergency hazard</option>
            </select>
          </div>
        )}
      </Field>
      <Field label="What the hazard is, or what was found" hint="In your words. This is never written by the AI.">
        {({ id, describedBy }) => <textarea id={id} className="textarea" rows={3} value={finding} onChange={(e) => setFinding(e.target.value)} aria-describedby={describedBy} />}
      </Field>

      {FREE_TEXT_SECTIONS.map((sid) => (
        <Field key={sid} label={SECTION_LABELS[sid].label} hint={SECTION_LABELS[sid].hint} optional>
          {({ id, describedBy }) => (
            <textarea id={id} className="textarea" rows={2} value={sections[sid] ?? ''} onChange={(e) => setSections((prev) => ({ ...prev, [sid]: e.target.value }))} aria-describedby={describedBy} />
          )}
        </Field>
      ))}

      <fieldset className="field stack-2" style={{ border: 0, padding: 0 }}>
        <legend className="field__label" style={{ padding: 0 }}>
          Actions, with target dates to begin and complete
        </legend>
        {actions.map((a, i) => (
          <div key={i} className="card stack-2">
            <div className="select-wrap">
              <select className="select" aria-label={`Action ${i + 1} kind`} value={a.kind} onChange={(e) => updateAction(i, { kind: e.target.value as ActionKind })}>
                {ACTION_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {ACTION_KIND_LABELS[k]}
                  </option>
                ))}
              </select>
            </div>
            <input className="input" aria-label={`Action ${i + 1} description`} placeholder="What will be done" value={a.description} onChange={(e) => updateAction(i, { description: e.target.value })} />
            <label className="s-meta">
              Target to begin{' '}
              <input type="date" className="input" value={a.targetBegin} onChange={(e) => updateAction(i, { targetBegin: e.target.value })} />
            </label>
            <label className="s-meta">
              Target to complete{' '}
              <input type="date" className="input" value={a.targetComplete} onChange={(e) => updateAction(i, { targetComplete: e.target.value })} />
            </label>
            <button type="button" className="btn btn--link" onClick={() => setActions((prev) => prev.filter((_, j) => j !== i))}>
              Remove action {i + 1}
            </button>
          </div>
        ))}
        <button type="button" className="btn btn--secondary" onClick={() => setActions((prev) => [...prev, { kind: 'safety_work', description: '', targetBegin: '', targetComplete: '' }])}>
          Add an action
        </button>
      </fieldset>

      <Field label="8. No further action required: why" hint="Only if no action is needed under Awaab's Law. Give the full reason." optional>
        {({ id, describedBy }) => <textarea id={id} className="textarea" rows={2} value={noActionReason} onChange={(e) => setNoActionReason(e.target.value)} aria-describedby={describedBy} />}
      </Field>
      <Field label="9. Your complaints process" hint="A sentence on how to complain to you. The Housing Ombudsman and Make Things Right links are added for you." optional>
        {({ id, describedBy }) => <textarea id={id} className="textarea" rows={2} value={complaintsProcess} onChange={(e) => setComplaintsProcess(e.target.value)} aria-describedby={describedBy} />}
      </Field>
      <Field label="How the tenant can contact you" hint="A phone number and postal address. Don't put email addresses in the letter: it is kept in the permanent record.">
        {({ id, describedBy }) => <textarea id={id} className="textarea" rows={2} value={landlordContact} onChange={(e) => setLandlordContact(e.target.value)} aria-describedby={describedBy} />}
      </Field>

      <Field label="How was it given?">
        {({ id, describedBy }) => (
          <div className="select-wrap">
            <select id={id} className="select" value={method} onChange={(e) => setMethod(e.target.value)} aria-describedby={describedBy}>
              {Object.entries(METHOD_LABELS).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </div>
        )}
      </Field>
      <p className="s-meta">Recording it here does not send an email. Give it by the method you choose, then record it.</p>
      <Field label="When was it given?" hint="Your local time. If more than 1 working day ago, say why below.">
        {({ id, describedBy }) => <input id={id} type="datetime-local" className="input" value={givenAt} max={localNow()} onChange={(e) => setGivenAt(e.target.value)} aria-describedby={describedBy} />}
      </Field>
      <Field label="Why is it being recorded later?" optional>
        {({ id, describedBy }) => <textarea id={id} className="textarea" rows={2} value={givenAtReason} onChange={(e) => setGivenAtReason(e.target.value)} aria-describedby={describedBy} />}
      </Field>

      <details>
        <summary className="s-meta">Preview the letter</summary>
        <pre className="letter-preview">{preview}</pre>
      </details>

      {errors.length > 0 && (
        <ul className="error-message">
          {errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      )}
      <button type="button" className="btn btn--primary" aria-busy={busy} onClick={() => void send()}>
        {busy ? 'Saving…' : 'Record written summary as given'}
      </button>
    </div>
  );
}

/** HL-005: "no written summary needed: all works completed within 3 working days" ([G1] section 7). The tenant must still be told. */
export function WorksCompletedNoticeForm({ busy, onSend }: { busy: boolean; onSend: (payload: Record<string, unknown>) => Promise<boolean> }) {
  const [summary, setSummary] = useState('');
  const [method, setMethod] = useState('email');
  const [givenAt, setGivenAt] = useState(localNow);
  const [error, setError] = useState<string | undefined>();
  async function send(): Promise<void> {
    if (!summary.trim()) {
      setError('Say what the tenant was told about the completed work.');
      return;
    }
    setError(undefined);
    if (await onSend({ summary: summary.trim(), method, givenAt: new Date(givenAt).toISOString() })) setSummary('');
  }
  return (
    <details className="stack-3">
      <summary className="s-meta">All works completed within 3 working days? Record the notice instead</summary>
      <p className="s-meta">
        Only if both the safety work and the preventative work are recorded as complete within 3 working days of the investigation. You must
        still tell the tenant the work is done.
      </p>
      <Field label="What the tenant was told" error={error}>
        {({ id, describedBy, invalid }) => (
          <textarea id={id} className="textarea" rows={3} value={summary} onChange={(e) => setSummary(e.target.value)} aria-describedby={describedBy} aria-invalid={invalid} />
        )}
      </Field>
      <Field label="How they were told">
        {({ id, describedBy }) => (
          <div className="select-wrap">
            <select id={id} className="select" value={method} onChange={(e) => setMethod(e.target.value)} aria-describedby={describedBy}>
              {Object.entries(METHOD_LABELS).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </div>
        )}
      </Field>
      <Field label="When">
        {({ id, describedBy }) => <input id={id} type="datetime-local" className="input" value={givenAt} max={localNow()} onChange={(e) => setGivenAt(e.target.value)} aria-describedby={describedBy} />}
      </Field>
      <button type="button" className="btn btn--secondary" aria-busy={busy} onClick={() => void send()}>
        {busy ? 'Saving…' : 'Record works-completed notice'}
      </button>
    </details>
  );
}
