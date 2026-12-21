/**
 * Minimal, LOCAL-ONLY fake-JWT for UAT. This is deliberately NOT a real
 * JWT implementation — no signature, no real crypto. It exists purely so
 * backend/src/auth/context.ts's requireAuthContext() has something to
 * read that matches the exact claims shape it expects
 * ({sub, email, "cognito:groups"}). Never used, never reachable, outside
 * this local harness — there is no code path in infra/ or backend/ that
 * trusts a token shaped like this.
 */
import { createHmac } from 'node:crypto';

const LOCAL_SECRET = 'local-uat-only-not-a-real-secret';

export interface LocalClaims {
  readonly sub: string;
  readonly email: string;
  readonly groups: readonly string[];
}

export function mintLocalToken(claims: LocalClaims): string {
  const payload = {
    sub: claims.sub,
    email: claims.email,
    'cognito:groups': claims.groups.join(','),
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', LOCAL_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${signature}`;
}

export function verifyLocalToken(token: string): Record<string, unknown> | undefined {
  const [encoded, signature] = token.split('.');
  if (!encoded || !signature) return undefined;
  const expected = createHmac('sha256', LOCAL_SECRET).update(encoded).digest('base64url');
  if (signature !== expected) return undefined;
  try {
    return JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}
