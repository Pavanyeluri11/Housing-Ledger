/**
 * POST /orgs/{orgId}/properties — Flow A step 2: single OR CSV bulk add.
 * If the body contains `rows`, treated as a bulk CSV import (FR-03's
 * "row-level validation errors"); otherwise a single-property add.
 */
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { requireAuthContext, requireMembership, UnauthenticatedError, ForbiddenError, ReadOnlyRoleError } from '../auth/context.js';
import { getMembership } from '../db/org-store.js';
import { addProperty, addPropertiesBulk, PropertyValidationError } from '../db/property-store.js';
import { badRequest, created, serverError, unauthenticated, readOnly } from '../http/responses.js';

interface SinglePropertyBody {
  readonly addressLines: readonly string[];
  readonly postcode: string;
  readonly unitRef?: string;
}
interface BulkPropertyBody {
  readonly rows: readonly SinglePropertyBody[];
}

export async function handler(event: APIGatewayProxyEventV2WithJWTAuthorizer): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const auth = requireAuthContext(event);
    const orgId = event.pathParameters?.['orgId'];
    if (!orgId) return badRequest('orgId path parameter is required');
    await requireMembership(getMembership, auth, orgId, ['admin']);

    const body = JSON.parse(event.body ?? '{}') as SinglePropertyBody & Partial<BulkPropertyBody>;

    if (Array.isArray(body.rows)) {
      const result = await addPropertiesBulk(orgId, body.rows);
      if (result.errors.length > 0) {
        return badRequest(`${result.errors.length} row(s) failed validation`, { errors: result.errors });
      }
      return created({ added: result.added.map((p) => ({ propertyId: p.property_id, postcode: p.postcode })) });
    }

    if (!body.addressLines || !body.postcode) return badRequest('addressLines and postcode are required');
    const property = await addProperty({
      orgId,
      addressLines: body.addressLines,
      postcode: body.postcode,
      ...(body.unitRef ? { unitRef: body.unitRef } : {}),
    });
    return created({ propertyId: property.property_id, postcode: property.postcode });
  } catch (err) {
    if (err instanceof UnauthenticatedError) return unauthenticated(err.message);
    if (err instanceof ReadOnlyRoleError) return readOnly();
    if (err instanceof ForbiddenError) return badRequest(err.message);
    if (err instanceof PropertyValidationError) return badRequest('validation failed', { errors: err.rowErrors });
    if (err instanceof SyntaxError) return badRequest('request body is not valid JSON');
    return serverError(err);
  }
}
