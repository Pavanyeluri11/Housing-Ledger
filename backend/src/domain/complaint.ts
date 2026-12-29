/**
 * HL-011: linking a complaint to a case and prompting an Awaab's Law
 * reassessment. Pure, no AWS.
 *
 * The roadmap event shape is `{ stage: 1 | 2 | 'ombudsman', reference,
 * receivedAt }`. Per the "not in scope" line (no complaints module, no
 * complaint timescale clocks) this is informational only: it never moves
 * the case state and never starts a clock. `complaint_linked` is added to
 * the informational set in `state-machine/case-state-machine.ts` (absent
 * from `TRANSITIONS`), so it can be recorded from any state.
 *
 * Never put a complainant's name, email or any other personal data in this
 * payload — only the complaint reference and stage (the same principle as
 * D12: roles/references, not identities). This module cannot verify what a
 * free-text reference contains; that discipline is enforced by staff
 * training and code review, not a runtime check.
 */

export const COMPLAINT_STAGES = [1, 2, 'ombudsman'] as const;
export type ComplaintStage = (typeof COMPLAINT_STAGES)[number];

export const COMPLAINT_REFERENCE_MAX_LENGTH = 100;

export function isComplaintStage(value: unknown): value is ComplaintStage {
  return value === 1 || value === 2 || value === 'ombudsman';
}

export interface ComplaintLinkedPayload {
  readonly stage: ComplaintStage;
  readonly reference: string;
  readonly receivedAt: string;
}

export type Check<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly message: string };

/**
 * Validates a `complaint_linked` request body. `now` lets the handler pass
 * the event's own `at` so the check is deterministic and testable.
 */
export function checkComplaintLink(body: Readonly<Record<string, unknown>>, now: Date): Check<ComplaintLinkedPayload> {
  const stage = body['stage'];
  if (!isComplaintStage(stage)) {
    return { ok: false, message: 'stage must be 1, 2 or "ombudsman"' };
  }
  const reference = typeof body['reference'] === 'string' ? body['reference'].trim() : '';
  if (!reference) return { ok: false, message: 'reference is required: the complaint reference number' };
  if (reference.length > COMPLAINT_REFERENCE_MAX_LENGTH) {
    return { ok: false, message: `reference must be at most ${COMPLAINT_REFERENCE_MAX_LENGTH} characters` };
  }
  const raw = body['receivedAt'];
  const receivedAt = typeof raw === 'string' ? raw : undefined;
  if (!receivedAt || Number.isNaN(Date.parse(receivedAt))) {
    return { ok: false, message: 'receivedAt must be a valid date-time: when the complaint was received' };
  }
  if (Date.parse(receivedAt) > now.getTime() + 2 * 60_000) {
    return { ok: false, message: 'receivedAt cannot be in the future' };
  }
  return { ok: true, value: { stage, reference, receivedAt: new Date(receivedAt).toISOString() } };
}

/** Every `complaint_linked` event on the case, oldest first — for the evidence pack and the UI's "complaints linked" list. */
export function complaintsLinkedOn<E extends { readonly seq: number; readonly event_type: string; readonly payload: Readonly<Record<string, unknown>> }>(
  events: readonly E[],
): ComplaintLinkedPayload[] {
  return [...events]
    .sort((a, b) => a.seq - b.seq)
    .filter((e) => e.event_type === 'complaint_linked')
    .map((e) => e.payload as unknown as ComplaintLinkedPayload);
}
