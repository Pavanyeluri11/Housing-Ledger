/**
 * EventBridge Scheduler integration — PRD section 6, Implementation:
 * "EventBridge Scheduler creates one-off schedules for the 50% and 80%
 * warnings and for each due time, and cancels them when the step completes."
 */
import { SchedulerClient, CreateScheduleCommand, DeleteScheduleCommand, UpdateScheduleCommand } from '@aws-sdk/client-scheduler';
import type { ScheduleState } from '@aws-sdk/client-scheduler';

const scheduler = new SchedulerClient({});
const TARGET_LAMBDA_ARN = process.env['DEADLINE_WARNING_FN_ARN'] ?? '';
const SCHEDULER_ROLE_ARN = process.env['SCHEDULER_ROLE_ARN'] ?? '';

function scheduleNameFor(caseId: string, ruleId: string, kind: '50pct' | '80pct' | 'due'): string {
  // EventBridge Scheduler names must be <=64 chars, alphanumeric/-/_ only;
  // case/rule ids are UUID-safe already, so a simple join is sufficient.
  return `hl-${kind}-${caseId}-${ruleId}`.slice(0, 64);
}

function toAtExpression(instant: Date): string {
  // "at(yyyy-mm-ddThh:mm:ss)" — Scheduler's one-off exact-timestamp syntax,
  // evaluated in UTC here (no --schedule-expression-timezone override) so
  // this matches the UTC instants the clock engine already produces.
  return `at(${instant.toISOString().replace(/\.\d{3}Z$/, '')})`;
}

export interface ScheduleDeadlineWarningsInput {
  readonly caseId: string;
  readonly ruleId: string;
  readonly startedAt: Date;
  readonly dueAt: Date;
}

/**
 * Creates (or replaces) the three one-off schedules for one deadline: the
 * 50% and 80% elapsed warnings (FR-11) and the due-time check itself. All
 * three target the SAME deadline-warning Lambda, which re-derives current
 * status from the real event log at fire time rather than trusting
 * anything baked into the schedule payload — so a schedule firing late, or
 * against a deadline that has since been met, is harmless (PRD section 6:
 * deadlines are always recomputed, never trusted as stored state).
 */
export async function scheduleDeadlineWarnings(input: ScheduleDeadlineWarningsInput): Promise<void> {
  const totalMs = input.dueAt.getTime() - input.startedAt.getTime();
  if (totalMs <= 0) return; // already overdue at creation time; nothing to schedule

  const fiftyPercent = new Date(input.startedAt.getTime() + totalMs * 0.5);
  const eightyPercent = new Date(input.startedAt.getTime() + totalMs * 0.8);

  const schedules: Array<{ kind: '50pct' | '80pct' | 'due'; at: Date }> = [
    { kind: '50pct', at: fiftyPercent },
    { kind: '80pct', at: eightyPercent },
    { kind: 'due', at: input.dueAt },
  ];

  await Promise.all(
    schedules
      .filter((s) => s.at.getTime() > Date.now()) // never schedule something already in the past
      .map((s) => upsertSchedule(scheduleNameFor(input.caseId, input.ruleId, s.kind), s.at, input.caseId, input.ruleId, s.kind)),
  );
}

async function upsertSchedule(name: string, at: Date, caseId: string, ruleId: string, kind: string): Promise<void> {
  const command = new CreateScheduleCommand({
    Name: name,
    ScheduleExpression: toAtExpression(at),
    FlexibleTimeWindow: { Mode: 'OFF' },
    Target: {
      Arn: TARGET_LAMBDA_ARN,
      RoleArn: SCHEDULER_ROLE_ARN,
      Input: JSON.stringify({ caseId, ruleId, kind }),
    },
    // Auto-deletes the one-off schedule once it fires, per AWS's own
    // recommendation — otherwise completed one-time schedules keep
    // counting against the per-account schedule quota indefinitely.
    ActionAfterCompletion: 'DELETE' as const,
    State: 'ENABLED' as ScheduleState,
  });
  try {
    await scheduler.send(command);
  } catch (err) {
    if (err instanceof Error && err.name === 'ConflictException') {
      // A schedule with this name already exists (deadline recomputed
      // after an earlier event) — replace it with the fresh time.
      await scheduler.send(
        new UpdateScheduleCommand({
          Name: name,
          ScheduleExpression: toAtExpression(at),
          FlexibleTimeWindow: { Mode: 'OFF' },
          Target: command.input.Target!,
          ActionAfterCompletion: 'DELETE' as const,
          State: 'ENABLED' as ScheduleState,
        }),
      );
      return;
    }
    throw err;
  }
}

/** Cancels all three schedules for a rule — PRD: "cancels them when the step completes." */
export async function cancelDeadlineWarnings(caseId: string, ruleId: string): Promise<void> {
  await Promise.all(
    (['50pct', '80pct', 'due'] as const).map(async (kind) => {
      try {
        await scheduler.send(new DeleteScheduleCommand({ Name: scheduleNameFor(caseId, ruleId, kind) }));
      } catch (err) {
        if (!(err instanceof Error && err.name === 'ResourceNotFoundException')) throw err;
        // Already fired/deleted/never created — not an error for a cancel.
      }
    }),
  );
}
