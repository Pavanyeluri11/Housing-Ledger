/**
 * Target of the EventBridge Scheduler's 50%/80%/due one-off fires
 * (services/scheduler.ts). Re-derives current deadline status from the
 * real event log at fire time — never trusts anything about "is this still
 * relevant" baked into the schedule payload — so a late or stale fire
 * (e.g. against a deadline already met) is simply a no-op.
 *
 * AC-12: "Deadline passes without the step being done -> deadline_breached
 * event written; staff email sent; tenant sees Escalate."
 */
import { findCaseById } from '../services/case-lookup.js';
import { loadAllEvents, appendCaseEvent } from '../db/case-store.js';
import { computeDeadlines } from '../clock/rule-engine.js';
import { AWAAB_PHASE_1_RULE_SET } from '../clock/rule-sets/awaab-phase-1.js';
import { loadHolidaySet } from '../clock/holiday-source.js';
import { sendEmail, deadlineWarningEmail, deadlineBreachedEmail } from '../notifications/email-templates.js';
import { listStaffForOrg } from '../db/org-store.js';
import { resolveEmails } from '../services/user-lookup.js';
import { elapsedFraction } from '../clock/rule-engine.js';

interface SchedulerInput {
  readonly caseId: string;
  readonly ruleId: string;
  readonly kind: '50pct' | '80pct' | 'due';
}

export async function handler(input: SchedulerInput): Promise<void> {
  const caseRecord = await findCaseById(input.caseId);
  if (!caseRecord) return; // case deleted/not found — nothing to do

  const holidays = await loadHolidaySet();
  const events = await loadAllEvents(input.caseId);
  const now = new Date();
  const deadlines = computeDeadlines(AWAAB_PHASE_1_RULE_SET, events, holidays, now);
  const deadline = deadlines.find((d) => d.rule_id === input.ruleId);
  if (!deadline || deadline.status !== 'open') return; // already met, cancelled, or no longer applicable

  const rule = AWAAB_PHASE_1_RULE_SET.rules.find((r) => r.rule_id === input.ruleId);
  const startEvent = events.find((e) => e.seq === deadline.startedBySeq);
  if (!rule || !startEvent) return;

  if (input.kind === 'due') {
    if (now.getTime() <= new Date(deadline.due_at).getTime()) return; // fired slightly early; status already said "open" so genuinely not yet breached
    await appendCaseEvent({
      caseId: input.caseId,
      orgId: caseRecord.org_id,
      ownerUserId: caseRecord.owner_user_id,
      eventType: 'deadline_breached',
      actorId: 'system',
      actorRole: 'system',
      at: now.toISOString(),
      payload: { ruleId: input.ruleId, description: deadline.description, dueAt: deadline.due_at },
      holidays,
    });

    if (caseRecord.org_id) {
      const staff = await listStaffForOrg(caseRecord.org_id);
      const activeUserIds = staff.filter((s) => s.status === 'active').map((s) => s.user_id);
      const emails = await resolveEmails(activeUserIds);
      await Promise.all(
        emails.map((to) => sendEmail({ ...deadlineBreachedEmail(input.caseId, deadline.description, deadline.due_at), to })),
      );
    }
    return;
  }

  // 50pct / 80pct warning: PRD FR-11 "Emails for ... deadline warnings to
  // staff at 50% and 80% elapsed."
  const fraction = elapsedFraction(new Date(startEvent.at), new Date(deadline.due_at), now);
  const expectedFraction = input.kind === '50pct' ? 0.5 : 0.8;
  if (fraction < expectedFraction - 0.02) return; // fired too early relative to a since-recomputed deadline; skip rather than send a premature warning

  await appendCaseEvent({
    caseId: input.caseId,
    orgId: caseRecord.org_id,
    ownerUserId: caseRecord.owner_user_id,
    eventType: 'deadline_warning_sent',
    actorId: 'system',
    actorRole: 'system',
    at: now.toISOString(),
    payload: { ruleId: input.ruleId, percentElapsed: expectedFraction },
    holidays,
  });

  if (caseRecord.org_id) {
    const staff = await listStaffForOrg(caseRecord.org_id);
    const activeUserIds = staff.filter((s) => s.status === 'active').map((s) => s.user_id);
    const emails = await resolveEmails(activeUserIds);
    await Promise.all(
      emails.map((to) =>
        sendEmail({
          ...deadlineWarningEmail(input.caseId, deadline.description, deadline.due_at, expectedFraction),
          to,
        }),
      ),
    );
  }
}
