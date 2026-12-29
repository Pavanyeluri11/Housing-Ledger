/**
 * Recomputes Deadlines from the real event log and persists the result —
 * the service layer behind PRD section 6's "Deadlines are recomputed from
 * the event log, never stored as the only source of truth." Called after
 * every state-changing event, from the handler layer (not from inside
 * db/case-store.ts's appendCaseEvent itself, so the "derived, not primary"
 * nature stays visible in the call graph).
 */
import { PutCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, TABLE_NAME } from '../db/client.js';
import { deadlinePk, deadlineSk, caseGsi1PkOpenByOrg, caseGsi1SkByDueDate, casePkByOrg, casePkByOwner, caseSk } from '../db/keys.js';
import { loadAllEvents } from '../db/case-store.js';
import { computeDeadlines } from '../clock/rule-engine.js';
import { ruleSetByVersion } from '../clock/select-rule-set.js';
import { isOpenState } from '../state-machine/case-state-machine.js';
import type { HolidaySet } from '../clock/bank-holidays.js';
import { openingEventOf } from '../domain/types.js';
import type { DeadlineRecord, CaseRecord } from '../db/records.js';
import { GetCommand } from '@aws-sdk/lib-dynamodb';

export async function recomputeAndCacheDeadlines(
  caseId: string,
  orgId: string | undefined,
  ownerUserId: string | undefined,
  holidays: HolidaySet,
): Promise<DeadlineRecord[]> {
  const events = await loadAllEvents(caseId);
  // HL-001: each case keeps the rule set it was opened under; the version is
  // in the `submitted` event payload (and on the case record).
  // HL-002: staff-logged cases carry it in `case_opened` instead.
  const openingEvent = openingEventOf(events);
  const versionInLog = openingEvent?.payload['rule_set_version'];
  const ruleSet = ruleSetByVersion(typeof versionInLog === 'string' ? versionInLog : undefined);
  const deadlines = computeDeadlines(ruleSet, events, holidays, new Date());

  const nowIso = new Date().toISOString();
  const records: DeadlineRecord[] = deadlines.map((d) => ({
    PK: deadlinePk(caseId),
    SK: deadlineSk(d.rule_id),
    entity_type: 'DEADLINE',
    case_id: d.case_id,
    rule_id: d.rule_id,
    description: d.description,
    due_at: d.due_at,
    status: d.status,
    is_product_target: d.isProductTarget,
    started_by_seq: d.startedBySeq,
    rule_set_version: ruleSet.version,
    ...(d.source_url ? { source_url: d.source_url } : {}),
    ...(d.source_section ? { source_section: d.source_section } : {}),
    ...(d.needsLegalConfirmation ? { needs_legal_confirmation: true } : {}),
    updated_at: nowIso,
  }));

  // Overwritten wholesale: write the current set, then delete any stale
  // deadline rows for rules that no longer apply (e.g. after a
  // not_significant classification cancels the Awaab clocks) — this is
  // what makes "recomputed, never trusted as stored state" actually true
  // on re-read, rather than leaving a now-irrelevant deadline behind.
  await Promise.all(records.map((r) => ddb.send(new PutCommand({ TableName: TABLE_NAME, Item: r }))));

  const caseGet = await ddb.send(
    new GetCommand({
      TableName: TABLE_NAME,
      Key: { PK: orgId ? casePkByOrg(orgId) : casePkByOwner(ownerUserId!), SK: caseSk(caseId) },
    }),
  );
  const caseRecord = caseGet.Item as CaseRecord | undefined;
  if (caseRecord) {
    const stillApplicableRuleIds = new Set(records.map((r) => r.rule_id));
    const { QueryCommand } = await import('@aws-sdk/lib-dynamodb');
    const existingDeadlines = await ddb.send(
      new QueryCommand({
        TableName: TABLE_NAME,
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
        ExpressionAttributeValues: { ':pk': deadlinePk(caseId), ':prefix': 'DEADLINE#' },
      }),
    );
    const stale = ((existingDeadlines.Items as DeadlineRecord[] | undefined) ?? []).filter(
      (d) => !stillApplicableRuleIds.has(d.rule_id),
    );
    // DeleteItem is denied on this table for every app role (ledger
    // immutability), so a stale cached deadline is overwritten as
    // `superseded` rather than deleted. Readers skip superseded rows.
    await Promise.all(
      stale
        .filter((d) => d.status !== 'superseded')
        .map((d) => ddb.send(new PutCommand({ TableName: TABLE_NAME, Item: { ...d, status: 'superseded', updated_at: nowIso } }))),
    );

    // Nearest open, non-product-target due date drives the org dashboard's
    // "sorted by time left" ordering (FR-12) — product targets are
    // excluded so a 1-working-day triage reminder never outranks a genuine
    // statutory deadline in the sort order.
    const legalOpenDeadlines = deadlines.filter((d) => !d.isProductTarget && d.status === 'open');
    const nearestDueAt = legalOpenDeadlines.length > 0
      ? legalOpenDeadlines.reduce((min, d) => (d.due_at < min ? d.due_at : min), legalOpenDeadlines[0]!.due_at)
      : undefined;

    if (orgId && isOpenState(caseRecord.state)) {
      await ddb.send(
        new PutCommand({
          TableName: TABLE_NAME,
          Item: {
            ...caseRecord,
            nearest_due_at: nearestDueAt,
            GSI1PK: caseGsi1PkOpenByOrg(orgId),
            GSI1SK: caseGsi1SkByDueDate(nearestDueAt ?? '9999-12-31T23:59:59.000Z', caseId),
          },
        }),
      );
    } else if (orgId) {
      const { GSI1PK, GSI1SK, ...withoutGsi1 } = caseRecord as CaseRecord & { GSI1PK?: string; GSI1SK?: string };
      void GSI1PK;
      void GSI1SK;
      await ddb.send(new PutCommand({ TableName: TABLE_NAME, Item: { ...withoutGsi1, nearest_due_at: nearestDueAt } }));
    }
  }

  return records;
}
