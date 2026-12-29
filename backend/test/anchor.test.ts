import { describe, it, expect } from 'vitest';
import {
  buildAnchorDocument,
  verifyAnchorSelfConsistency,
  checkCaseAgainstAnchor,
  anchorObjectKey,
  ANCHOR_SCHEMA_VERSION,
  ANCHOR_ALGORITHM,
  type AnchorDocument,
} from '../src/anchoring/anchor.js';

describe('buildAnchorDocument', () => {
  it('sorts cases by caseId regardless of input order, and stamps the schema/algorithm', () => {
    const doc = buildAnchorDocument({
      orgId: 'org-1',
      anchorDate: '2026-12-27',
      generatedAt: '2026-12-27T06:00:00.000Z',
      cases: [
        { caseId: 'case-b', tailSeq: 2, tailHash: 'b'.repeat(64) },
        { caseId: 'case-a', tailSeq: 1, tailHash: 'a'.repeat(64) },
      ],
    });

    expect(doc.schemaVersion).toBe(ANCHOR_SCHEMA_VERSION);
    expect(doc.algorithm).toBe(ANCHOR_ALGORITHM);
    expect(doc.cases.map((c) => c.caseId)).toEqual(['case-a', 'case-b']);
    expect(doc.leafCount).toBe(2);
    expect(doc.rfc3161).toBeNull();
    expect(doc.merkleRoot).toMatch(/^[0-9a-f]{64}$/);
  });

  it('an org with no anchorable cases gets a deterministic empty-root document', () => {
    const doc = buildAnchorDocument({ orgId: 'org-empty', anchorDate: '2026-12-27', generatedAt: '2026-12-27T06:00:00.000Z', cases: [] });
    expect(doc.leafCount).toBe(0);
    expect(doc.cases).toEqual([]);
    expect(doc.merkleRoot).toMatch(/^0{64}$/);
  });
});

describe('verifyAnchorSelfConsistency', () => {
  it('passes for an untouched document', () => {
    const doc = buildAnchorDocument({
      orgId: 'org-1',
      anchorDate: '2026-12-27',
      generatedAt: '2026-12-27T06:00:00.000Z',
      cases: [
        { caseId: 'case-a', tailSeq: 3, tailHash: 'a'.repeat(64) },
        { caseId: 'case-b', tailSeq: 1, tailHash: 'b'.repeat(64) },
      ],
    });
    expect(verifyAnchorSelfConsistency(doc)).toBe(true);
  });

  it('fails if a case entry is edited after the document was built (merkleRoot kept stale)', () => {
    const doc = buildAnchorDocument({
      orgId: 'org-1',
      anchorDate: '2026-12-27',
      generatedAt: '2026-12-27T06:00:00.000Z',
      cases: [{ caseId: 'case-a', tailSeq: 3, tailHash: 'a'.repeat(64) }],
    });
    const tampered: AnchorDocument = {
      ...doc,
      cases: [{ caseId: 'case-a', tailSeq: 3, tailHash: 'f'.repeat(64) }], // tailHash swapped, merkleRoot NOT recomputed
    };
    expect(verifyAnchorSelfConsistency(tampered)).toBe(false);
  });
});

describe('checkCaseAgainstAnchor', () => {
  const doc = buildAnchorDocument({
    orgId: 'org-1',
    anchorDate: '2026-12-27',
    generatedAt: '2026-12-27T06:00:00.000Z',
    cases: [{ caseId: 'case-a', tailSeq: 2, tailHash: 'abc123'.padEnd(64, '0') }],
  });

  it('ok when the current chain still has the exact hash at the anchored seq', () => {
    const result = checkCaseAgainstAnchor(doc, 'case-a', [
      { seq: 0, hash: 'x'.repeat(64) },
      { seq: 1, hash: 'y'.repeat(64) },
      { seq: 2, hash: 'abc123'.padEnd(64, '0') },
      { seq: 3, hash: 'z'.repeat(64) }, // events added after the anchor are fine
    ]);
    expect(result).toEqual({ ok: true, checked: true });
  });

  it('fails and names the mismatch when the chain was rewritten after anchoring', () => {
    const result = checkCaseAgainstAnchor(doc, 'case-a', [
      { seq: 0, hash: 'x'.repeat(64) },
      { seq: 1, hash: 'y'.repeat(64) },
      { seq: 2, hash: 'REWRITTEN'.padEnd(64, '9') }, // tampered: no longer matches the anchor
    ]);
    expect(result.ok).toBe(false);
    expect(result.checked).toBe(true);
    if (!result.ok) expect(result.reason).toMatch(/seq 2/);
  });

  it('fails if the anchored seq is missing from the current chain entirely (e.g. truncated)', () => {
    const result = checkCaseAgainstAnchor(doc, 'case-a', [{ seq: 0, hash: 'x'.repeat(64) }]);
    expect(result.ok).toBe(false);
  });

  it('a case absent from this anchor (opened after the sweep ran) is reported ok, unchecked', () => {
    const result = checkCaseAgainstAnchor(doc, 'case-never-anchored', [{ seq: 0, hash: 'x'.repeat(64) }]);
    expect(result).toEqual({ ok: true, checked: false });
  });
});

describe('anchorObjectKey', () => {
  it('builds the fixed, documented S3 key shape', () => {
    expect(anchorObjectKey('org-1', '2026-12-27')).toBe('anchors/org-1/2026-12-27.json');
  });
});
