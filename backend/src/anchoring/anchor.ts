/**
 * The daily anchor document's shape, and the pure functions to build and
 * check one.
 *
 * HL-009 ("Daily hash anchoring outside the main data store"): once a day,
 * `handlers/daily-anchor-sweep.ts` takes the current chain-tail hash of
 * every case in an org, Merkle-roots them (merkle.ts), and writes one small
 * JSON document to a separate Object Lock bucket (`infra/lib/data-construct.ts`'s
 * `anchorBucket`) — outside the main DynamoDB table, so an admin who could
 * in principle `PutItem` over a case's ledger rows (README "What's
 * tamper-evident, and what isn't") can't also rewrite yesterday's anchor to
 * match.
 *
 * ## Shape (stable contract for HL-008's offline verifier to reuse)
 *
 * One object per org per day, written to
 * `s3://<anchorBucketName>/anchors/<orgId>/<anchorDate>.json`
 * (`anchorDate` is the Europe/London calendar date the sweep ran, e.g.
 * "2026-12-27" — see `anchorObjectKey`). The JSON body is an
 * `AnchorDocument` (below): a `schemaVersion`, `orgId`, `anchorDate`,
 * `generatedAt` (the exact run instant), `algorithm`, a `cases[]` array of
 * every case's `{ caseId, tailSeq, tailHash }` as of that run (sorted by
 * `caseId` — the fixed leaf order), the resulting `merkleRoot`, and an
 * `rfc3161` field that is `null` for now (DECISIONS.md D17: no external
 * timestamping authority yet; this is the one-line place to add it later —
 * the token/receipt bytes from a chosen TSA would go here once the owner
 * picks one, with no other shape change needed).
 *
 * ## How a future verifier checks a case against it (for HL-008)
 *
 * 1. Fetch the org's most recent anchor whose `anchorDate` is on or before
 *    the date you want to check, and recompute its own self-consistency:
 *    `verifyAnchorSelfConsistency(doc)` rebuilds the Merkle root from
 *    `doc.cases` and compares it to `doc.merkleRoot` — this alone proves
 *    the anchor file itself wasn't edited after it was written (the whole
 *    point of anchoring: this file lives outside DynamoDB and should be
 *    read-only/Object-Locked, so this check is really "is the anchor file
 *    well-formed", not a defence against anyone who can overwrite S3 too —
 *    Object Lock compliance mode is what makes that additionally
 *    impossible for the retention period).
 * 2. Recompute the case's own hash chain from its full, ordered event log
 *    (the same `verifyChain`-style recomputation `GET /verify` already
 *    does) to get each event's own recomputed `hash` by `seq`.
 * 3. Call `checkCaseAgainstAnchor(doc, caseId, recomputedEvents)`. It looks
 *    up the case's `{ tailSeq, tailHash }` entry in `doc.cases` and checks
 *    that the event at that exact `seq` in the FRESHLY recomputed chain
 *    still hashes to `tailHash`. A case with no entry in that anchor
 *    (e.g. opened after that day's sweep ran) is reported `ok: true` with
 *    no claim made — there's nothing to check yet.
 *
 * This is the anti-rewrite property anchoring is really for: an attacker
 * who rewrites the whole chain in DynamoDB can make the NEW chain
 * internally self-consistent (so `GET /verify`'s own recomputation alone
 * wouldn't catch it), but the event at the anchored `seq` will no longer
 * hash to the value an untouchable, pre-dated, external anchor recorded
 * for it — `checkCaseAgainstAnchor` is exactly that comparison.
 */

import { canonicalize, type JsonValue } from '../ledger/jcs.js';
import { buildMerkleRoot, sha256Hex } from './merkle.js';

export const ANCHOR_SCHEMA_VERSION = 'housingledger-anchor-v1';
export const ANCHOR_ALGORITHM = 'sha256-merkle-v1';

export interface AnchorCaseEntry {
  readonly caseId: string;
  /** The highest ledger event seq this case had when the anchor was built. */
  readonly tailSeq: number;
  /** That event's own `hash` (the chain tail at anchor time), not a re-derived value. */
  readonly tailHash: string;
}

export interface AnchorDocument {
  readonly schemaVersion: typeof ANCHOR_SCHEMA_VERSION;
  readonly orgId: string;
  /** Europe/London calendar date (YYYY-MM-DD) this anchor covers. */
  readonly anchorDate: string;
  /** Exact instant the sweep ran, UTC ISO-8601. */
  readonly generatedAt: string;
  readonly algorithm: typeof ANCHOR_ALGORITHM;
  readonly leafCount: number;
  /** Sorted by caseId ascending — the fixed, deterministic leaf order (merkle.ts requires a fixed order). */
  readonly cases: readonly AnchorCaseEntry[];
  readonly merkleRoot: string;
  /**
   * Placeholder for an RFC 3161 timestamp token from an external time-
   * stamping authority, deliberately left unset (DECISIONS.md D17: no
   * vendor chosen yet). `null` for now; a future change fills this in
   * without needing any other shape change.
   */
  readonly rfc3161: null;
}

function caseEntryToJsonValue(entry: AnchorCaseEntry): JsonValue {
  return { caseId: entry.caseId, tailSeq: entry.tailSeq, tailHash: entry.tailHash };
}

/** The Merkle leaf for one case: binds case id + seq + hash together, so a leaf can't be silently re-attributed to a different case or seq even though `doc.cases` also lists them in the clear. */
export function leafHashFor(entry: AnchorCaseEntry): string {
  return sha256Hex(canonicalize(caseEntryToJsonValue(entry)));
}

/** The S3 key the sweep writes this org/date's anchor to, outside the main table on purpose (README "What's tamper-evident, and what isn't"). */
export function anchorObjectKey(orgId: string, anchorDate: string): string {
  return `anchors/${orgId}/${anchorDate}.json`;
}

/**
 * Builds one day's anchor document for one org. `cases` need not be
 * pre-sorted; this function fixes the order.
 */
export function buildAnchorDocument(input: {
  readonly orgId: string;
  readonly anchorDate: string;
  readonly generatedAt: string;
  readonly cases: readonly AnchorCaseEntry[];
}): AnchorDocument {
  const sortedCases = [...input.cases].sort((a, b) => a.caseId.localeCompare(b.caseId));
  const leaves = sortedCases.map(leafHashFor);
  return {
    schemaVersion: ANCHOR_SCHEMA_VERSION,
    orgId: input.orgId,
    anchorDate: input.anchorDate,
    generatedAt: input.generatedAt,
    algorithm: ANCHOR_ALGORITHM,
    leafCount: sortedCases.length,
    cases: sortedCases,
    merkleRoot: buildMerkleRoot(leaves),
    rfc3161: null,
  };
}

/**
 * Recomputes the Merkle root from `doc.cases` and checks it against
 * `doc.merkleRoot` — proves the anchor document's own contents agree with
 * its own root (step 1 of the verifier recipe above).
 */
export function verifyAnchorSelfConsistency(doc: AnchorDocument): boolean {
  const leaves = [...doc.cases].sort((a, b) => a.caseId.localeCompare(b.caseId)).map(leafHashFor);
  return buildMerkleRoot(leaves) === doc.merkleRoot;
}

export type CaseAnchorCheckResult =
  | { readonly ok: true; readonly checked: boolean; readonly reason?: string }
  | { readonly ok: false; readonly checked: true; readonly reason: string };

/**
 * Checks one case's freshly recomputed event chain against this anchor
 * (step 3 of the verifier recipe above). `recomputedEvents` must be the
 * case's full event list, in seq order, with each event's OWN recomputed
 * hash (not blindly trusted from storage) — exactly what `verifyChain`-style
 * recomputation already produces.
 */
export function checkCaseAgainstAnchor(
  doc: AnchorDocument,
  caseId: string,
  recomputedEvents: readonly { readonly seq: number; readonly hash: string }[],
): CaseAnchorCheckResult {
  const entry = doc.cases.find((c) => c.caseId === caseId);
  if (!entry) {
    // Nothing to check: this case wasn't anchored on this date (e.g. opened afterwards).
    return { ok: true, checked: false };
  }
  const atTailSeq = recomputedEvents.find((e) => e.seq === entry.tailSeq);
  if (!atTailSeq) {
    return { ok: false, checked: true, reason: `anchored seq ${entry.tailSeq} is missing from the case's current chain` };
  }
  if (atTailSeq.hash !== entry.tailHash) {
    return {
      ok: false,
      checked: true,
      reason: `event seq ${entry.tailSeq} now hashes to ${atTailSeq.hash}, but the anchor from ${doc.anchorDate} recorded ${entry.tailHash}`,
    };
  }
  return { ok: true, checked: true };
}
