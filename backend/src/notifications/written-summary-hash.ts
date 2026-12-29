/** HL-005: SHA-256 (hex) of the exact UTF-8 text given to the tenant. `/verify` re-hashes and compares. */
import { createHash } from 'node:crypto';

export function contentHashOf(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}
