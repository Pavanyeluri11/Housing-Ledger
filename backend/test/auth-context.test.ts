import { describe, it, expect } from 'vitest';
import { requireAuthContext, UnauthenticatedError } from '../src/auth/context.js';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';

function eventWithClaims(claims: Record<string, unknown> | undefined): APIGatewayProxyEventV2WithJWTAuthorizer {
  return {
    requestContext: claims ? { authorizer: { jwt: { claims, scopes: [] } } } : {},
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
}

describe('requireAuthContext', () => {
  // Regression test for a real bug found only by testing against a live
  // deployed Cognito pool: a standard ACCESS token (what the frontend's
  // getAccessToken() actually sends — lib/auth.ts) never carries an
  // `email` claim, only `sub`, `scope`, `token_use`, etc. Requiring
  // email unconditionally made every authenticated request fail with
  // "missing email claim" in a real deployment, even though all 137
  // mocked unit tests passed, because every test fixture happened to
  // include a fabricated email claim that no real access token has.
  it('succeeds with ONLY a sub claim — the real shape of a Cognito access token', () => {
    const event = eventWithClaims({
      sub: '99be5478-4041-7070-c1aa-7be0d53d79c6',
      token_use: 'access',
      scope: 'aws.cognito.signin.user.admin',
      // deliberately NO email claim, matching a real access token exactly
    });
    const auth = requireAuthContext(event);
    expect(auth.userId).toBe('99be5478-4041-7070-c1aa-7be0d53d79c6');
    expect(auth.email).toBeUndefined();
    expect(auth.groups).toEqual([]);
  });

  it('still captures email when an ID token (or a claim set that includes it) is presented', () => {
    const event = eventWithClaims({ sub: 'user-1', email: 'user1@example.com' });
    const auth = requireAuthContext(event);
    expect(auth.email).toBe('user1@example.com');
  });

  it('parses cognito:groups as a comma-separated string into an array', () => {
    const event = eventWithClaims({ sub: 'user-1', 'cognito:groups': 'admin,staff' });
    const auth = requireAuthContext(event);
    expect(auth.groups).toEqual(['admin', 'staff']);
  });

  it('defaults groups to an empty array when the claim is absent', () => {
    const event = eventWithClaims({ sub: 'user-1' });
    expect(requireAuthContext(event).groups).toEqual([]);
  });

  it('throws UnauthenticatedError when there is no authorizer context at all', () => {
    expect(() => requireAuthContext(eventWithClaims(undefined))).toThrow(UnauthenticatedError);
  });

  it('throws UnauthenticatedError when sub is missing', () => {
    expect(() => requireAuthContext(eventWithClaims({ email: 'x@example.com' }))).toThrow(UnauthenticatedError);
  });

  it('reads claims forwarded via the dual-pool Lambda authorizer shape (requestContext.authorizer.lambda)', () => {
    const event = {
      requestContext: { authorizer: { lambda: { sub: 'user-2', 'cognito:groups': 'tenant' } } },
    } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
    const auth = requireAuthContext(event);
    expect(auth.userId).toBe('user-2');
    expect(auth.groups).toEqual(['tenant']);
  });
});
