/**
 * Merkle tree over leaf hashes — pure, no AWS dependencies.
 *
 * HL-009 ("Daily hash anchoring outside the main data store"): a scheduled
 * Lambda computes one Merkle root per org over the latest ledger hash of
 * every case, so an org's entire set of case chains can be committed to a
 * single, small, immutable value written outside DynamoDB (see
 * `anchor.ts` and `../handlers/daily-anchor-sweep.ts`).
 *
 * This module is deliberately the simplest correct Merkle construction
 * (roadmap: "Not in scope: blockchain") — no inclusion-proof paths are
 * built, because the anchor embeds every leaf directly (pilot scale: tens
 * of cases per org, not millions), so a verifier can always recompute the
 * whole root from the published leaf list rather than needing a per-leaf
 * proof. If org sizes ever grow large enough that this becomes
 * expensive, inclusion proofs are a natural follow-up — not needed yet.
 */

import { createHash } from 'node:crypto';

/** SHA-256 of a UTF-8 string, as lowercase hex — the hash primitive used everywhere else in the ledger (hash-chain.ts). */
export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

/** SHA-256 over the concatenated raw bytes of two hex-encoded hashes (not their hex strings) — matches hash-chain.ts's own `prevHash || canonicalBytes` convention of hashing raw bytes, not text. */
function hashPair(leftHex: string, rightHex: string): string {
  return createHash('sha256')
    .update(Buffer.concat([Buffer.from(leftHex, 'hex'), Buffer.from(rightHex, 'hex')]))
    .digest('hex');
}

/**
 * Fixed root for an org with no anchorable cases, distinct from any real
 * hash (SHA-256 of the empty string can't collide with a pairwise hash of
 * 64-hex-char inputs in practice, but using an explicit all-zero sentinel,
 * the same convention as the ledger's own GENESIS_HASH, makes the "empty"
 * case visually obvious rather than looking like a real root).
 */
export const EMPTY_MERKLE_ROOT = '0'.repeat(64);

/**
 * Builds a Merkle root from leaf hashes, in the order given — callers MUST
 * pass leaves in a fixed, deterministic order (anchor.ts sorts by case_id)
 * so the same set of cases always produces the same root regardless of
 * e.g. DynamoDB Query result ordering.
 *
 * Odd node counts at any level duplicate the last node (the common
 * "Bitcoin-style" convention) — simple, and sufficient since nothing here
 * needs the stronger anti-duplication guarantees that matter in a
 * multi-party protocol.
 */
export function buildMerkleRoot(leafHashes: readonly string[]): string {
  if (leafHashes.length === 0) return EMPTY_MERKLE_ROOT;
  let level = [...leafHashes];
  while (level.length > 1) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i]!;
      const right = i + 1 < level.length ? level[i + 1]! : left; // duplicate the last odd node
      next.push(hashPair(left, right));
    }
    level = next;
  }
  return level[0]!;
}
