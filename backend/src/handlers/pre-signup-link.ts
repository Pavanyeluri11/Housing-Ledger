/**
 * Cognito pre sign-up trigger, on both pools (DECISIONS.md D22).
 *
 * Keeps one account per person when Google sign-in is added next to email
 * and password. Every membership, case and invite is keyed on the Cognito
 * `sub`, so a second account for the same person would see none of their
 * data.
 *
 * - First Google sign-in, and an email + password account with the same
 *   verified address already exists: link Google to that account
 *   (AdminLinkProviderForUser). From then on Google signs in as the existing
 *   user, with the existing `sub`.
 * - Email + password sign-up for an address that already signs in with
 *   Google: refused with a plain message, instead of creating a second
 *   account.
 * - Anything else (AdminCreateUser for staff invites, a brand-new person):
 *   passed through unchanged.
 *
 * Linking only happens when BOTH sides have a verified email: Google says
 * the address is verified, and the existing account confirmed it (or an
 * admin's staff invite set it). An unconfirmed account is never linked, so
 * nobody can pre-register someone else's address and later inherit their
 * Google sign-in.
 *
 * Logs ids and the trigger outcome only, never the email address (D12).
 */
import type { PreSignUpTriggerEvent } from 'aws-lambda';
import {
  AdminLinkProviderForUserCommand,
  CognitoIdentityProviderClient,
  ListUsersCommand,
  type UserType,
} from '@aws-sdk/client-cognito-identity-provider';

export const cognito = new CognitoIdentityProviderClient({ maxAttempts: 2 });

/** Shown to someone signing up with a password for an address that uses Google. */
export const USE_GOOGLE_MESSAGE = 'This email address already signs in with Google. Use "Continue with Google" instead.';

/** Provider names as configured in Cognito, keyed by the lower-case prefix Cognito puts on federated usernames. */
const PROVIDERS: Record<string, string> = { google: 'Google' };

// Quotes and backslashes would break out of the ListUsers filter string.
const SAFE_EMAIL = /^[^\s@"\\]+@[^\s@"\\]+\.[^\s@"\\]+$/;

const attr = (user: UserType, name: string) => user.Attributes?.find((a) => a.Name === name)?.Value;

async function usersWithEmail(userPoolId: string, email: string): Promise<UserType[]> {
  const result = await cognito.send(new ListUsersCommand({ UserPoolId: userPoolId, Filter: `email = "${email}"`, Limit: 10 }));
  return result.Users ?? [];
}

function log(outcome: string, event: PreSignUpTriggerEvent, extra: Record<string, string> = {}): void {
  console.log(JSON.stringify({ event: 'pre_signup', trigger: event.triggerSource, outcome, user_pool: event.userPoolId, ...extra }));
}

export async function handler(event: PreSignUpTriggerEvent): Promise<PreSignUpTriggerEvent> {
  const email = (event.request.userAttributes['email'] ?? '').trim().toLowerCase();

  if (event.triggerSource === 'PreSignUp_SignUp') {
    if (!SAFE_EMAIL.test(email)) return event; // Cognito's own validation rejects it
    const existing = await usersWithEmail(event.userPoolId, email);
    if (existing.some((u) => u.UserStatus === 'EXTERNAL_PROVIDER')) {
      log('refused_uses_google', event);
      throw new Error(USE_GOOGLE_MESSAGE);
    }
    return event;
  }

  if (event.triggerSource !== 'PreSignUp_ExternalProvider') return event;

  // Federated usernames look like "google_1234567890" (provider, then the provider's own user id).
  const sep = event.userName.indexOf('_');
  const providerName = sep > 0 ? PROVIDERS[event.userName.slice(0, sep).toLowerCase()] : undefined;
  const providerUserId = sep > 0 ? event.userName.slice(sep + 1) : '';
  if (!providerName || !providerUserId) {
    log('passthrough_unknown_provider', event);
    return event;
  }

  const verified = event.request.userAttributes['email_verified'] === 'true';
  if (!verified || !SAFE_EMAIL.test(email)) {
    log('not_linked_unverified_email', event, { provider: providerName });
    return event;
  }

  const target = (await usersWithEmail(event.userPoolId, email)).find(
    (u) =>
      u.UserStatus !== 'EXTERNAL_PROVIDER' &&
      u.UserStatus !== 'UNCONFIRMED' &&
      attr(u, 'email_verified') === 'true' &&
      u.Enabled !== false,
  );
  if (!target?.Username) {
    log('new_account', event, { provider: providerName });
    return event;
  }

  await cognito.send(
    new AdminLinkProviderForUserCommand({
      UserPoolId: event.userPoolId,
      DestinationUser: { ProviderName: 'Cognito', ProviderAttributeValue: target.Username },
      SourceUser: { ProviderName: providerName, ProviderAttributeName: 'Cognito_Subject', ProviderAttributeValue: providerUserId },
    }),
  );
  log('linked', event, { provider: providerName, linked_sub: attr(target, 'sub') ?? '' });
  return event;
}
