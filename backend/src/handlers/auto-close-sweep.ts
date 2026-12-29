/**
 * Scheduled sweep (runs daily via an EventBridge rate schedule, not a
 * one-off): finds cases sitting in "resolved" state with no tenant
 * response for 10 working days, and auto-closes them. PRD section 8 case
 * states table: "resolved -> tenant_confirmed or no response for 10
 * working days -> closed."
 *
 * A sweep (rather than one more one-off EventBridge Scheduler entry per
 * case) is the simpler option here: "no response" is an absence of an
 * event, which a one-off fire-at-time-T check can detect perfectly well
 * (same pattern as the deadline due-check), but a DAILY SWEEP avoids
 * creating a fourth per-rule schedule for every single resolved case and
 * is adequate for the PRD's day-granularity requirement ("10 working
 * days", not "10 working days to the second").
 */
import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, TABLE_NAME } from '../db/client.js';
import { caseGsi1PkOpenByOrg } from '../db/keys.js';
import { loadAllEvents, appendCaseEvent } from '../db/case-store.js';
import { orgIdsForSweep } from '../db/org-store.js';
import { loadHolidaySet } from '../clock/holiday-source.js';
import { addWorkingDaysSkippingHolidays } from '../clock/bank-holidays.js';
import { toLondonDate } from '../clock/london-time.js';
import type { CaseRecord } from '../db/records.js';

// Every org is processed: `orgIdsForSweep` lists all orgs from the sparse
// GSI2 `ORGLIST` index and adds any `orgIds` still passed in the
// EventBridge input (the old `pilotOrgIds` list), de-duplicated
// (DECISIONS.md D20).
export interface AutoCloseSweepInput {
  readonly orgIds?: readonly string[];
}

export async function handler(input: AutoCloseSweepInput): Promise<{ closedCount: number }> {
  const holidays = await loadHolidaySet();
  const now = new Date();
  let closedCount = 0;

  const orgIds = await orgIdsForSweep('auto-close-sweep', input?.orgIds);
  console.log(JSON.stringify({ msg: 'auto-close sweep', orgCount: orgIds.length }));

  for (const orgId of orgIds) {
    const result = await ddb.send(
      new QueryCommand({
        TableName: TABLE_NAME,
        IndexName: 'GSI1',
        KeyConditionExpression: 'GSI1PK = :pk',
        ExpressionAttributeValues: { ':pk': caseGsi1PkOpenByOrg(orgId) },
      }),
    );
    const openCases = ((result.Items as CaseRecord[] | undefined) ?? []).filter((c) => c.state === 'resolved');

    for (const caseRecord of openCases) {
      const events = await loadAllEvents(caseRecord.case_id);
      const resolvedEvent = [...events].reverse().find((e) => e.event_type === 'made_safe' || e.event_type === 'further_works_done' || e.event_type === 'spw_completed');
      // "resolved" is reached via further_works_done (PRD table); fall back
      // to the most recent event's timestamp if that specific one is somehow
      // absent, rather than skip the case silently.
      const resolvedAt = resolvedEvent ? new Date(resolvedEvent.at) : new Date(events[events.length - 1]!.at);

      const tenHundredWorkingDaysLater = addWorkingDaysSkippingHolidays(toLondonDate(resolvedAt), 10, holidays);
      const deadlineDate = new Date(Date.UTC(tenHundredWorkingDaysLater.year, tenHundredWorkingDaysLater.month - 1, tenHundredWorkingDaysLater.day, 23, 59, 59));

      if (now.getTime() <= deadlineDate.getTime()) continue; // not yet 10 working days

      try {
        await appendCaseEvent({
          caseId: caseRecord.case_id,
          orgId: caseRecord.org_id,
          ownerUserId: caseRecord.owner_user_id,
          eventType: 'auto_closed',
          actorId: 'system',
          actorRole: 'system',
          at: now.toISOString(),
          payload: { reason: 'no tenant response within 10 working days of resolution' },
          holidays,
        });
        closedCount += 1;
      } catch {
        // Case moved on (e.g. tenant confirmed/disputed) between the Query
        // read and this append — the state-machine gate already refused
        // the stale auto_closed transition, which is correct behaviour,
        // not an error to surface; just skip it this sweep.
      }
    }
  }

  return { closedCount };
}
