import { describe, it, expect } from 'vitest';
import { buildMerkleRoot, sha256Hex, EMPTY_MERKLE_ROOT } from '../src/anchoring/merkle.js';

describe('buildMerkleRoot', () => {
  it('returns the fixed empty-root sentinel for zero leaves', () => {
    expect(buildMerkleRoot([])).toBe(EMPTY_MERKLE_ROOT);
    expect(buildMerkleRoot([])).toMatch(/^0{64}$/);
  });

  it('returns the single leaf itself for one leaf', () => {
    const leaf = sha256Hex('a');
    expect(buildMerkleRoot([leaf])).toBe(leaf);
  });

  it('is deterministic for the same input', () => {
    const leaves = [sha256Hex('a'), sha256Hex('b'), sha256Hex('c')];
    expect(buildMerkleRoot(leaves)).toBe(buildMerkleRoot(leaves));
  });

  it('is sensitive to leaf order (caller must pass a fixed, deterministic order)', () => {
    const leaves = [sha256Hex('a'), sha256Hex('b'), sha256Hex('c')];
    const reordered = [sha256Hex('b'), sha256Hex('a'), sha256Hex('c')];
    expect(buildMerkleRoot(leaves)).not.toBe(buildMerkleRoot(reordered));
  });

  it('changing any one leaf changes the root', () => {
    const leaves = [sha256Hex('a'), sha256Hex('b'), sha256Hex('c'), sha256Hex('d')];
    const tampered = [sha256Hex('a'), sha256Hex('B'), sha256Hex('c'), sha256Hex('d')];
    expect(buildMerkleRoot(leaves)).not.toBe(buildMerkleRoot(tampered));
  });

  it('handles an odd number of leaves (duplicate-last convention) without throwing', () => {
    const leaves = [sha256Hex('a'), sha256Hex('b'), sha256Hex('c')];
    expect(() => buildMerkleRoot(leaves)).not.toThrow();
    expect(buildMerkleRoot(leaves)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('produces a 64-hex-char root for a large leaf set', () => {
    const leaves = Array.from({ length: 37 }, (_, i) => sha256Hex(`leaf-${i}`));
    expect(buildMerkleRoot(leaves)).toMatch(/^[0-9a-f]{64}$/);
  });
});
