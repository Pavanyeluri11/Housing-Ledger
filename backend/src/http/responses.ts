/**
 * Shared HTTP response helpers for API Gateway HTTP API (payload format
 * 2.0) Lambda proxy integrations.
 */
import type { APIGatewayProxyStructuredResultV2 } from 'aws-lambda';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*', // tightened to the deployed frontend origin at the API Gateway / CloudFront layer in prod
  'Content-Type': 'application/json',
};

export function json(statusCode: number, body: unknown): APIGatewayProxyStructuredResultV2 {
  return { statusCode, headers: CORS_HEADERS, body: JSON.stringify(body) };
}

export function ok(body: unknown): APIGatewayProxyStructuredResultV2 {
  return json(200, body);
}

export function created(body: unknown): APIGatewayProxyStructuredResultV2 {
  return json(201, body);
}

export function badRequest(message: string, details?: unknown): APIGatewayProxyStructuredResultV2 {
  return json(400, { error: 'bad_request', message, details });
}

export function unauthenticated(message = 'Authentication required'): APIGatewayProxyStructuredResultV2 {
  return json(401, { error: 'unauthenticated', message });
}

/**
 * Deliberately named `notFound`, not `forbidden` — AC-08 requires a 404,
 * not a 403, for cross-org access attempts, so the response itself never
 * confirms a resource exists in a different organisation. Handlers that
 * catch a ForbiddenError from auth/context.ts for a resource lookup (as
 * opposed to an action like "create a property", which legitimately is a
 * 403) should route it through this function.
 */
export function notFound(message = 'Not found'): APIGatewayProxyStructuredResultV2 {
  return json(404, { error: 'not_found', message });
}

export function forbidden(message: string): APIGatewayProxyStructuredResultV2 {
  return json(403, { error: 'forbidden', message });
}

/** HL-007: a `viewer` (read-only) tried to change something. */
export function readOnly(): APIGatewayProxyStructuredResultV2 {
  return forbidden('Your role is read-only (viewer): you can read cases and evidence packs, but not change them.');
}

export function conflict(message: string): APIGatewayProxyStructuredResultV2 {
  return json(409, { error: 'conflict', message });
}

export function serverError(err: unknown): APIGatewayProxyStructuredResultV2 {
  // Deliberately does not leak err.message/stack to the client — only to
  // CloudWatch Logs via console.error, which the structured-logging NFR
  // (PRD section 11) expects to carry case_id/org_id context, added by each
  // handler's own catch block before this is called.
  console.error('unhandled error', err);
  return json(500, { error: 'internal_error', message: 'An unexpected error occurred' });
}
