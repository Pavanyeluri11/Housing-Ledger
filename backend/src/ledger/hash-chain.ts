/**
 * The append-only hash chain over CaseEvents.
 *
 * PRD section 8 ("Ledger integrity"):
 *   hash = SHA-256(prev_hash || canonical_json(event_without_hash))
 *   using RFC 8785 JSON canonicalisation. The first event uses a fixed
 *   genesis value as prev_hash.
 */

import { createHash } from 'node:crypto';
import type { CaseEvent, CaseEventInput } from '../domain/types.js';
import { canonicalize, type JsonValue } from './jcs.js';

/** Fixed genesis predecessor for seq 0 of every case's chain. 64 zero hex chars — the same width as a real SHA-256 digest, so chain code never needs a special case for "no predecessor". */
export const GENESIS_HASH = '0'.repeat(64);

function eventToJsonValue(event: CaseEventInput): JsonValue {
  // Deliberately listing fields explicitly rather than spreading the object:
  // this is the exact, frozen definition of "event_without_hash" that every
  // past and future hash must agree on. Adding a field here later would
  // invalidate every previously-computed hash, so this list must never
  // change once any real data exists.
  return {
    case_id: event.case_id,
    seq: event.seq,
    event_type: event.event_type,
    actor_id: event.actor_id,
    actor_role: event.actor_role,
    at: event.at,
    payload: event.payload as JsonValue,
  };
}

/**
 * Computes the hash for one event given its predecessor's hash.
 * `hash = SHA256(prev_hash || canonical_json(event_without_hash))` — the
 * concatenation is of raw bytes: the ASCII hex string of prev_hash followed
 * directly by the canonical JSON's UTF-8 bytes (no separator).
 */
export function computeEventHash(event: CaseEventInput, prevHash: string): string {
  if (!/^[0-9a-f]{64}$/.test(prevHash)) {
    throw new Error(`prevHash must be 64 lowercase hex characters, got: ${prevHash}`);
  }
  const canonicalBytes = Buffer.from(canonicalize(eventToJsonValue(event)), 'utf8');
  const prevHashBytes = Buffer.from(prevHash, 'ascii');
  return createHash('sha256').update(Buffer.concat([prevHashBytes, canonicalBytes])).digest('hex');
}

/** Attaches `prev_hash` and `hash` to a CaseEventInput, producing a persistable CaseEvent. */
export function sealEvent(event: CaseEventInput, prevHash: string): CaseEvent {
  return { ...event, prev_hash: prevHash, hash: computeEventHash(event, prevHash) };
}

export type ChainVerificationResult =
  | { readonly valid: true }
  | { readonly valid: false; readonly firstBrokenSeq: number; readonly reason: string };

/**
 * Recomputes every event's hash from its own fields and checks it against
 * the stored hash, and checks each event's prev_hash against the previous
 * event's stored hash — catching both "a payload was edited in place" and
 * "an event was spliced out/reordered" tampering. This is the function
 * behind GET /cases/{id}/verify (FR-10) and behind AC-06/AC-07.
 *
 * Events MUST be passed already sorted by seq ascending; this function
 * does not sort them, so a caller passing an unsorted/incomplete list gets
 * a meaningful "gap" failure rather than a silently wrong answer.
 */
export function verifyChain(events: readonly CaseEvent[]): ChainVerificationResult {
  let expectedPrevHash = GENESIS_HASH;
  for (const event of events) {
    if (event.seq !== events.indexOf(event)) {
      // Defensive: catches a caller passing events out of seq order or with
      // a gap, which would otherwise produce a confusing hash mismatch
      // rather than naming the real problem.
      return { valid: false, firstBrokenSeq: event.seq, reason: 'sequence gap or out-of-order events' };
    }
    if (event.prev_hash !== expectedPrevHash) {
      return { valid: false, firstBrokenSeq: event.seq, reason: 'prev_hash does not match the preceding event' };
    }
    const recomputed = computeEventHash(event, event.prev_hash);
    if (recomputed !== event.hash) {
      return { valid: false, firstBrokenSeq: event.seq, reason: 'stored hash does not match recomputed hash (payload was altered)' };
    }
    expectedPrevHash = event.hash;
  }
  return { valid: true };
}
