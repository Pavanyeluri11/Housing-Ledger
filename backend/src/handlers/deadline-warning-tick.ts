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
import { ruleSetByVersion } from '../clock/select-rule-set.js';
import { loadHolidaySet } from '../clock/holiday-source.js';
import { deadlineWarningEmail, deadlineBreachedEmail, type SendEmailInput } from '../notifications/email-templates.js';
import { getOrganisation, listStaffForOrg } from '../db/org-store.js';
import { WRITE_ROLES } from '../auth/roles.js';
import { resolveStaffEmails } from '../services/user-lookup.js';
import { recordEmailOutcome, trySend, type EmailKind } from '../services/report-notifications.js';
import type { HolidaySet } from '../clock/bank-holidays.js';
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
  const ruleSet = ruleSetByVersion(caseRecord.rule_set_version);
  const deadlines = computeDeadlines(ruleSet, events, holidays, now);
  const deadline = deadlines.find((d) => d.rule_id === input.ruleId);
  if (!deadline || deadline.status !== 'open') return; // already met, cancelled, or no longer applicable

  // Per-cycle deadlines (HL-005) are `<rule_id>__<seq>`.
  const rule = ruleSet.rules.find((r) => r.rule_id === input.ruleId.split('__')[0]);
  if (!rule) return;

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
      await notifyOrg(
        caseRecord.org_id,
        input.caseId,
        holidays,
        'deadline_breached',
        deadlineBreachedEmail(input.caseId, deadline.description, deadline.due_at, input.ruleId),
      );
    }
    return;
  }

  // 50pct / 80pct warning: PRD FR-11 "Emails for ... deadline warnings to
  // staff at 50% and 80% elapsed."
  // deadline.startedAt, not the start event's `at`: on a staff-logged case
  // (HL-002) the awareness clock starts at the awareness time, not the entry time.
  const fraction = elapsedFraction(new Date(deadline.startedAt), new Date(deadline.due_at), now);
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
    await notifyOrg(
      caseRecord.org_id,
      input.caseId,
      holidays,
      'deadline_warning',
      deadlineWarningEmail(input.caseId, deadline.description, deadline.due_at, expectedFraction, input.ruleId),
    );
  }
}

/**
 * HL-016: warnings and breaches go to the org's repairs inbox as well as to
 * each active staff member. Sends never throw. The repairs-inbox send is
 * recorded in the ledger (email_delivered / email_failed); per-staff sends
 * are only logged, so a large team doesn't flood the case timeline.
 */
async function notifyOrg(
  orgId: string,
  caseId: string,
  holidays: HolidaySet,
  kind: EmailKind,
  email: SendEmailInput,
): Promise<void> {
  try {
    const [org, staff] = await Promise.all([getOrganisation(orgId), listStaffForOrg(orgId)]);
    const activeUserIds = staff.filter((s) => s.status === 'active' && WRITE_ROLES.includes(s.role)).map((s) => s.user_id);
    const repairsInbox = org?.repairs_email ?? '';
    const staffEmails = (await resolveStaffEmails(activeUserIds)).filter(
      (e) => e.toLowerCase() !== repairsInbox.toLowerCase(),
    );
    const [inboxOutcome] = await Promise.all([
      trySend({ ...email, to: repairsInbox }),
      ...staffEmails.map((to) => trySend({ ...email, to })),
    ]);
    await recordEmailOutcome({ caseId, orgId, ownerUserId: undefined, holidays }, kind, 'repairs_inbox', inboxOutcome!);
  } catch (err) {
    console.error('[email] deadline notification failed', err);
  }
}
