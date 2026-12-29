/**
 * HL-015: correcting a mistaken classification. Pure, no AWS.
 *
 * A correction is a NEW `reclassified` event `{ from, to, reason }`; the
 * original `classified` event is never edited or deleted. The case's
 * current classification is the latest of the two in the log.
 *
 * Clocks keyed on `awareness` keep counting from the ORIGINAL awareness
 * time (the `submitted` event), so a correction can't buy extra time.
 */
import type { CaseClassification, CaseEvent } from '../domain/types.js';

export const RECLASSIFY_MIN_REASON_LENGTH = 10;

const CLASSIFICATIONS: readonly CaseClassification[] = ['emergency', 'significant', 'not_significant'];

export function isClassification(value: unknown): value is CaseClassification {
  return typeof value === 'string' && (CLASSIFICATIONS as readonly string[]).includes(value);
}

/** The classification in force: the latest `classified` or `reclassified` event, by seq. */
export function currentClassification(events: readonly Pick<CaseEvent, 'seq' | 'event_type' | 'payload'>[]): CaseClassification | undefined {
  let current: CaseClassification | undefined;
  for (const e of [...events].sort((a, b) => a.seq - b.seq)) {
    if (e.event_type === 'classified' && isClassification(e.payload['classification'])) current = e.payload['classification'];
    if (e.event_type === 'reclassified' && isClassification(e.payload['to'])) current = e.payload['to'];
  }
  return current;
}

export type ReclassifyCheck =
  | { readonly ok: true; readonly payload: { readonly from: CaseClassification; readonly to: CaseClassification; readonly reason: string } }
  | { readonly ok: false; readonly message: string };

/**
 * Validates a reclassify request against the event log. `from` always comes
 * from the log, never from the client. Whether the case is still before
 * investigation is the state machine's job (only `triaged` and
 * `normal_repair` accept `reclassified`).
 */
export function checkReclassify(
  events: readonly Pick<CaseEvent, 'seq' | 'event_type' | 'payload'>[],
  body: Readonly<Record<string, unknown>>,
): ReclassifyCheck {
  const to = body['to'];
  if (!isClassification(to)) return { ok: false, message: 'to must be one of: emergency, significant, not_significant' };
  const reason = typeof body['reason'] === 'string' ? body['reason'].trim() : '';
  if (reason.length < RECLASSIFY_MIN_REASON_LENGTH) {
    return { ok: false, message: `a reason of at least ${RECLASSIFY_MIN_REASON_LENGTH} characters is required` };
  }
  const from = currentClassification(events);
  if (!from) return { ok: false, message: 'this case has not been classified yet; classify it instead' };
  if (from === to) return { ok: false, message: `the case is already classified as ${to}` };
  return { ok: true, payload: { from, to, reason } };
}
