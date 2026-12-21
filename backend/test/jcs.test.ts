import { describe, it, expect } from 'vitest';
import { canonicalize } from '../src/ledger/jcs.js';

describe('JCS (RFC 8785) canonicalization', () => {
  it('matches the RFC 8785 §3.2.2 official test vector exactly', () => {
    // Verbatim from RFC 8785 Section 3.2.2 — this is the published example
    // input/output pair. If this test ever fails, the implementation has
    // diverged from the spec, not the test.
    const input = {
      numbers: [333333333.33333329, 1e30, 4.5, 2e-3, 0.000000000000000000000000001],
      string: '€$\u000f\nA\'B"\\"/',
      literals: [null, true, false],
    };
    const expected =
      '{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],"string":"€$\\u000f\\nA\'B\\"\\\\\\"/"}';
    expect(canonicalize(input)).toBe(expected);
  });

  it('sorts object keys lexicographically by UTF-16 code unit', () => {
    expect(canonicalize({ b: 1, a: 2, c: 3 })).toBe('{"a":2,"b":1,"c":3}');
  });

  it('sorts nested object keys recursively', () => {
    expect(canonicalize({ z: { b: 1, a: 2 }, a: 1 })).toBe('{"a":1,"z":{"a":2,"b":1}}');
  });

  it('preserves array element order (arrays are ordered data, not sorted)', () => {
    expect(canonicalize([3, 1, 2])).toBe('[3,1,2]');
  });

  it('serializes negative zero as "0"', () => {
    expect(canonicalize({ n: -0 })).toBe('{"n":0}');
  });

  it('serializes integers without a decimal point', () => {
    expect(canonicalize({ n: 42 })).toBe('{"n":42}');
  });

  it('escapes control characters as \\u00XX except the five JSON predefined escapes', () => {
    expect(canonicalize('\u0000')).toBe('"\\u0000"');
    expect(canonicalize('\u0001')).toBe('"\\u0001"');
    expect(canonicalize('\u0008')).toBe('"\\b"');
    expect(canonicalize('\u0009')).toBe('"\\t"');
    expect(canonicalize('\u000a')).toBe('"\\n"');
    expect(canonicalize('\u000c')).toBe('"\\f"');
    expect(canonicalize('\u000d')).toBe('"\\r"');
    expect(canonicalize('\u001f')).toBe('"\\u001f"');
  });

  it('escapes backslash and double-quote', () => {
    expect(canonicalize('a\\b"c')).toBe('"a\\\\b\\"c"');
  });

  it('does not escape non-ASCII characters', () => {
    expect(canonicalize('€')).toBe('"€"');
  });

  it('passes multi-byte UTF-8 characters through unescaped in an object value', () => {
    expect(canonicalize({ currency: '€' })).toBe('{"currency":"€"}');
  });

  it('rejects non-finite numbers (NaN, Infinity) rather than producing invalid JSON', () => {
    expect(() => canonicalize({ n: NaN })).toThrow();
    expect(() => canonicalize({ n: Infinity })).toThrow();
    expect(() => canonicalize({ n: -Infinity })).toThrow();
  });

  it('is deterministic: same logical input always produces the same output regardless of key insertion order', () => {
    const a = canonicalize({ x: 1, y: 2, z: 3 });
    const b = canonicalize({ z: 3, x: 1, y: 2 });
    expect(a).toBe(b);
  });

  it('handles an empty object and empty array', () => {
    expect(canonicalize({})).toBe('{}');
    expect(canonicalize([])).toBe('[]');
  });

  it('handles null and booleans at the top level', () => {
    expect(canonicalize(null)).toBe('null');
    expect(canonicalize(true)).toBe('true');
    expect(canonicalize(false)).toBe('false');
  });

  // Regression tests for a real bug found only by testing against a live
  // deployed stack: POST /cases (handlers/submit-report.ts) builds an
  // event payload with optional fields (room, area_size, duration, ...)
  // taken straight from the request body. Any field the caller omits is
  // `undefined`, and the ORIGINAL canonicalizeValue() called
  // Object.keys(undefined) while descending into it, crashing with
  // "Cannot convert undefined or null to object" on every real report
  // submission that didn't fill in every optional field — which every
  // one of the 14 tests above happened not to exercise, because every
  // fixture used a complete object.
  it('omits an object key whose value is undefined, matching JSON.stringify', () => {
    expect(canonicalize({ a: 1, b: undefined, c: 3 })).toBe('{"a":1,"c":3}');
  });

  it('omits every undefined key in a payload shaped like a real optional-field report body', () => {
    const payload = {
      hazard_type: 'damp_mould',
      room: 'Bedroom',
      area_size: undefined, // caller did not supply this
      duration: undefined, // nor this
      description: 'mould on the ceiling',
    };
    expect(canonicalize(payload)).toBe('{"description":"mould on the ceiling","hazard_type":"damp_mould","room":"Bedroom"}');
  });

  it('renders an object with every key undefined as an empty object, not a crash', () => {
    expect(canonicalize({ a: undefined, b: undefined })).toBe('{}');
  });

  it('renders undefined nested two levels deep as an omitted key, not a crash', () => {
    expect(canonicalize({ outer: { inner: undefined, kept: 1 } })).toBe('{"outer":{"kept":1}}');
  });

  it('renders an undefined array ELEMENT as "null" (JSON.stringify array semantics), never omitted', () => {
    // Unlike an object key, an array index cannot be "absent" without
    // shifting every later element — JSON.stringify always renders an
    // undefined array element as null, and this must match exactly.
    expect(canonicalize([1, undefined, 3])).toBe('[1,null,3]');
  });

  it('treats a bare top-level undefined the same as null', () => {
    expect(canonicalize(undefined)).toBe('null');
  });

  it('is deterministic for a payload with undefined fields regardless of key insertion order', () => {
    const a = canonicalize({ x: 1, y: undefined, z: 3 });
    const b = canonicalize({ z: 3, y: undefined, x: 1 });
    expect(a).toBe(b);
    expect(a).toBe('{"x":1,"z":3}');
  });
});
