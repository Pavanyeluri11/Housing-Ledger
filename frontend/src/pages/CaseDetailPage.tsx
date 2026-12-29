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
import { hazardLabel, isEmergencyCase } from '../lib/types';
import { DeadlineList } from '../components/DeadlineList';
import { getActivePersona } from '../lib/auth';
import { StatusBadge } from '../components/StatusBadge';
import { DeadlineCard, DeadlineCountdown } from '../components/DeadlineCountdown';
import { EmergencyStrip } from '../components/EmergencyBanner';
import { VerifyPanel, VerifyChip, type VerifyState } from '../components/VerifyPanel';
import { EvidencePackButton } from '../components/EvidencePackButton';
import { Timeline } from '../components/Timeline';
import { Field, ErrorSummary } from '../components/Field';
import { HazardIcon } from '../components/HazardIcon';
import { AiSummaryPanel, InvestigationForm, WrittenSummaryForm, WorksCompletedNoticeForm } from '../components/AiPanels';
import { LetterView } from '../components/LetterView';
import { ReclassifyForm } from '../components/ReclassifyForm';
import { ComplaintLinkForm } from '../components/ComplaintLinkForm';
import { channelLabel } from '../lib/channel-labels';
import { OwnerPanel } from '../components/OwnerPanel';
import { canWrite, useStaffList } from '../lib/staff';

const STAFF_ACTIONS: Array<{ eventType: string; label: string; fromStates: string[] }> = [
  // investigation_logged and summary_sent have their own forms (components/AiPanels.tsx).
  { eventType: 'made_safe', label: 'Record made safe', fromStates: ['summary_sent'] },
  { eventType: 'alt_accommodation_offered', label: 'Offer alternative accommodation', fromStates: ['summary_sent'] },
  // HL-001 supplementary preventative work (SPW). Begin / steps-taken can be
  // recorded alongside make-safe, so they are offered from several states.
  { eventType: 'spw_begun', label: 'Record preventative work begun', fromStates: ['investigated', 'summary_sent', 'made_safe'] },
  { eventType: 'spw_steps_taken', label: 'Record steps taken to begin preventative work', fromStates: ['investigated', 'summary_sent', 'made_safe'] },
  { eventType: 'spw_completed', label: 'Record preventative work completed', fromStates: ['made_safe'] },
  { eventType: 'staff_responded', label: 'Respond to dispute', fromStates: ['disputed'] },
];

const LONG_DATE_FMT = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/London' });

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
  // HL-007: the org's staff (owner names, the owner picker). Landlord sessions only.
  const { list: staffList } = useStaffList(audience === 'staff' ? caseDetail?.orgId : undefined);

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
    if (!caseId || busyAction) return false; // one action at a time: a double-click must not send twice
    setActionError(undefined);
    setBusyAction(eventType);
    try {
      await api.post(`/cases/${caseId}/events`, { eventType, payload });
      await reload();
      setVerifyState('unchecked'); // a new entry means the earlier check is stale
      return true;
    } catch (err) {
      // AC-15: an illegal transition comes back as 409 with a clear reason.
      if (err instanceof ApiError && err.status === 409) {
        await reload().catch(() => undefined);
        setActionError('This case has already moved on, so that action no longer applies. The page now shows its current state.');
      } else {
        setActionError(err instanceof ApiError ? String(err.message) : 'Could not record that action');
      }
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

  const hazard = hazardLabel(caseDetail);
  // HL-005: one written summary (or works-completed notice) per investigation.
  const investigations = events.filter((e) => e.eventType === 'investigation_logged').length;
  const summariesGiven = events.filter((e) => e.eventType === 'summary_sent' || e.eventType === 'works_completed_notice').length;
  const needsSummary = investigations > summariesGiven;
  const letters = events.filter((e) => e.eventType === 'summary_sent' && typeof e.payload['summary'] === 'string');
  const isEmergency = isEmergencyCase(caseDetail);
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
      evidencePack={caseId ? <EvidencePackButton caseId={caseId} audience={audience} /> : null}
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
    // HL-007: viewers (read-only) see the case and can export the pack, but get no write controls.
    const readOnly = caseDetail.viewerRole !== undefined && !canWrite(caseDetail.viewerRole);
    const isOpenCase = caseDetail.state !== 'closed' && caseDetail.state !== 'draft';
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
              Landlord aware {DATE_FMT.format(new Date(caseDetail.awarenessAt))} ·{' '}
              {caseDetail.mode === 'linked' ? 'Linked tenant' : caseDetail.mode === 'staff_logged' ? `Logged by staff (${channelLabel(caseDetail.channel).toLowerCase()})` : 'Unlinked (email)'} ·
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
              {letters.map((e) => (
                <LetterView key={e.seq} event={e} audience="staff" />
              ))}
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
                {caseDetail.deadlines && caseDetail.deadlines.length > 0 && (
                  <DeadlineList deadlines={caseDetail.deadlines} ruleSetVersion={caseDetail.ruleSetVersion} />
                )}
                {actionError && <p className="error-message">{actionError}</p>}
                {readOnly ? (
                  <p className="s-meta">You have read-only access to this case.</p>
                ) : caseDetail.state === 'reported' ? (
                  <div className="stack-3">
                    <p className="s-meta">Classify this case. Each choice is recorded with the time and your name.</p>
                    <div className="btn-row" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
                      <button
                        type="button"
                        className="btn btn--primary"
                        aria-busy={busyAction === 'classified'}
                        disabled={Boolean(busyAction)}
                        onClick={() => void sendAction('classified', { classification: 'emergency' })}
                      >
                        Emergency hazard
                      </button>
                      <button
                        type="button"
                        className="btn btn--secondary"
                        disabled={Boolean(busyAction)}
                        onClick={() => void sendAction('classified', { classification: 'significant' })}
                      >
                        Significant hazard
                      </button>
                      <button
                        type="button"
                        className="btn btn--secondary"
                        disabled={Boolean(busyAction)}
                        onClick={() => {
                          if (window.confirm('Mark as not significant? This stops the Awaab\'s Law deadlines and handles it as a normal repair. You can correct it later, with a reason, until an investigation is logged.')) {
                            void sendAction('classified', { classification: 'not_significant' });
                          }
                        }}
                      >
                        Not significant
                      </button>
                    </div>
                  </div>
                ) : caseDetail.state === 'triaged' ? (
                  <InvestigationForm busy={busyAction === 'investigation_logged'} onSubmit={(findings) => sendAction('investigation_logged', { findings })} />
                ) : caseDetail.state === 'investigated' ? (
                  <div className="stack-4">
                    {needsSummary && (
                      <WrittenSummaryForm
                        caseId={caseDetail.caseId}
                        hazardLabel={hazard}
                        reportedOn={LONG_DATE_FMT.format(new Date(caseDetail.awarenessAt))}
                        busy={busyAction === 'summary_sent'}
                        onSend={(payload) => sendAction('summary_sent', payload)}
                      />
                    )}
                    {/* HL-005: made safe before the summary. The summary duty still runs until a summary or a works-completed notice is recorded. */}
                    <button
                      type="button"
                      className="btn btn--secondary"
                      disabled={Boolean(busyAction)}
                      onClick={() => void sendAction('made_safe', { summary_exempt: true })}
                    >
                      Record made safe (summary still to follow)
                    </button>
                    <div className="btn-row" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
                      {actions.map((action) => (
                        <button
                          key={action.eventType}
                          type="button"
                          className="btn btn--secondary"
                          aria-busy={busyAction === action.eventType}
                          onClick={() => void sendAction(action.eventType)}
                        >
                          {busyAction === action.eventType ? 'Saving…' : action.label}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : needsSummary && (caseDetail.state === 'made_safe' || caseDetail.state === 'resolved') ? (
                  <div className="stack-4">
                    <WrittenSummaryForm
                      caseId={caseDetail.caseId}
                      hazardLabel={hazard}
                      reportedOn={LONG_DATE_FMT.format(new Date(caseDetail.awarenessAt))}
                      busy={busyAction === 'summary_sent'}
                      onSend={(payload) => sendAction('summary_sent', payload)}
                    />
                    <WorksCompletedNoticeForm busy={busyAction === 'works_completed_notice'} onSend={(payload) => sendAction('works_completed_notice', payload)} />
                    <div className="btn-row" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
                      {actions.map((action) => (
                        <button key={action.eventType} type="button" className="btn btn--secondary" disabled={Boolean(busyAction)} onClick={() => void sendAction(action.eventType)}>
                          {busyAction === action.eventType ? 'Saving…' : action.label}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : actions.length > 0 ? (
                  <div className="btn-row" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
                    {actions.map((action, i) => (
                      <button
                        key={action.eventType}
                        type="button"
                        className={`btn ${i === 0 ? 'btn--primary' : 'btn--secondary'}`}
                        aria-busy={busyAction === action.eventType}
                        disabled={Boolean(busyAction)}
                        onClick={() => void sendAction(action.eventType)}
                      >
                        {busyAction === action.eventType ? 'Saving…' : action.label}
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="s-meta">No action needed from you right now.</p>
                )}
                {!readOnly && (caseDetail.state === 'triaged' || caseDetail.state === 'normal_repair') && (
                  <ReclassifyForm
                    current={caseDetail.classification}
                    busy={busyAction === 'reclassified'}
                    onSubmit={(to, reason) => sendAction('reclassified', { to, reason })}
                  />
                )}
                {!readOnly && (
                  <ComplaintLinkForm
                    canReclassify={caseDetail.state === 'triaged' || caseDetail.state === 'normal_repair'}
                    linkBusy={busyAction === 'complaint_linked'}
                    noteBusy={busyAction === 'comment_added'}
                    onLink={(stage, reference, receivedAt) => sendAction('complaint_linked', { stage, reference, receivedAt })}
                    onReassessNote={(note) => sendAction('comment_added', { note })}
                  />
                )}
              </div>

              {caseDetail.orgId && (
                <OwnerPanel
                  caseId={caseDetail.caseId}
                  assigneeUserId={caseDetail.assigneeUserId}
                  unassignedOverdue={caseDetail.unassignedOverdue}
                  isOpen={isOpenCase}
                  staffList={staffList}
                  onChanged={() => void reload()}
                />
              )}

              {!readOnly && caseDetail.mode === 'linked' && <AiSummaryPanel caseId={caseDetail.caseId} />}

              {!readOnly && caseDetail.mode === 'staff_logged' && caseDetail.orgId && caseDetail.propertyId && (
                <LinkTenantPanel orgId={caseDetail.orgId} propertyId={caseDetail.propertyId} caseId={caseDetail.caseId} onLinked={() => void reload()} />
              )}

              {!readOnly && <div className="card stack-4">{commentBox}</div>}

              {verifyPanel}

              <EvidencePackButton caseId={caseDetail.caseId} audience="staff" block />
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
              <HazardIcon hazard={caseDetail.hazardType} category={caseDetail.hazardCategory} emergency={isEmergency} size={26} className="page-head__icon" />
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
              <EvidencePackButton caseId={caseDetail.caseId} audience="tenant" variant="primary" label="Get your escalation pack" />
            </div>
          </section>
        )}

        {letters.length > 0 && (
          <section className="stack-4" aria-labelledby="letters-heading">
            <h2 className="t-h2" id="letters-heading">
              {letters.length > 1 ? 'Your written summaries' : 'Your written summary'}
            </h2>
            {letters.map((e) => (
              <LetterView key={e.seq} event={e} audience="tenant" />
            ))}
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
            <EvidencePackButton caseId={caseDetail.caseId} audience="tenant" />
          </div>
        </section>
      </div>
    </main>
  );
}

/**
 * HL-002 "Link a tenant": creates an invite tied to this staff-logged case.
 * When the tenant redeems it, they see this case and its full timeline. The
 * code is shown once, here, to give to the tenant (it is never stored).
 */
function LinkTenantPanel({ orgId, propertyId, caseId, onLinked }: { orgId: string; propertyId: string; caseId: string; onLinked: () => void }) {
  const [code, setCode] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  async function create(): Promise<void> {
    setBusy(true);
    setError(undefined);
    try {
      const res = await api.post<{ code: string }>(`/orgs/${orgId}/properties/${propertyId}/invites`, { caseId });
      setCode(res.code);
      onLinked();
    } catch (err) {
      setError(err instanceof ApiError ? String(err.message) : 'Could not create the invite');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="card stack-3">
      <h2 className="panel-title">Link a tenant</h2>
      <p className="s-meta">Give the tenant an invite code so they can follow this case, and its full history, in the app.</p>
      {code ? (
        <p className="t-body">
          Invite code: <strong className="mono">{code}</strong>
          <br />
          <span className="s-meta">Copy it now: it is not shown again. It expires in 90 days.</span>
        </p>
      ) : (
        <button type="button" className="btn btn--secondary" aria-busy={busy} disabled={busy} onClick={() => void create()}>
          {busy ? 'Creating…' : 'Create invite for this case'}
        </button>
      )}
      {error && <p className="error-message">{error}</p>}
    </div>
  );
}
