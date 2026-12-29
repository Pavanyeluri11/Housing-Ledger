import { describe, it, expect, beforeEach } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { AdminLinkProviderForUserCommand, ListUsersCommand } from '@aws-sdk/client-cognito-identity-provider';
import type { PreSignUpTriggerEvent } from 'aws-lambda';
import { handler, cognito, USE_GOOGLE_MESSAGE } from '../src/handlers/pre-signup-link.js';

const cognitoMock = mockClient(cognito);
const POOL = 'ap-southeast-2_TEST';

function event(
  triggerSource: PreSignUpTriggerEvent['triggerSource'],
  userName: string,
  attrs: Record<string, string>,
): PreSignUpTriggerEvent {
  return {
    version: '1',
    region: 'ap-southeast-2',
    userPoolId: POOL,
    userName,
    triggerSource,
    callerContext: { awsSdkVersion: '1', clientId: 'client' },
    request: { userAttributes: attrs },
    response: { autoConfirmUser: false, autoVerifyEmail: false, autoVerifyPhone: false },
  } as PreSignUpTriggerEvent;
}

const native = (status: string, verified = 'true') => ({
  Username: 'native-username',
  UserStatus: status,
  Enabled: true,
  Attributes: [
    { Name: 'sub', Value: '11111111-2222-3333-4444-555555555555' },
    { Name: 'email', Value: 'person@example.com' },
    { Name: 'email_verified', Value: verified },
  ],
});

beforeEach(() => cognitoMock.reset());

describe('pre sign-up: linking Google to an existing account (D22)', () => {
  it('links a first Google sign-in to a confirmed email + password account with the same address', async () => {
    cognitoMock.on(ListUsersCommand).resolves({ Users: [native('CONFIRMED')] });
    cognitoMock.on(AdminLinkProviderForUserCommand).resolves({});
    const e = event('PreSignUp_ExternalProvider', 'google_10987654321', { email: 'Person@Example.com', email_verified: 'true' });
    await expect(handler(e)).resolves.toBe(e);
    expect(cognitoMock.commandCalls(ListUsersCommand)[0]!.args[0].input.Filter).toBe('email = "person@example.com"');
    expect(cognitoMock.commandCalls(AdminLinkProviderForUserCommand)[0]!.args[0].input).toEqual({
      UserPoolId: POOL,
      DestinationUser: { ProviderName: 'Cognito', ProviderAttributeValue: 'native-username' },
      SourceUser: { ProviderName: 'Google', ProviderAttributeName: 'Cognito_Subject', ProviderAttributeValue: '10987654321' },
    });
  });

  it('links to an invited staff member who has not chosen a password yet (the admin set the email)', async () => {
    cognitoMock.on(ListUsersCommand).resolves({ Users: [native('FORCE_CHANGE_PASSWORD')] });
    cognitoMock.on(AdminLinkProviderForUserCommand).resolves({});
    await handler(event('PreSignUp_ExternalProvider', 'Google_42', { email: 'person@example.com', email_verified: 'true' }));
    expect(cognitoMock.commandCalls(AdminLinkProviderForUserCommand)).toHaveLength(1);
  });

  it('never links to an unconfirmed account, so nobody can pre-register someone else\'s address', async () => {
    cognitoMock.on(ListUsersCommand).resolves({ Users: [native('UNCONFIRMED', 'false')] });
    await handler(event('PreSignUp_ExternalProvider', 'google_42', { email: 'person@example.com', email_verified: 'true' }));
    expect(cognitoMock.commandCalls(AdminLinkProviderForUserCommand)).toHaveLength(0);
  });

  it('does not link when Google has not verified the address', async () => {
    await handler(event('PreSignUp_ExternalProvider', 'google_42', { email: 'person@example.com', email_verified: 'false' }));
    expect(cognitoMock.commandCalls(ListUsersCommand)).toHaveLength(0);
    expect(cognitoMock.commandCalls(AdminLinkProviderForUserCommand)).toHaveLength(0);
  });

  it('a brand-new person gets a new account, with no link', async () => {
    cognitoMock.on(ListUsersCommand).resolves({ Users: [] });
    await handler(event('PreSignUp_ExternalProvider', 'google_42', { email: 'new@example.com', email_verified: 'true' }));
    expect(cognitoMock.commandCalls(AdminLinkProviderForUserCommand)).toHaveLength(0);
  });

  it('refuses a filter-breaking address without querying Cognito', async () => {
    await handler(event('PreSignUp_ExternalProvider', 'google_42', { email: 'a"b@example.com', email_verified: 'true' }));
    expect(cognitoMock.commandCalls(ListUsersCommand)).toHaveLength(0);
  });
});

describe('pre sign-up: password sign-up and staff invites', () => {
  it('refuses a password sign-up for an address that already signs in with Google', async () => {
    cognitoMock.on(ListUsersCommand).resolves({ Users: [{ Username: 'google_42', UserStatus: 'EXTERNAL_PROVIDER' }] });
    await expect(handler(event('PreSignUp_SignUp', 'x', { email: 'person@example.com' }))).rejects.toThrow(USE_GOOGLE_MESSAGE);
  });

  it('allows a normal password sign-up', async () => {
    cognitoMock.on(ListUsersCommand).resolves({ Users: [] });
    const e = event('PreSignUp_SignUp', 'x', { email: 'person@example.com' });
    await expect(handler(e)).resolves.toBe(e);
  });

  it('passes staff invites (AdminCreateUser) straight through', async () => {
    const e = event('PreSignUp_AdminCreateUser', 'person@example.com', { email: 'person@example.com' });
    await expect(handler(e)).resolves.toBe(e);
    expect(cognitoMock.commandCalls(ListUsersCommand)).toHaveLength(0);
  });
});
