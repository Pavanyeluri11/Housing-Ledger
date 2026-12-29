/**
 * POST /orgs/{orgId}/staff-invites { email, role } — HL-007 (FR-02).
 *
 * Admin only. Creates the person in the LANDLORD Cognito pool with
 * AdminCreateUser, so Cognito sends its own invite email with a temporary
 * password (no SES, no new cost), then adds an active membership of this
 * org with the chosen role. If they already have a landlord account (e.g.
 * staff at another org), the membership is added and no email is sent.
 *
 * The email address is used only for the Cognito call. It is NOT written to
 * the table or the ledger (DECISIONS.md D12); the membership holds the
 * Cognito sub, the role and the inviting admin's user id.
 */
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import {
  AdminCreateUserCommand,
  AdminGetUserCommand,
  CognitoIdentityProviderClient,
  UsernameExistsException,
  type AttributeType,
} from '@aws-sdk/client-cognito-identity-provider';
import { requireAuthContext, requireMembership, UnauthenticatedError, ForbiddenError, ReadOnlyRoleError } from '../auth/context.js';
import { ADMIN_ROLES, isStaffRole, STAFF_ROLES } from '../auth/roles.js';
import { addMembership, getMembership } from '../db/org-store.js';
import { badRequest, conflict, created, forbidden, readOnly, serverError, unauthenticated } from '../http/responses.js';

export const cognito = new CognitoIdentityProviderClient({ maxAttempts: 2 });

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const subOf = (attrs: readonly AttributeType[] | undefined) => attrs?.find((a) => a.Name === 'sub')?.Value;

export async function handler(event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const auth = requireAuthContext(event);
    const orgId = event.pathParameters?.['orgId'];
    if (!orgId) return badRequest('orgId path parameter is required');
    await requireMembership(getMembership, auth, orgId, ADMIN_ROLES);

    const body = JSON.parse(event.body ?? '{}') as { email?: unknown; role?: unknown };
    if (typeof body !== 'object' || body === null) return badRequest('request body must be a JSON object');
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!email || email.length > 254 || !EMAIL.test(email)) return badRequest('email must be a valid email address');
    if (!isStaffRole(body.role)) return badRequest(`role must be one of ${STAFF_ROLES.join(', ')}`);
    const role = body.role;

    const poolId = process.env['LANDLORD_POOL_ID'];
    if (!poolId) throw new Error('LANDLORD_POOL_ID is not set');

    let userId: string | undefined;
    let emailSent = false;
    try {
      const createdUser = await cognito.send(
        new AdminCreateUserCommand({
          UserPoolId: poolId,
          Username: email,
          UserAttributes: [
            { Name: 'email', Value: email },
            { Name: 'email_verified', Value: 'true' },
          ],
          DesiredDeliveryMediums: ['EMAIL'],
        }),
      );
      userId = subOf(createdUser.User?.Attributes);
      emailSent = true;
    } catch (err) {
      if (!(err instanceof UsernameExistsException)) throw err;
      const existing = await cognito.send(new AdminGetUserCommand({ UserPoolId: poolId, Username: email }));
      userId = subOf(existing.UserAttributes);
    }
    if (!userId) throw new Error('Cognito returned no sub for the invited user');
    if (userId === auth.userId) return badRequest('you cannot invite yourself');

    const current = await getMembership(userId, orgId);
    if (current?.status === 'active') return conflict('this person is already a member of the organisation; change their role instead');

    await addMembership({ userId, orgId, role, invitedBy: auth.userId });
    // Structured audit line: ids and role only, never the address.
    console.log(JSON.stringify({ event: 'staff_invited', org_id: orgId, user_id: userId, role, invited_by: auth.userId, email_sent: emailSent }));

    return created({ userId, role, emailSent });
  } catch (err) {
    if (err instanceof UnauthenticatedError) return unauthenticated(err.message);
    if (err instanceof ReadOnlyRoleError) return readOnly();
    if (err instanceof ForbiddenError) return forbidden('only an admin of this organisation can invite staff');
    if (err instanceof SyntaxError) return badRequest('request body is not valid JSON');
    return serverError(err);
  }
}
