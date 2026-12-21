/**
 * LOCAL-ONLY auth implementation, used in place of real Cognito when
 * VITE_LOCAL_AUTH=true (set by local/run.sh's frontend .env). Talks to the
 * local server's /local-auth/login stub (local/auth-stub.ts) instead of a
 * real user pool. Never built into a real deployment — lib/auth.ts only
 * imports this module when the flag is set, and the flag has no value in
 * any real .env used for an actual deploy.
 *
 * This means sign-up, email confirmation, and the MFA challenge (FR-01)
 * are NOT exercised in local mode — a known, deliberate gap, not an
 * accidental one. Everything past "here is a signed-in user" uses the
 * real application code.
 */
import type { Persona } from './auth';

const LOCAL_API_BASE_URL = (import.meta.env['VITE_API_BASE_URL'] as string) ?? 'http://localhost:4000';
const TOKEN_KEY = 'hl_local_token';
const PERSONA_KEY = 'hl_persona';

export async function localSignIn(persona: Persona, email: string, groups: string[] = []): Promise<void> {
  const response = await fetch(`${LOCAL_API_BASE_URL}/local-auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ persona, email, groups }),
  });
  const { token } = (await response.json()) as { token: string };
  sessionStorage.setItem(TOKEN_KEY, token);
  sessionStorage.setItem(PERSONA_KEY, persona);
}

export function localGetAccessToken(): string | undefined {
  return sessionStorage.getItem(TOKEN_KEY) ?? undefined;
}

export function localSignOut(): void {
  sessionStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(PERSONA_KEY);
}

export function localIsSignedIn(): boolean {
  return sessionStorage.getItem(TOKEN_KEY) !== null;
}
