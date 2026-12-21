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
  readonly draft?: { subject: string; body: string; outputHash: string };
  readonly reason?: string;
}

export function WrittenSummaryForm({
  caseId,
  busy,
  onSend,
}: {
  caseId: string;
  busy: boolean;
  onSend: (payload: { subject: string; summary: string; ai_draft_output_hash?: string; ai_draft_edited?: boolean }) => Promise<boolean>;
}) {
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [draft, setDraft] = useState<{ body: string; outputHash: string } | undefined>();
  const [drafting, setDrafting] = useState(false);
  const [note, setNote] = useState<string | undefined>();
  const [error, setError] = useState<string | undefined>();

  async function draftWithAi(): Promise<void> {
    if (body.trim() && !window.confirm('Replace what you have written with an AI draft?')) return;
    setDrafting(true);
    setNote(undefined);
    try {
      const res = await api.post<DraftResponse>(`/cases/${caseId}/written-summary/draft`, {});
      if (res.status === 'ready' && res.draft) {
        setSubject(res.draft.subject);
        setBody(res.draft.body);
        setDraft({ body: res.draft.body, outputHash: res.draft.outputHash });
        setNote('AI draft. Check every fact, fill in anything in [BRACKETS], then send.');
      } else {
        setNote('The AI draft is not available right now. You can write the summary yourself.');
      }
    } catch (err) {
      setNote(err instanceof ApiError ? String(err.message) : 'The AI draft is not available right now.');
    } finally {
      setDrafting(false);
    }
  }

  async function send(): Promise<void> {
    if (!body.trim()) {
      setError('Write the summary before sending');
      return;
    }
    if (/\[[A-Z][A-Z ]+\]/.test(body)) {
      setError('Fill in or remove every [PLACEHOLDER] before sending');
      return;
    }
    setError(undefined);
    const ok = await onSend({
      subject: subject.trim() || 'Your written summary',
      summary: body.trim(),
      ...(draft ? { ai_draft_output_hash: draft.outputHash, ai_draft_edited: draft.body.trim() !== body.trim() } : {}),
    });
    if (ok) {
      setBody('');
      setSubject('');
      setDraft(undefined);
      setNote(undefined);
    }
  }

  return (
    <div className="stack-3">
      <p className="s-meta">Awaab's Law: send the tenant a written summary of the findings and next steps.</p>
      <button type="button" className="btn btn--secondary" aria-busy={drafting} onClick={() => void draftWithAi()}>
        {drafting ? 'Drafting…' : 'Draft with AI'}
      </button>
      {note && <p className="s-meta ai-panel__note">{note}</p>}
      <Field label="Subject" optional>
        {({ id, describedBy }) => <input id={id} className="input" value={subject} onChange={(e) => setSubject(e.target.value)} aria-describedby={describedBy} />}
      </Field>
      <Field label="Written summary" error={error}>
        {({ id, describedBy, invalid }) => (
          <textarea
            id={id}
            className="textarea"
            rows={12}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            aria-describedby={describedBy}
            aria-invalid={invalid}
          />
        )}
      </Field>
      <button type="button" className="btn btn--primary" aria-busy={busy} onClick={() => void send()}>
        {busy ? 'Sending…' : 'Send written summary'}
      </button>
    </div>
  );
}
