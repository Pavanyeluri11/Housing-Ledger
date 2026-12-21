/**
 * Case detail: chronology (ledger timeline), staff triage/action buttons
 * (Flow D), tenant confirm/dispute and escalation (Flow E), the
 * record-verified panel (FR-10), and evidence pack export (FR-13).
 *
 * Tenants get the comfortable single column; staff get the compact
 * two-column workspace with actions in a sticky side panel.
 */
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import type { CaseDetail, CaseEventView, VerifyResult } from '../lib/types';
import { HAZARD_LABELS, EMERGENCY_HAZARDS } from '../lib/types';
import { getActivePersona } from '../lib/auth';
import { StatusBadge } from '../components/StatusBadge';
import { DeadlineCard, DeadlineCountdown } from '../components/DeadlineCountdown';
import { EmergencyStrip } from '../components/EmergencyBanner';
import { VerifyPanel, VerifyChip, type VerifyState } from '../components/VerifyPanel';
import { Timeline } from '../components/Timeline';
import { Field, ErrorSummary } from '../components/Field';
import { HazardIcon } from '../components/HazardIcon';
import { AiSummaryPanel, InvestigationForm, WrittenSummaryForm } from '../components/AiPanels';

const STAFF_ACTIONS: Array<{ eventType: string; label: string; fromStates: string[] }> = [
  // investigation_logged and summary_sent have their own forms (components/AiPanels.tsx).
  { eventType: 'made_safe', label: 'Record made safe', fromStates: ['summary_sent'] },
  { eventType: 'alt_accommodation_offered', label: 'Offer alternative accommodation', fromStates: ['summary_sent'] },
  { eventType: 'further_works_done', label: 'Record further works done', fromStates: ['made_safe'] },
  { eventType: 'staff_responded', label: 'Respond to dispute', fromStates: ['disputed'] },
];

const DATE_FMT = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Europe/London',
});

function shortRef(caseId: string): string {
  return `HL-${caseId.slice(0, 8).toUpperCase()}`;
}

export function CaseDetailPage() {
  const { caseId } = useParams<{ caseId: string }>();
  const [caseDetail, setCaseDetail] = useState<CaseDetail | undefined>();
  const [events, setEvents] = useState<CaseEventView[]>([]);
  const [verifyState, setVerifyState] = useState<VerifyState>('unchecked');
  const [verify, setVerify] = useState<VerifyResult | undefined>();
  const [checkedAt, setCheckedAt] = useState<Date | undefined>();
  const [comment, setComment] = useState('');
  const [commentError, setCommentError] = useState<string | undefined>();
  const [actionError, setActionError] = useState<string | undefined>();
  const [loadError, setLoadError] = useState<string | undefined>();
  const [busyAction, setBusyAction] = useState<string | undefined>();
  const persona = getActivePersona();
  const audience = persona === 'landlord' ? 'staff' : 'tenant';
  const evidenceHref = `${import.meta.env['VITE_API_BASE_URL']}/cases/${caseId}/evidence-pack`;

  const reload = useCallback(async () => {
    if (!caseId) return;
    const [caseResult, eventsResult] = await Promise.all([
      api.get<{ case: CaseDetail }>(`/cases/${caseId}`),
      api.get<{ events: CaseEventView[] }>(`/cases/${caseId}/events`),
    ]);
    setCaseDetail(caseResult.case);
    setEvents(eventsResult.events);
  }, [caseId]);

  useEffect(() => {
    reload().catch((err) => setLoadError(err instanceof Error ? err.message : 'Could not load this case'));
  }, [reload]);

  async function runVerify(): Promise<void> {
    if (!caseId) return;
    setVerifyState('checking');
    try {
      const result = await api.get<VerifyResult>(`/cases/${caseId}/verify`);
      setVerify(result);
      setCheckedAt(new Date());
      setVerifyState('done');
    } catch {
      setVerifyState('unchecked');
      setActionError('We could not check the record just now. Please try again.');
    }
  }

  async function sendAction(eventType: string, payload: Record<string, unknown> = {}): Promise<boolean> {
    if (!caseId) return false;
    setActionError(undefined);
    setBusyAction(eventType);
    try {
      await api.post(`/cases/${caseId}/events`, { eventType, payload });
      await reload();
      setVerifyState('unchecked'); // a new entry means the earlier check is stale
      return true;
    } catch (err) {
      // AC-15: an illegal transition comes back as 409 with a clear reason.
      setActionError(err instanceof ApiError ? String(err.message) : 'Could not record that action');
      return false;
    } finally {
      setBusyAction(undefined);
    }
  }

  async function submitComment(): Promise<void> {
    if (!comment.trim()) {
      setCommentError('Write a comment before sending');
      return;
    }
    setCommentError(undefined);
    if (await sendAction('comment_added', { note: comment.trim() })) setComment('');
  }

  if (!caseDetail) {
    return (
      <main className="page page--narrow">
        {loadError ? (
          <div className="stack-5">
            <ErrorSummary title="We couldn't open this case">{loadError}</ErrorSummary>
            <Link to={persona === 'landlord' ? '/landlord/dashboard' : '/cases'}>Back to cases</Link>
          </div>
        ) : (
          <p className="loading">Loading case…</p>
        )}
      </main>
    );
  }

  const hazard = HAZARD_LABELS[caseDetail.hazardType];
  const isEmergency = EMERGENCY_HAZARDS.has(caseDetail.hazardType);
  const breached = events.some((e) => e.eventType === 'deadline_breached');
  const canEscalate = persona === 'tenant' && (caseDetail.state === 'disputed' || breached);
  const chainHead = events.length > 0 ? [...events].sort((a, b) => b.seq - a.seq)[0]!.hash : undefined;
  const verifyPanel = (
    <VerifyPanel
      state={verifyState}
      result={verify}
      checkedAt={checkedAt}
      entryCount={events.length}
      chainHead={chainHead}
      onCheck={() => void runVerify()}
      evidenceHref={evidenceHref}
      audience={audience}
    />
  );

  const commentBox = (
    <div className="stack-3">
      <Field label={audience === 'tenant' ? 'Add a comment for your landlord' : 'Add a comment'} error={commentError}>
        {({ id, describedBy, invalid }) => (
          <textarea
            id={id}
            className="textarea"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            aria-describedby={describedBy}
            aria-invalid={invalid}
          />
        )}
      </Field>
      <div className="btn-row">
        <button type="button" className="btn btn--secondary" onClick={() => void submitComment()} aria-busy={busyAction === 'comment_added'}>
          {busyAction === 'comment_added' ? 'Sending…' : 'Send comment'}
        </button>
      </div>
    </div>
  );

  // ------------------------------------------------------------ staff
  if (audience === 'staff') {
    const actions = STAFF_ACTIONS.filter((a) => a.fromStates.includes(caseDetail.state));
    return (
      <main className="page page--wide page--compact">
        <div className="stack-5">
          <Link to="/landlord/dashboard" className="back-link" style={{ fontSize: 15 }}>
            All cases
          </Link>

          <div className="case-header">
            <div className="case-header__meta">
              <span className="mono" style={{ color: 'var(--ink-2)' }}>
                {shortRef(caseDetail.caseId)}
              </span>
              <StatusBadge state={caseDetail.state} audience="staff" />
              <VerifyChip state={verifyState} result={verify} onClick={() => void runVerify()} />
            </div>
            <h1 className="s-h1">{hazard}</h1>
            <p className="s-meta">
              Reported {DATE_FMT.format(new Date(caseDetail.awarenessAt))} · {caseDetail.mode === 'linked' ? 'Linked tenant' : 'Unlinked (email)'} ·
              Rule set {caseDetail.ruleSetVersion}
            </p>
          </div>

          {isEmergency && <EmergencyStrip />}

          <div className="detail-grid detail-grid--staff">
            <section className="stack-4" aria-labelledby="chronology-heading">
              <div className="section-title">
                <h2 className="s-h2" id="chronology-heading">
                  Chronology
                </h2>
                <span className="s-meta">
                  {events.length} entr{events.length === 1 ? 'y' : 'ies'}, oldest first
                </span>
              </div>
              <Timeline events={events} audience="staff" />
            </section>

            <aside className="side-stack">
              <div className="card stack-4">
                <h2 className="panel-title">Next step</h2>
                {caseDetail.nearestDueAt && (
                  <div className="stack-2">
                    <p className="s-meta">Nearest legal deadline</p>
                    <DeadlineCountdown dueAt={caseDetail.nearestDueAt} showBar />
                  </div>
                )}
                {actionError && <p className="error-message">{actionError}</p>}
                {caseDetail.state === 'reported' ? (
                  <div className="stack-3">
                    <p className="s-meta">Classify this case. Each choice is recorded with the time and your name.</p>
                    <div className="btn-row" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
                      <button
                        type="button"
                        className="btn btn--primary"
                        aria-busy={busyAction === 'classified'}
                        onClick={() => void sendAction('classified', { classification: 'emergency' })}
                      >
                        Emergency hazard
                      </button>
                      <button
                        type="button"
                        className="btn btn--secondary"
                        onClick={() => void sendAction('classified', { classification: 'significant' })}
                      >
                        Significant hazard
                      </button>
                      <button
                        type="button"
                        className="btn btn--secondary"
                        onClick={() => void sendAction('classified', { classification: 'not_significant' })}
                      >
                        Not significant
                      </button>
                    </div>
                  </div>
                ) : caseDetail.state === 'triaged' ? (
                  <InvestigationForm busy={busyAction === 'investigation_logged'} onSubmit={(findings) => sendAction('investigation_logged', { findings })} />
                ) : caseDetail.state === 'investigated' ? (
                  <WrittenSummaryForm caseId={caseDetail.caseId} busy={busyAction === 'summary_sent'} onSend={(payload) => sendAction('summary_sent', payload)} />
                ) : actions.length > 0 ? (
                  <div className="btn-row" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
                    {actions.map((action, i) => (
                      <button
                        key={action.eventType}
                        type="button"
                        className={`btn ${i === 0 ? 'btn--primary' : 'btn--secondary'}`}
                        aria-busy={busyAction === action.eventType}
                        onClick={() => void sendAction(action.eventType)}
                      >
                        {busyAction === action.eventType ? 'Saving…' : action.label}
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="s-meta">No action needed from you right now.</p>
                )}
              </div>

              {caseDetail.mode === 'linked' && <AiSummaryPanel caseId={caseDetail.caseId} />}

              <div className="card stack-4">{commentBox}</div>

              {verifyPanel}

              <a className="btn btn--secondary btn--block" href={evidenceHref} target="_blank" rel="noreferrer">
                Download evidence pack
              </a>
            </aside>
          </div>
        </div>
      </main>
    );
  }

  // ----------------------------------------------------------- tenant
  return (
    <main className="page page--narrow">
      <div className="stack-7">
        <div className="stack-5">
          <Link to="/cases" className="back-link">
            Your reports
          </Link>
          <div className="case-header">
            <div className="page-head">
              <HazardIcon hazard={caseDetail.hazardType} size={26} className="page-head__icon" />
              <h1 className="t-h1">{hazard}</h1>
            </div>
            <div className="case-header__meta">
              <StatusBadge state={caseDetail.state} audience="tenant" size="lg" />
              <span className="t-meta">
                Reported {DATE_FMT.format(new Date(caseDetail.awarenessAt))} · <span className="mono">{shortRef(caseDetail.caseId)}</span>
              </span>
            </div>
          </div>
          {caseDetail.nearestDueAt && caseDetail.state !== 'closed' && (
            <DeadlineCard
              heading="Your landlord must act by"
              dueAt={caseDetail.nearestDueAt}
              onEscalate={() => document.getElementById('escalate')?.scrollIntoView({ behavior: 'smooth' })}
            />
          )}
        </div>

        {actionError && <ErrorSummary title="That didn't work">{actionError}</ErrorSummary>}

        {caseDetail.state === 'resolved' && (
          <section className="callout stack-4" aria-labelledby="confirm-heading">
            <h2 className="t-h2" id="confirm-heading">
              Is the problem fixed?
            </h2>
            <p className="t-body">Your landlord says the work is done. Tell them if it is fixed, or if it isn't.</p>
            <div className="btn-row">
              <button type="button" className="btn btn--primary" onClick={() => void sendAction('tenant_confirmed')}>
                Yes, it's fixed
              </button>
              <button type="button" className="btn btn--secondary" onClick={() => void sendAction('tenant_disputed')}>
                No, it's not fixed
              </button>
            </div>
          </section>
        )}

        {canEscalate && (
          <section className="callout callout--attention stack-4" id="escalate" aria-labelledby="escalate-heading">
            <h2 className="t-h2" id="escalate-heading">
              Not happy with how this has gone?
            </h2>
            <p className="t-body">
              You can escalate this case. We'll create a complaint letter with your timeline, and guidance on contacting the Housing
              Ombudsman.
            </p>
            <p className="t-hint">This is factual information, not legal advice.</p>
            <div className="btn-row">
              <a className="btn btn--primary" href={evidenceHref} target="_blank" rel="noreferrer">
                Get your escalation pack
              </a>
            </div>
          </section>
        )}

        <section className="stack-5" aria-labelledby="timeline-heading">
          <div className="section-title">
            <h2 className="t-h2" id="timeline-heading">
              What's happened so far
            </h2>
            <span className="t-meta">Newest first</span>
          </div>
          <Timeline events={events} audience="tenant" />
        </section>

        <section className="stack-4" aria-labelledby="comment-heading">
          <h2 className="visually-hidden" id="comment-heading">
            Add a comment
          </h2>
          {commentBox}
        </section>

        <section className="stack-4" aria-labelledby="record-heading">
          <h2 className="t-h2" id="record-heading">
            Your record
          </h2>
          {verifyPanel}
          <div className="btn-row">
            <a className="btn btn--secondary" href={evidenceHref} target="_blank" rel="noreferrer">
              Download evidence pack
            </a>
          </div>
        </section>
      </div>
    </main>
  );
}
