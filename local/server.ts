/**
 * Local UAT server.
 *
 * Runs the REAL, unmodified Lambda handler modules from backend/src/handlers
 * behind a plain HTTP server, routing requests the same way
 * infra/lib/api-construct.ts wires them to API Gateway. This is NOT a
 * reimplementation of the API — every handler function is imported and
 * invoked exactly as Lambda would invoke it, with an
 * APIGatewayProxyEventV2-shaped object built from the incoming HTTP
 * request.
 *
 * Auth is the one deliberate shortcut: instead of a real Cognito user
 * pool, POST /local-auth/login (local/auth-stub.ts) mints a JWT-shaped
 * but UNSIGNED token carrying {sub, email, "cognito:groups"} — exactly the
 * claims shape requireAuthContext() (backend/src/auth/context.ts) reads.
 * The REAL requireAuthContext code runs unmodified against it. What is
 * NOT exercised by this harness: real Cognito sign-up, email verification,
 * and the MFA challenge flow (FR-01) — those need a real user pool.
 * Everything downstream of "here is a verified identity" is the genuine
 * application code path.
 */
import { createServer } from 'node:http';
import { URL } from 'node:url';
import { randomUUID } from 'node:crypto';
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { mintLocalToken, verifyLocalToken } from './auth-stub.js';

type LambdaHandler = (event: APIGatewayProxyEventV2WithJWTAuthorizer) => Promise<APIGatewayProxyStructuredResultV2>;

const PORT = Number(process.env['LOCAL_API_PORT'] ?? 4000);

// Handler modules — imported once at startup, exactly as a Lambda
// container would import them once per cold start.
const handlers = {
  createOrg: await import('../backend/src/handlers/create-org.js'),
  addProperty: await import('../backend/src/handlers/add-property.js'),
  createInvite: await import('../backend/src/handlers/create-invite.js'),
  listProperties: await import('../backend/src/handlers/list-properties.js'),
  revokeInvite: await import('../backend/src/handlers/revoke-invite.js'),
  redeemInvite: await import('../backend/src/handlers/redeem-invite.js'),
  staffOpenCase: await import('../backend/src/handlers/staff-open-case.js'),
  submitReport: await import('../backend/src/handlers/submit-report.js'),
  listCases: await import('../backend/src/handlers/list-cases.js'),
  getCase: await import('../backend/src/handlers/get-case.js'),
  getCaseEvents: await import('../backend/src/handlers/get-case-events.js'),
  addCaseEvent: await import('../backend/src/handlers/add-case-event.js'),
  verifyCase: await import('../backend/src/handlers/verify-case.js'),
  exportEvidencePack: await import('../backend/src/handlers/export-evidence-pack.js'),
  presignAttachment: await import('../backend/src/handlers/presign-attachment.js'),
  confirmAttachment: await import('../backend/src/handlers/confirm-attachment.js'),
  aiPhotoCheck: await import('../backend/src/handlers/ai-photo-check.js'),
  aiReportSummary: await import('../backend/src/handlers/ai-report-summary.js'),
  draftWrittenSummary: await import('../backend/src/handlers/draft-written-summary.js'),
  createStaffInvite: await import('../backend/src/handlers/create-staff-invite.js'),
  listStaff: await import('../backend/src/handlers/list-staff.js'),
  setStaffRole: await import('../backend/src/handlers/set-staff-role.js'),
  listMyOrgs: await import('../backend/src/handlers/list-my-orgs.js'),
  assignCaseOwner: await import('../backend/src/handlers/assign-case-owner.js'),
};

interface Route {
  readonly method: string;
  readonly pattern: RegExp; // capture groups = path param VALUES, in order
  readonly paramNames: readonly string[];
  readonly handler: LambdaHandler;
}

function route(method: string, path: string, handler: LambdaHandler): Route {
  const paramNames: string[] = [];
  const pattern = new RegExp(
    '^' +
      path.replace(/\{([^}]+)\}/g, (_m, name: string) => {
        paramNames.push(name);
        return '([^/]+)';
      }) +
      '$',
  );
  return { method, pattern, paramNames, handler };
}

const routes: Route[] = [
  route('POST', '/orgs', handlers.createOrg.handler),
  route('POST', '/orgs/{orgId}/properties', handlers.addProperty.handler),
  route('POST', '/orgs/{orgId}/properties/{propertyId}/invites', handlers.createInvite.handler),
  route('GET', '/orgs/{orgId}/properties', handlers.listProperties.handler),
  route('POST', '/orgs/{orgId}/properties/{propertyId}/invites/{inviteId}/revoke', handlers.revokeInvite.handler),
  route('POST', '/orgs/{orgId}/cases', handlers.staffOpenCase.handler),
  // HL-007. Staff invites need a real Cognito pool, so locally they fail with 500 (no LANDLORD_POOL_ID).
  route('POST', '/orgs/{orgId}/staff-invites', handlers.createStaffInvite.handler),
  route('GET', '/orgs/{orgId}/staff', handlers.listStaff.handler),
  route('POST', '/orgs/{orgId}/staff/{userId}/role', handlers.setStaffRole.handler),
  route('GET', '/me/orgs', handlers.listMyOrgs.handler),
  route('POST', '/cases/{caseId}/owner', handlers.assignCaseOwner.handler),
  route('POST', '/invites/redeem', handlers.redeemInvite.handler),
  route('POST', '/cases', handlers.submitReport.handler),
  route('GET', '/cases', handlers.listCases.handler),
  route('GET', '/cases/{caseId}', handlers.getCase.handler),
  route('GET', '/cases/{caseId}/events', handlers.getCaseEvents.handler),
  route('POST', '/cases/{caseId}/events', handlers.addCaseEvent.handler),
  route('GET', '/cases/{caseId}/verify', handlers.verifyCase.handler),
  route('GET', '/cases/{caseId}/evidence-pack', handlers.exportEvidencePack.handler),
  route('POST', '/cases/{caseId}/attachments/presign', handlers.presignAttachment.handler),
  route('POST', '/cases/{caseId}/attachments/confirm', handlers.confirmAttachment.handler),
  route('POST', '/cases/{caseId}/attachments/{attachmentId}/ai-check', handlers.aiPhotoCheck.handler),
  route('POST', '/cases/{caseId}/ai-summary', handlers.aiReportSummary.handler),
  route('POST', '/cases/{caseId}/written-summary/draft', handlers.draftWrittenSummary.handler),
];

function corsHeaders(): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  };
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);

  if (req.method === 'OPTIONS') {
    res.writeHead(204, corsHeaders());
    res.end();
    return;
  }

  // Local-only auth stub endpoint — not a real route, not part of the
  // deployed API surface at all.
  if (url.pathname === '/local-auth/login' && req.method === 'POST') {
    const body = await readBody(req);
    const { persona, email, groups } = JSON.parse(body || '{}') as { persona: string; email: string; groups?: string[] };
    const token = mintLocalToken({ sub: `local-${persona}-${email.replace(/[^a-z0-9]/gi, '')}`, email, groups: groups ?? [] });
    res.writeHead(200, { ...corsHeaders(), 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ token }));
    return;
  }

  const matched = routes.find((r) => r.method === req.method && r.pattern.test(url.pathname));
  if (!matched) {
    res.writeHead(404, corsHeaders());
    res.end(JSON.stringify({ error: 'not_found', message: `no local route for ${req.method} ${url.pathname}` }));
    return;
  }

  const match = matched.pattern.exec(url.pathname)!;
  const pathParameters: Record<string, string> = {};
  matched.paramNames.forEach((name, i) => (pathParameters[name] = decodeURIComponent(match[i + 1]!)));

  const queryStringParameters: Record<string, string> = {};
  url.searchParams.forEach((value, key) => (queryStringParameters[key] = value));

  const body = await readBody(req);
  const authHeader = req.headers['authorization'];
  const claims = authHeader ? verifyLocalToken(authHeader.replace(/^Bearer /, '')) : undefined;

  // Shape matches exactly what backend/src/auth/context.ts's
  // requireAuthContext() reads — the real function, unmodified, consumes
  // this event.
  const event = {
    version: '2.0',
    routeKey: `${matched.method} ${url.pathname}`,
    rawPath: url.pathname,
    rawQueryString: url.search.replace(/^\?/, ''),
    headers: req.headers,
    pathParameters,
    queryStringParameters,
    body: body || undefined,
    isBase64Encoded: false,
    requestContext: {
      accountId: 'local',
      apiId: 'local',
      domainName: 'localhost',
      domainPrefix: 'local',
      http: { method: req.method, path: url.pathname, protocol: 'HTTP/1.1', sourceIp: '127.0.0.1', userAgent: 'local-uat' },
      requestId: randomUUID(),
      routeKey: `${matched.method} ${url.pathname}`,
      stage: 'local',
      time: new Date().toISOString(),
      timeEpoch: Date.now(),
      ...(claims ? { authorizer: { jwt: { claims, scopes: [] } } } : {}),
    },
  };

  try {
    // Cast rather than fight the type system here: this object is a
    // deliberately loose local stand-in for a real API Gateway event
    // (see module header) and is not claimed to be a byte-for-byte match
    // of AWS's actual runtime payload — only close enough that every
    // field backend/src/auth/context.ts and the handlers actually read
    // is present and correctly shaped.
    const result = await matched.handler(event as unknown as APIGatewayProxyEventV2WithJWTAuthorizer);
    const headers = { ...corsHeaders(), ...(result.headers ?? {}) } as Record<string, string>;
    res.writeHead(result.statusCode ?? 200, headers);
    res.end(typeof result.body === 'string' ? result.body : '');
  } catch (err) {
    console.error('[local-server] unhandled error', err);
    res.writeHead(500, { ...corsHeaders(), 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'internal_error', message: err instanceof Error ? err.message : String(err) }));
  }
});

function readBody(req: import('node:http').IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => (data += chunk));
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

server.listen(PORT, () => {
  console.log(`[local-server] listening on http://localhost:${PORT}`);
  console.log(`[local-server] routes:`);
  for (const r of routes) console.log(`  ${r.method.padEnd(5)} ${r.pattern}`);
});
