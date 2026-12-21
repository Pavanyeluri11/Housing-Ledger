import { describe, it, expect } from 'vitest';
import { GENESIS_HASH, computeEventHash, sealEvent, verifyChain } from '../src/ledger/hash-chain.js';
import type { CaseEvent, CaseEventInput } from '../src/domain/types.js';

function baseInput(seq: number, overrides: Partial<CaseEventInput> = {}): CaseEventInput {
  return {
    case_id: 'case-001',
    seq,
    event_type: 'submitted',
    actor_id: 'tenant-1',
    actor_role: 'tenant',
    at: '2026-11-13T09:00:00.000Z',
    payload: { hazard_type: 'damp_mould' },
    ...overrides,
  };
}

describe('hash-chain', () => {
  it('rejects a prevHash that is not 64 lowercase hex characters', () => {
    expect(() => computeEventHash(baseInput(0), 'not-a-hash')).toThrow(/64 lowercase hex/);
    expect(() => computeEventHash(baseInput(0), 'A'.repeat(64))).toThrow(/64 lowercase hex/); // uppercase rejected
  });

  it('GENESIS_HASH is 64 zero hex characters', () => {
    expect(GENESIS_HASH).toBe('0'.repeat(64));
    expect(GENESIS_HASH).toHaveLength(64);
  });

  it('produces a 64-character lowercase hex digest', () => {
    const hash = computeEventHash(baseInput(0), GENESIS_HASH);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('is deterministic for identical input', () => {
    const a = computeEventHash(baseInput(0), GENESIS_HASH);
    const b = computeEventHash(baseInput(0), GENESIS_HASH);
    expect(a).toBe(b);
  });

  it('changes if the payload changes', () => {
    const a = computeEventHash(baseInput(0, { payload: { hazard_type: 'damp_mould' } }), GENESIS_HASH);
    const b = computeEventHash(baseInput(0, { payload: { hazard_type: 'gas_smell' } }), GENESIS_HASH);
    expect(a).not.toBe(b);
  });

  it('changes if prevHash changes (same event content, different predecessor)', () => {
    const otherHash = computeEventHash(baseInput(0), GENESIS_HASH); // any valid 64-hex string
    const a = computeEventHash(baseInput(1), GENESIS_HASH);
    const b = computeEventHash(baseInput(1), otherHash);
    expect(a).not.toBe(b);
  });

  it('changes if actor_id changes (hash covers the full event, not just the payload)', () => {
    const a = computeEventHash(baseInput(0, { actor_id: 'tenant-1' }), GENESIS_HASH);
    const b = computeEventHash(baseInput(0, { actor_id: 'tenant-2' }), GENESIS_HASH);
    expect(a).not.toBe(b);
  });

  it('changes if the "at" timestamp changes', () => {
    const a = computeEventHash(baseInput(0, { at: '2026-11-13T09:00:00.000Z' }), GENESIS_HASH);
    const b = computeEventHash(baseInput(0, { at: '2026-11-13T09:00:00.001Z' }), GENESIS_HASH);
    expect(a).not.toBe(b);
  });

  it('sealEvent attaches prev_hash and a matching hash', () => {
    const sealed = sealEvent(baseInput(0), GENESIS_HASH);
    expect(sealed.prev_hash).toBe(GENESIS_HASH);
    expect(sealed.hash).toBe(computeEventHash(baseInput(0), GENESIS_HASH));
  });
});

describe('verifyChain', () => {
  function buildValidChain(length: number): CaseEvent[] {
    const events: CaseEvent[] = [];
    let prevHash = GENESIS_HASH;
    for (let seq = 0; seq < length; seq++) {
      const sealed = sealEvent(baseInput(seq, { event_type: seq === 0 ? 'submitted' : 'comment_added' }), prevHash);
      events.push(sealed);
      prevHash = sealed.hash;
    }
    return events;
  }

  it('reports valid for an untampered chain', () => {
    const chain = buildValidChain(5);
    expect(verifyChain(chain)).toEqual({ valid: true });
  });

  it('reports valid for a single-event (genesis-only) chain', () => {
    const chain = buildValidChain(1);
    expect(verifyChain(chain)).toEqual({ valid: true });
  });

  it('reports valid for an empty chain', () => {
    expect(verifyChain([])).toEqual({ valid: true });
  });

  // --- AC-06: "Any ledger event payload changed directly in DynamoDB" -> "/verify fails and names that event" ---
  it('detects a payload altered in place, naming the correct seq', () => {
    const chain = buildValidChain(5);
    const tampered = [...chain];
    tampered[2] = { ...tampered[2]!, payload: { hazard_type: 'TAMPERED' } };
    const result = verifyChain(tampered);
    expect(result).toEqual({
      valid: false,
      firstBrokenSeq: 2,
      reason: 'stored hash does not match recomputed hash (payload was altered)',
    });
  });

  it('detects the actor_id being altered in place', () => {
    const chain = buildValidChain(3);
    const tampered = [...chain];
    tampered[1] = { ...tampered[1]!, actor_id: 'someone-else' };
    const result = verifyChain(tampered);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.firstBrokenSeq).toBe(1);
  });

  it('detects an event removed from the middle of the chain (breaks the prev_hash link)', () => {
    const chain = buildValidChain(5);
    const withGap = [chain[0]!, chain[1]!, chain[3]!, chain[4]!]; // seq 2 removed
    const result = verifyChain(withGap);
    expect(result.valid).toBe(false);
  });

  it('detects the hash field itself being overwritten with a plausible-looking value', () => {
    const chain = buildValidChain(3);
    const tampered = [...chain];
    tampered[1] = { ...tampered[1]!, hash: 'f'.repeat(64) };
    const result = verifyChain(tampered);
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.firstBrokenSeq).toBe(1);
      // Changing event 1's hash breaks event 1's own recomputation first.
      expect(result.reason).toContain('recomputed hash');
    }
  });

  it('detects the prev_hash field being overwritten to hide a splice', () => {
    const chain = buildValidChain(3);
    const tampered = [...chain];
    tampered[2] = { ...tampered[2]!, prev_hash: 'a'.repeat(64) };
    const result = verifyChain(tampered);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.firstBrokenSeq).toBe(2);
  });

  it('rejects a chain whose first event does not link to the genesis hash', () => {
    const chain = buildValidChain(2);
    const tampered = [{ ...chain[0]!, prev_hash: 'b'.repeat(64) }, chain[1]!];
    const result = verifyChain(tampered);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.firstBrokenSeq).toBe(0);
  });
});
