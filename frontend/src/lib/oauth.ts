/**
 * "Continue with Google" (DECISIONS.md D22).
 *
 * Cognito is the OAuth server this app talks to. The browser runs the
 * Authorization Code flow with PKCE against the pool's Cognito domain, with
 * `identity_provider=Google` so Cognito goes straight to Google instead of
 * showing its own page. Cognito handles the Google leg (with the client
 * secret, server side) and hands us ordinary Cognito tokens, which are
 * stored exactly where amazon-cognito-identity-js keeps email + password
 * sessions. Everything after sign-in (refresh, getAccessToken, the API)
 * therefore works the same for both kinds of account.
 */
import { CognitoAccessToken, CognitoIdToken, CognitoRefreshToken, CognitoUser, CognitoUserPool, CognitoUserSession } from 'amazon-cognito-identity-js';
import type { Persona } from './auth';

const DOMAINS: Record<Persona, string | undefined> = {
  tenant: import.meta.env['VITE_TENANT_OAUTH_DOMAIN'] || undefined,
  landlord: import.meta.env['VITE_LANDLORD_OAUTH_DOMAIN'] || undefined,
};
const CLIENTS: Record<Persona, string> = {
  tenant: import.meta.env['VITE_TENANT_USER_POOL_CLIENT_ID'] as string,
  landlord: import.meta.env['VITE_LANDLORD_USER_POOL_CLIENT_ID'] as string,
};
const POOL_IDS: Record<Persona, string> = {
  tenant: import.meta.env['VITE_TENANT_USER_POOL_ID'] as string,
  landlord: import.meta.env['VITE_LANDLORD_USER_POOL_ID'] as string,
};

const PENDING_KEY = 'hl_oauth_pending';
const RETRIED_KEY = 'hl_oauth_retried';
/** Set while the current session came from Google, so sign-out also ends the Cognito domain session. */
export const OAUTH_SESSION_KEY = 'hl_oauth_persona';

/** What to do once the user is back from Google. Kept in sessionStorage across the redirect. */
export interface OAuthIntent {
  readonly persona: Persona;
  /** Tenant: an invite code entered before choosing Google, redeemed after sign-in. */
  readonly inviteCode?: string;
  /** Tenant, unlinked mode: the landlord's repairs email entered before choosing Google. */
  readonly unlinkedRepairsEmail?: string;
}

interface Pending extends OAuthIntent {
  readonly state: string;
  readonly verifier: string;
}

export function googleSignInAvailable(persona: Persona): boolean {
  return import.meta.env['VITE_GOOGLE_SIGNIN'] === 'enabled' && Boolean(DOMAINS[persona]) && import.meta.env['VITE_LOCAL_AUTH'] !== 'true';
}

function redirectUri(): string {
  return `${window.location.origin}/auth/callback`;
}

function randomString(bytes: number): string {
  const data = crypto.getRandomValues(new Uint8Array(bytes));
  return base64Url(data);
}

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  bytes.forEach((b) => (binary += String.fromCharCode(b)));
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function challengeFor(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

/** Sends the browser to Google via Cognito. Does not return. */
export async function startGoogleSignIn(intent: OAuthIntent): Promise<void> {
  const domain = DOMAINS[intent.persona];
  if (!domain) throw new Error('Google sign-in is not set up.');
  const pending: Pending = { ...intent, state: randomString(24), verifier: randomString(48) };
  sessionStorage.setItem(PENDING_KEY, JSON.stringify(pending));
  const params = new URLSearchParams({
    identity_provider: 'Google',
    response_type: 'code',
    client_id: CLIENTS[intent.persona],
    redirect_uri: redirectUri(),
    scope: 'openid email',
    state: pending.state,
    code_challenge: await challengeFor(pending.verifier),
    code_challenge_method: 'S256',
  });
  window.location.assign(`https://${domain}/oauth2/authorize?${params.toString()}`);
}

function readPending(): Pending | undefined {
  try {
    const raw = sessionStorage.getItem(PENDING_KEY);
    return raw ? (JSON.parse(raw) as Pending) : undefined;
  } catch {
    return undefined;
  }
}

function friendlyError(description: string): string {
  const cleaned = description.replace(/^PreSignUp failed with error\s*/i, '').replace(/\.+\s*$/, '.');
  if (/access_denied|cancel/i.test(cleaned)) return 'Google sign-in was cancelled.';
  return cleaned || 'Google sign-in did not work. Please try again.';
}

export type CallbackResult = { ok: true; intent: OAuthIntent } | { ok: false; message: string; persona?: Persona } | { retrying: true };

/**
 * Finishes sign-in on /auth/callback: checks `state`, swaps the code for
 * tokens (PKCE), and stores the session where the rest of the app looks.
 */
export async function completeGoogleSignIn(search: string): Promise<CallbackResult> {
  const params = new URLSearchParams(search);
  const pending = readPending();
  const error = params.get('error_description') ?? params.get('error');

  if (error) {
    // Cognito quirk: the first Google sign-in that links to an existing
    // account (handlers/pre-signup-link.ts) returns "Already found an entry
    // for username". The link is in place by then, so one silent retry
    // signs straight in.
    if (pending && /already found an entry for username/i.test(error) && !sessionStorage.getItem(RETRIED_KEY)) {
      sessionStorage.setItem(RETRIED_KEY, '1');
      await startGoogleSignIn(pending);
      return { retrying: true };
    }
    sessionStorage.removeItem(PENDING_KEY);
    sessionStorage.removeItem(RETRIED_KEY);
    return { ok: false, message: friendlyError(error), ...(pending ? { persona: pending.persona } : {}) };
  }

  const code = params.get('code');
  if (!pending || !code || params.get('state') !== pending.state) {
    sessionStorage.removeItem(PENDING_KEY);
    return { ok: false, message: 'This sign-in link has expired. Please start again.' };
  }
  sessionStorage.removeItem(PENDING_KEY);
  sessionStorage.removeItem(RETRIED_KEY);

  const persona = pending.persona;
  const response = await fetch(`https://${DOMAINS[persona]}/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: CLIENTS[persona],
      code,
      redirect_uri: redirectUri(),
      code_verifier: pending.verifier,
    }).toString(),
  });
  if (!response.ok) return { ok: false, message: 'Google sign-in did not finish. Please try again.', persona };
  const tokens = (await response.json()) as { id_token: string; access_token: string; refresh_token?: string };

  const idToken = new CognitoIdToken({ IdToken: tokens.id_token });
  const username = idToken.payload['cognito:username'] as string | undefined;
  if (!username) return { ok: false, message: 'Google sign-in did not finish. Please try again.', persona };

  // Same storage the email + password sign-in uses, so refresh and
  // getAccessToken() work unchanged.
  const pool = new CognitoUserPool({ UserPoolId: POOL_IDS[persona], ClientId: CLIENTS[persona] });
  const user = new CognitoUser({ Username: username, Pool: pool });
  user.setSignInUserSession(
    new CognitoUserSession({
      IdToken: idToken,
      AccessToken: new CognitoAccessToken({ AccessToken: tokens.access_token }),
      RefreshToken: new CognitoRefreshToken({ RefreshToken: tokens.refresh_token ?? '' }),
    }),
  );
  sessionStorage.setItem('hl_persona', persona);
  localStorage.setItem(OAUTH_SESSION_KEY, persona);
  const { inviteCode, unlinkedRepairsEmail } = pending;
  return { ok: true, intent: { persona, ...(inviteCode ? { inviteCode } : {}), ...(unlinkedRepairsEmail ? { unlinkedRepairsEmail } : {}) } };
}

/**
 * Where to send the browser after a Google session's local sign-out, so the
 * Cognito domain forgets it too (otherwise the next "Continue with Google" on
 * a shared computer would sign straight back in). Undefined for password
 * sessions.
 */
export function oauthLogoutUrl(): string | undefined {
  const persona = localStorage.getItem(OAUTH_SESSION_KEY) as Persona | null;
  localStorage.removeItem(OAUTH_SESSION_KEY);
  const domain = persona ? DOMAINS[persona] : undefined;
  if (!persona || !domain) return undefined;
  const params = new URLSearchParams({ client_id: CLIENTS[persona], logout_uri: `${window.location.origin}/` });
  return `https://${domain}/logout?${params.toString()}`;
}
