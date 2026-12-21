/**
 * POST /orgs — Flow A step 1: "Admin signs up, creates the organisation."
 */
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { requireAuthContext, UnauthenticatedError } from '../auth/context.js';
import { createOrganisation } from '../db/org-store.js';
import { badRequest, created, serverError, unauthenticated } from '../http/responses.js';

interface CreateOrgBody {
  readonly name: string;
  readonly repairsEmail: string;
  readonly emergencyPhone: string;
  readonly rshRegNo?: string;
}

export async function handler(event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const auth = requireAuthContext(event);
    const body = JSON.parse(event.body ?? '{}') as CreateOrgBody;

    if (!body.name?.trim()) return badRequest('name is required');
    if (!body.repairsEmail?.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.repairsEmail)) {
      return badRequest('repairsEmail is required and must be a valid email address');
    }
    if (!body.emergencyPhone?.trim()) return badRequest('emergencyPhone is required');

    const org = await createOrganisation({
      name: body.name.trim(),
      repairsEmail: body.repairsEmail.trim(),
      emergencyPhone: body.emergencyPhone.trim(),
      ...(body.rshRegNo?.trim() ? { rshRegNo: body.rshRegNo.trim() } : {}),
      adminUserId: auth.userId,
    });

    return created({ orgId: org.org_id, name: org.name });
  } catch (err) {
    if (err instanceof UnauthenticatedError) return unauthenticated(err.message);
    if (err instanceof SyntaxError) return badRequest('request body is not valid JSON');
    return serverError(err);
  }
}
