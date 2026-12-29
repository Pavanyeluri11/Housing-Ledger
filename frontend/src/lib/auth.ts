/**
 * Cognito auth, dual-pool (DECISIONS.md D3). Which pool a session uses is
 * decided once, at sign-up/sign-in time, by the persona the user picked
 * (PRD section 2: "At sign-up the user chooses a persona: I'm a tenant or
 * I'm a landlord / housing provider") — stored in sessionStorage as
 * `hl_persona` so a page refresh knows which pool's session to resume.
 *
 * LOCAL_AUTH_MODE (VITE_LOCAL_AUTH=true, set only by local/run.sh's
 * frontend env): every function below short-circuits to local-auth.ts's
 * stub instead of touching a real Cognito pool. Every page component
 * calls the SAME functions in the SAME order in both modes
 * (signUp -> confirmSignUp -> signIn[-> submitMfaCode]) — only what
 * happens inside each function differs, so no page needs to know which
 * mode it's running in. This flag has no value in any real deployment
 * .env, so the local branch is unreachable in production.
 */
import { CognitoUserPool, CognitoUser, AuthenticationDetails, CognitoUserAttribute } from 'amazon-cognito-identity-js';
import { localSignIn, localGetAccessToken, localIsSignedIn, localSignOut } from './local-auth';
import { oauthLogoutUrl } from './oauth';

export type Persona = 'tenant' | 'landlord';

const LOCAL_AUTH_MODE = import.meta.env['VITE_LOCAL_AUTH'] === 'true';

const POOLS: Record<Persona, { userPoolId: string; clientId: string }> = {
  tenant: {
    userPoolId: import.meta.env['VITE_TENANT_USER_POOL_ID'] as string,
    clientId: import.meta.env['VITE_TENANT_USER_POOL_CLIENT_ID'] as string,
  },
  landlord: {
    userPoolId: import.meta.env['VITE_LANDLORD_USER_POOL_ID'] as string,
    clientId: import.meta.env['VITE_LANDLORD_USER_POOL_CLIENT_ID'] as string,
  },
};

const PERSONA_KEY = 'hl_persona';

function poolFor(persona: Persona): CognitoUserPool {
  const config = POOLS[persona];
  return new CognitoUserPool({ UserPoolId: config.userPoolId, ClientId: config.clientId });
}

export function getActivePersona(): Persona | undefined {
  const value = sessionStorage.getItem(PERSONA_KEY);
  return value === 'tenant' || value === 'landlord' ? value : undefined;
}

export function signUp(persona: Persona, email: string, password: string): Promise<void> {
  if (LOCAL_AUTH_MODE) {
    void persona;
    void email;
    void password;
    return Promise.resolve(); // local mode has no separate sign-up step
  }
  return new Promise((resolve, reject) => {
    const attributes = [new CognitoUserAttribute({ Name: 'email', Value: email })];
    poolFor(persona).signUp(email, password, attributes, [], (err) => {
      if (err) reject(err);
      else {
        sessionStorage.setItem(PERSONA_KEY, persona);
        resolve();
      }
    });
  });
}

export function confirmSignUp(persona: Persona, email: string, code: string): Promise<void> {
  if (LOCAL_AUTH_MODE) {
    void persona;
    void email;
    void code;
    return Promise.resolve(); // local mode has no email verification step
  }
  return new Promise((resolve, reject) => {
    const user = new CognitoUser({ Username: email, Pool: poolFor(persona) });
    user.confirmRegistration(code, true, (err) => (err ? reject(err) : resolve()));
  });
}

export interface SignInResult {
  readonly mfaRequired: boolean;
  /**
   * 'setup' = first sign-in, the user has no authenticator registered yet
   * and must be shown a secret to add one (Cognito MFA_SETUP challenge).
   * 'code' = an authenticator is already registered; just ask for the code.
   */
  readonly mfaMode?: 'setup' | 'code';
  /** HL-007: an invited staff member signing in with Cognito's temporary password must choose a new one first. */
  readonly newPasswordRequired?: boolean;
  /** Real Cognito mode only — undefined in local mode, since there is no CognitoUser instance to carry an MFA challenge on. */
  readonly cognitoUser?: CognitoUser;
}

export function signIn(persona: Persona, email: string, password: string): Promise<SignInResult> {
  if (LOCAL_AUTH_MODE) {
    void password;
    // Local groups: landlord sessions get both admin and staff so every
    // staff-gated action in the UI is exercisable from one UAT login,
    // since local mode has no real org-membership-driven role switching
    // beyond what backend/src/db/org-store.ts's membership records
    // already enforce server-side regardless of this claim.
    const groups = persona === 'landlord' ? ['admin', 'staff'] : [];
    return localSignIn(persona, email, groups).then(() => ({ mfaRequired: false }));
  }
  return new Promise((resolve, reject) => {
    const user = new CognitoUser({ Username: email, Pool: poolFor(persona) });
    const authDetails = new AuthenticationDetails({ Username: email, Password: password });
    user.authenticateUser(authDetails, {
      onSuccess: () => {
        sessionStorage.setItem(PERSONA_KEY, persona);
        resolve({ mfaRequired: false, cognitoUser: user });
      },
      onFailure: reject,
      // HL-007: staff invited by an admin (Cognito AdminCreateUser) sign in
      // with a temporary password; Cognito then asks for a new one.
      newPasswordRequired: () => resolve({ mfaRequired: false, newPasswordRequired: true, cognitoUser: user }),
      // FR-01: MFA required for landlord roles. The landlord pool's
      // MfaConfiguration is REQUIRED (infra/lib/auth-construct.ts), so
      // Cognito itself challenges here — this callback firing at all IS
      // the enforcement; there is no client-side bypass. NOT exercised in
      // local mode (see module header) — a real UAT sign-off on FR-01
      // itself needs a real deployed landlord pool, not this harness.
      totpRequired: () => resolve({ mfaRequired: true, mfaMode: 'code', cognitoUser: user }),
      // First sign-in: no authenticator registered yet. Confirmed against
      // the live landlord pool, which returns MFA_SETUP here. The caller
      // must run startTotpSetup() to get a secret to show the user.
      mfaSetup: () => resolve({ mfaRequired: true, mfaMode: 'setup', cognitoUser: user }),
    });
  });
}

/**
 * HL-007: answers Cognito's NEW_PASSWORD_REQUIRED challenge for an invited
 * staff member. The landlord pool requires MFA, so this normally resolves
 * with the authenticator setup (or code) step next.
 */
export function completeNewPassword(user: CognitoUser, newPassword: string): Promise<SignInResult> {
  return new Promise((resolve, reject) => {
    // No attributes are sent: email is already set (and verified) by the admin's invite.
    user.completeNewPasswordChallenge(newPassword, {}, {
      onSuccess: () => {
        sessionStorage.setItem(PERSONA_KEY, 'landlord');
        resolve({ mfaRequired: false, cognitoUser: user });
      },
      onFailure: reject,
      totpRequired: () => resolve({ mfaRequired: true, mfaMode: 'code', cognitoUser: user }),
      mfaSetup: () => resolve({ mfaRequired: true, mfaMode: 'setup', cognitoUser: user }),
    });
  });
}

/**
 * Starts first-time authenticator enrolment and returns the base32 secret
 * plus an otpauth:// URI (for a QR code or a tap-to-add link on mobile).
 */
export function startTotpSetup(user: CognitoUser, email: string): Promise<{ secret: string; otpauthUri: string }> {
  return new Promise((resolve, reject) => {
    user.associateSoftwareToken({
      associateSecretCode: (secret) => {
        const label = encodeURIComponent(`HousingLedger:${email}`);
        resolve({ secret, otpauthUri: `otpauth://totp/${label}?secret=${secret}&issuer=HousingLedger` });
      },
      onFailure: reject,
    });
  });
}

/** Finishes enrolment by verifying the first code from the newly added authenticator. */
export function completeTotpSetup(user: CognitoUser, code: string): Promise<void> {
  return new Promise((resolve, reject) => {
    user.verifySoftwareToken(code, 'HousingLedger', {
      onSuccess: () => {
        sessionStorage.setItem(PERSONA_KEY, 'landlord');
        resolve();
      },
      onFailure: reject,
    });
  });
}

export function submitMfaCode(user: CognitoUser, code: string): Promise<void> {
  return new Promise((resolve, reject) => {
    user.sendMFACode(
      code,
      {
        onSuccess: () => {
          sessionStorage.setItem(PERSONA_KEY, 'landlord');
          resolve();
        },
        onFailure: reject,
      },
      'SOFTWARE_TOKEN_MFA',
    );
  });
}

export async function getAccessToken(): Promise<string | undefined> {
  if (LOCAL_AUTH_MODE) return localGetAccessToken();
  const persona = getActivePersona();
  if (!persona) return undefined;
  const user = poolFor(persona).getCurrentUser();
  if (!user) return undefined;
  return new Promise((resolve) => {
    user.getSession((err: Error | null, session: { getAccessToken: () => { getJwtToken: () => string } } | null) => {
      if (err || !session) resolve(undefined);
      else resolve(session.getAccessToken().getJwtToken());
    });
  });
}

export function signOut(): void {
  if (LOCAL_AUTH_MODE) {
    localSignOut();
    return;
  }
  const persona = getActivePersona();
  if (persona) poolFor(persona).getCurrentUser()?.signOut();
  sessionStorage.removeItem(PERSONA_KEY);
  // D22: a Google session also lives on the Cognito domain; end it there too,
  // so a shared computer doesn't sign the next person straight back in.
  const logoutUrl = oauthLogoutUrl();
  if (logoutUrl) window.location.assign(logoutUrl);
}

export function isSignedIn(): boolean {
  if (LOCAL_AUTH_MODE) return localIsSignedIn();
  const persona = getActivePersona();
  if (!persona) return false;
  return poolFor(persona).getCurrentUser() !== null;
}
