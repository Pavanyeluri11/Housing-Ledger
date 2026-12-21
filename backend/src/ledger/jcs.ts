/**
 * RFC 8785 JSON Canonicalization Scheme (JCS) — implemented against the
 * RFC's own normative text, verified against its published test vector
 * (RFC 8785 §3.2.2) before this was trusted for production use. See
 * DECISIONS.md D6 for why a generic "stable-stringify" library was rejected:
 * the exact byte sequence must be reproducible forever, since changing it
 * would silently invalidate every previously-computed hash in the chain.
 *
 * Three rules, each implemented exactly as the RFC specifies:
 *   1. Object member ordering: UTF-16 code-unit lexicographic sort of key
 *      names (RFC 8785 §3.2.3), recursively.
 *   2. Number serialization: ECMA-262 Number::toString (the same algorithm
 *      JavaScript's own `String(number)` uses), which RFC 8785 §3.2.2.3
 *      mandates directly — so no custom number formatting is needed at all;
 *      native JS number-to-string IS the canonical form.
 *   3. String escaping: control chars U+0000-U+001F as \uhhhh EXCEPT the
 *      five JSON-predefined escapes (\b \t \n \f \r), plus \\ and \" for
 *      backslash and quote. Everything else passed through as-is (including
 *      multi-byte UTF-8 characters — NOT escaped as \uXXXX).
 */

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue | undefined };

const JSON_PREDEFINED_ESCAPES: ReadonlyMap<number, string> = new Map([
  [0x08, '\\b'],
  [0x09, '\\t'],
  [0x0a, '\\n'],
  [0x0c, '\\f'],
  [0x0d, '\\r'],
]);

function canonicalizeString(value: string): string {
  let out = '"';
  for (const char of value) {
    const code = char.codePointAt(0)!;
    if (char === '\\') {
      out += '\\\\';
    } else if (char === '"') {
      out += '\\"';
    } else if (code <= 0x1f) {
      out += JSON_PREDEFINED_ESCAPES.get(code) ?? `\\u${code.toString(16).padStart(4, '0')}`;
    } else {
      out += char;
    }
  }
  return out + '"';
}

function canonicalizeNumber(value: number): string {
  if (!Number.isFinite(value)) {
    throw new Error(`JCS cannot represent non-finite number: ${value}`);
  }
  // RFC 8785 §3.2.2.3 mandates ECMA-262 Number::toString, which is exactly
  // what JavaScript's own String(number) implements — including RFC 8785's
  // "Note 2" negative-zero rule: String(-0) === "0" in JS already.
  return Object.is(value, -0) ? '0' : String(value);
}

function sortKeysUtf16(keys: readonly string[]): string[] {
  // Array.prototype.sort's default comparator on strings already compares
  // by UTF-16 code unit values (ECMA-262 string comparison), which is
  // exactly RFC 8785 §3.2.3's required ordering — no custom comparator needed.
  return [...keys].sort();
}

function canonicalizeValue(value: JsonValue | undefined): string {
  if (value === undefined || value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return canonicalizeNumber(value);
  if (typeof value === 'string') return canonicalizeString(value);
  if (Array.isArray(value)) {
    // JSON.stringify's own behaviour for arrays: an undefined element is
    // ARRAY-POSITIONAL, so it becomes "null" rather than disappearing
    // (unlike an object key, where undefined means "key absent" — see
    // below). Matched here deliberately so the canonical form always
    // agrees with what JSON.stringify would have produced for the same
    // logical value, which is the contract this module exists to pin.
    return `[${value.map((v) => canonicalizeValue(v)).join(',')}]`;
  }
  // Object keys whose value is undefined are OMITTED, exactly matching
  // JSON.stringify's documented behaviour — this is the real-world bug
  // this fix addresses: backend/src/handlers/submit-report.ts builds an
  // event payload containing optional fields (room, area_size, duration,
  // ...) straight from the request body, and any field the caller didn't
  // supply is `undefined` at this point. Before this fix, canonicalize()
  // called Object.keys(undefined) while descending into such a field and
  // crashed with "Cannot convert undefined or null to object" — caught
  // only by testing a real POST /cases request against the live deployed
  // stack, because every unit-test fixture for the hash chain happened to
  // supply a complete, undefined-free payload.
  const entries = Object.entries(value).filter(([, v]) => v !== undefined) as Array<[string, JsonValue]>;
  const keys = sortKeysUtf16(entries.map(([key]) => key));
  const valueByKey = new Map(entries);
  const members = keys.map((key) => `${canonicalizeString(key)}:${canonicalizeValue(valueByKey.get(key)!)}`);
  return `{${members.join(',')}}`;
}

/** Produces the RFC 8785 canonical JSON string for `value`. */
export function canonicalize(value: JsonValue | undefined): string {
  return canonicalizeValue(value);
}

/** Produces the UTF-8 bytes of the canonical form — "intended to be usable as input to cryptographic methods" (RFC 8785). */
export function canonicalizeToBytes(value: JsonValue): Uint8Array {
  return new TextEncoder().encode(canonicalize(value));
}
