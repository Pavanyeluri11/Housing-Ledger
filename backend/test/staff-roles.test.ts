/**
 * HL-007: staff accounts, roles and case ownership. Covers the roadmap
 * "Done when" list: admin invites and sets roles, a viewer gets 403 on every
 * write route (one test per route), every open case shows its owner,
 * unassigned cases older than 1 working day are flagged, and staff-invite
 * org isolation.
 */
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import {
  AdminCreateUserCommand,
  AdminGetUserCommand,
  ListUsersCommand,
  UsernameExistsException,
} from '@aws-sdk/client-cognito-identity-provider';
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { FakeTable } from './fake-table.js';

const { ddb } = await import('../src/db/client.js');
const ddbMock = mockClient(ddb as unknown as DynamoDBDocumentClient);
// HL-008: the evidence pack is written to S3 and its anchors listed from S3.
const { s3Client } = await import('../src/db/s3-client.js');
const { S3Client, PutObjectCommand, ListObjectsV2Command } = await import('@aws-sdk/client-s3');
const s3Mock = mockClient(s3Client as unknown as InstanceType<typeof S3Client>);
const { UpdateCommand, DeleteCommand } = await import('@aws-sdk/lib-dynamodb');
const staffInvite = await import('../src/handlers/create-staff-invite.js');
const cognitoMock = mockClient(staffInvite.cognito);
const listStaff = await import('../src/handlers/list-staff.js');
const setStaffRole = await import('../src/handlers/set-staff-role.js');
const listMyOrgs = await import('../src/handlers/list-my-orgs.js');
const assignOwner = await import('../src/handlers/assign-case-owner.js');
const staffOpenCase = await import('../src/handlers/staff-open-case.js');
const listCases = await import('../src/handlers/list-cases.js');
const getCase = await import('../src/handlers/get-case.js');
const getCaseEvents = await import('../src/handlers/get-case-events.js');
const exportPack = await import('../src/handlers/export-evidence-pack.js');
const addCaseEvent = await import('../src/handlers/add-case-event.js');
const addProperty = await import('../src/handlers/add-property.js');
const createInvite = await import('../src/handlers/create-invite.js');
const revokeInvite = await import('../src/handlers/revoke-invite.js');
const presign = await import('../src/handlers/presign-attachment.js');
const confirm = await import('../src/handlers/confirm-attachment.js');
const aiPhoto = await import('../src/handlers/ai-photo-check.js');
const aiSummary = await import('../src/handlers/ai-report-summary.js');
const draftSummary = await import('../src/handlers/draft-written-summary.js');
const { loadAllEvents } = await import('../src/db/case-store.js');
const { verifyChain } = await import('../src/ledger/hash-chain.js');
const { normaliseRole, actorRoleFor, canWrite, READ_ROLES, WRITE_ROLES } = await import('../src/auth/roles.js');
const { currentOwnerOf, isUnassignedOverdue, buildAssignmentPayload } = await import('../src/domain/case-ownership.js');
const { loadFallbackHolidaySet } = await import('../src/clock/bank-holidays.js');

const holidays = loadFallbackHolidaySet();
let table: FakeTable;
// Wed 2026-12-16 15:00 London.
const NOW = new Date('2026-12-16T15:00:00.000Z');
const NEW_SUB = '11111111-2222-3333-4444-555555555555';

beforeEach(() => {
  ddbMock.reset();
  cognitoMock.reset();
  s3Mock.reset();
  s3Mock.on(PutObjectCommand).resolves({});
  s3Mock.on(ListObjectsV2Command).resolves({ Contents: [] });
  table = new FakeTable();
  table.attach(ddbMock as never);
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  process.env['LANDLORD_POOL_ID'] = 'pool-test';
  seedOrg('org-a', 'prop-a');
  seedOrg('org-b', 'prop-b');
  member('admin-a', 'org-a', 'admin');
  member('staff-a', 'org-a', 'staff');
  member('viewer-a', 'org-a', 'viewer');
  member('admin-b', 'org-b', 'admin');
});

afterEach(() => {
  vi.useRealTimers();
});

function member(userId: string, orgId: string, role: string | undefined, status = 'active') {
  const m = { entity_type: 'MEMBERSHIP', user_id: userId, org_id: orgId, ...(role ? { role } : {}), status, created_at: '2026-01-01T00:00:00.000Z' };
  table.put({ PK: `USER#${userId}`, SK: `MEMBERSHIP#${orgId}`, ...m });
  table.put({ PK: `ORG#${orgId}`, SK: `MEMBERSHIP#${userId}`, ...m });
}

function seedOrg(orgId: string, propertyId: string) {
  table.put({ PK: `ORG#${orgId}`, SK: 'ORG#META', entity_type: 'ORG', org_id: orgId, name: `Org ${orgId}`, repairs_email: 'r@example.com', emergency_phone: '1', created_at: 'x' });
  table.put({ PK: `ORG#${orgId}`, SK: `PROPERTY#${propertyId}`, entity_type: 'PROPERTY', property_id: propertyId, org_id: orgId, address_lines: ['1 High St'], postcode: 'SW1A 1AA', created_at: '2026-01-01T00:00:00.000Z' });
}

function apiEvent(userId: string, opts: { path?: Record<string, string>; body?: unknown; query?: Record<string, string> } = {}) {
  return {
    pathParameters: opts.path ?? {},
    queryStringParameters: opts.query,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    requestContext: { authorizer: { jwt: { claims: { sub: userId }, scopes: [] } } },
  } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
}

const parse = (r: APIGatewayProxyStructuredResultV2) => JSON.parse(r.body ?? '{}');

async function openCase(awarenessAt = '2026-12-16T09:30:00.000Z', extra: Record<string, unknown> = {}): Promise<string> {
  const res = await staffOpenCase.handler(
    apiEvent('admin-a', {
      path: { orgId: 'org-a' },
      body: { propertyId: 'prop-a', channel: 'phone', awarenessAt, reportedBy: { role: 'tenant' }, hazardCategory: 'excess_cold', reportedAsEmergency: false, description: 'Boiler not keeping the flat warm.', ...extra },
    }),
  );
  expect(res.statusCode).toBe(201);
  return parse(res).caseId;
}


describe('roles helper', () => {
  it('pre-HL-007 memberships keep working: no role reads as staff; admin stays admin', () => {
    expect(normaliseRole(undefined)).toBe('staff');
    expect(normaliseRole('something_old')).toBe('staff');
    expect(normaliseRole('admin')).toBe('admin');
    expect(normaliseRole('viewer')).toBe('viewer');
    expect(normaliseRole('tenant')).toBe('tenant');
  });

  it('viewer reads but never writes; actor roles are recorded', () => {
    expect(READ_ROLES).toContain('viewer');
    expect(WRITE_ROLES).not.toContain('viewer');
    expect(canWrite('viewer')).toBe(false);
    expect(actorRoleFor('viewer')).toBe('landlord_viewer');
    expect(actorRoleFor('admin')).toBe('landlord_admin');
  });

  it('a legacy membership with no role can still work cases (treated as staff)', async () => {
    member('legacy-a', 'org-a', undefined);
    const caseId = await openCase();
    const res = await addCaseEvent.handler(apiEvent('legacy-a', { path: { caseId }, body: { eventType: 'comment_added', payload: { text: 'hi' } } }));
    expect(res.statusCode).toBe(201);
    const events = await loadAllEvents(caseId);
    expect(events.at(-1)?.actor_role).toBe('landlord_staff');
  });
});

describe('a viewer gets 403 on every write route, and nothing is written', () => {
  let caseId: string;
  beforeEach(async () => {
    caseId = await openCase();
  });

  const v = (path: Record<string, string>, body?: unknown, query?: Record<string, string>) => apiEvent('viewer-a', { path, body, ...(query ? { query } : {}) });
  const writeRoutes: Array<[string, (caseId: string) => Promise<APIGatewayProxyStructuredResultV2>]> = [
    ['/orgs/{orgId}/cases', () => staffOpenCase.handler(v({ orgId: 'org-a' }, { propertyId: 'prop-a' }))],
    ['/orgs/{orgId}/properties', () => addProperty.handler(v({ orgId: 'org-a' }, { addressLines: ['2 High St'], postcode: 'SW1A 1AA' }))],
    ['/orgs/{orgId}/properties/{propertyId}/invites', () => createInvite.handler(v({ orgId: 'org-a', propertyId: 'prop-a' }, {}))],
    ['/orgs/{orgId}/properties/{propertyId}/invites/{inviteId}/revoke', () => revokeInvite.handler(v({ orgId: 'org-a', propertyId: 'prop-a', inviteId: 'i1' }))],
    ['/orgs/{orgId}/staff-invites', () => staffInvite.handler(v({ orgId: 'org-a' }, { email: 'x@example.com', role: 'staff' }))],
    ['/orgs/{orgId}/staff/{userId}/role', () => setStaffRole.handler(v({ orgId: 'org-a', userId: 'staff-a' }, { role: 'viewer' }))],
    ['/cases/{caseId}/events', (caseId) => addCaseEvent.handler(v({ caseId }, { eventType: 'comment_added', payload: { text: 'x' } }))],
    ['/cases/{caseId}/owner', (caseId) => assignOwner.handler(v({ caseId }, { assigneeUserId: 'staff-a' }))],
    ['/cases/{caseId}/attachments/presign', (caseId) => presign.handler(v({ caseId }, { mimeType: 'image/jpeg', checksumSha256: 'A'.repeat(43) + '=' }))],
    ['/cases/{caseId}/attachments/confirm', (caseId) => confirm.handler(v({ caseId }, { attachmentId: 'a', s3Key: 'k', mimeType: 'image/jpeg' }))],
    ['/cases/{caseId}/attachments/{attachmentId}/ai-check', (caseId) => aiPhoto.handler(v({ caseId, attachmentId: 'a' }, undefined, { s3Key: 'k', mimeType: 'image/jpeg' }))],
    ['/cases/{caseId}/ai-summary', (caseId) => aiSummary.handler(v({ caseId }))],
    ['/cases/{caseId}/written-summary/draft', (caseId) => draftSummary.handler(v({ caseId }, {}))],
  ];

  for (const [path, call] of writeRoutes) {
    it(`POST ${path}`, async () => {
      const before = table.all().length;
      const res = await call(caseId);
      expect(res.statusCode).toBe(403);
      expect(parse(res).error).toBe('forbidden');
      expect(table.all().length).toBe(before);
    });
  }

  it('the 403 list covers every write route registered in infra', async () => {
    const fs = await import('node:fs');
    const infra = fs.readFileSync(new URL('../../infra/lib/api-construct.ts', import.meta.url), 'utf8');
    const posts = [...infra.matchAll(/this\.route\('POST', '([^']+)'/g)].map((m) => m[1]);
    // Not landlord write routes: org creation (any signed-in landlord) and the two tenant-pool routes.
    const exempt = new Set(['/orgs', '/invites/redeem', '/cases']);
    const covered = new Set(writeRoutes.map(([p]) => p));
    for (const p of posts) if (!exempt.has(p!)) expect(covered, `no viewer 403 test for POST ${p}`).toContain(p);
  });

  it('a viewer CAN read: queue, case, timeline and evidence pack', async () => {
    expect((await listCases.handler(apiEvent('viewer-a', { query: { orgId: 'org-a' } }))).statusCode).toBe(200);
    const c = await getCase.handler(apiEvent('viewer-a', { path: { caseId } }));
    expect(c.statusCode).toBe(200);
    expect(parse(c).case.viewerRole).toBe('viewer');
    expect((await getCaseEvents.handler(apiEvent('viewer-a', { path: { caseId } }))).statusCode).toBe(200);
    expect((await exportPack.handler(apiEvent('viewer-a', { path: { caseId } }))).statusCode).toBe(200);
    // The export audit event records the viewer as the actor.
    expect((await loadAllEvents(caseId)).at(-1)).toMatchObject({ event_type: 'evidence_pack_exported', actor_role: 'landlord_viewer', actor_id: 'viewer-a' });
  });
});

describe('case ownership', () => {
  it('staff assign themselves; the event is chained, the case and queue show the owner, "My cases" finds it', async () => {
    const caseId = await openCase();
    const res = await assignOwner.handler(apiEvent('staff-a', { path: { caseId }, body: { assigneeUserId: 'staff-a' } }));
    expect(res.statusCode).toBe(201);
    expect(parse(res).afterMissedDeadline).toBe(false);

    const events = await loadAllEvents(caseId);
    const ev = events.at(-1)!;
    expect(ev).toMatchObject({ event_type: 'case_owner_assigned', actor_id: 'staff-a', actor_role: 'landlord_staff' });
    expect(ev.payload).toEqual({ assignee_user_id: 'staff-a', missed_duties: [], after_missed_deadline: false });
    expect(JSON.stringify(ev.payload)).not.toContain('@'); // no email in the ledger (D12)
    expect(verifyChain(events as never).valid).toBe(true);

    const c = parse(await getCase.handler(apiEvent('admin-a', { path: { caseId } }))).case;
    expect(c).toMatchObject({ assigneeUserId: 'staff-a', unassignedOverdue: false });

    const mine = parse(await listCases.handler(apiEvent('staff-a', { query: { orgId: 'org-a', owner: 'me' } }))).cases;
    expect(mine.map((x: { caseId: string }) => x.caseId)).toEqual([caseId]);
    const unassigned = parse(await listCases.handler(apiEvent('staff-a', { query: { orgId: 'org-a', owner: 'unassigned' } }))).cases;
    expect(unassigned).toHaveLength(0);
    expect((await listCases.handler(apiEvent('staff-a', { query: { orgId: 'org-a', owner: 'bob' } }))).statusCode).toBe(400);

    expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(0);
    expect(ddbMock.commandCalls(DeleteCommand)).toHaveLength(0);
  });

  it('an owner change records the previous owner; re-assigning the same person is 409', async () => {
    const caseId = await openCase();
    await assignOwner.handler(apiEvent('staff-a', { path: { caseId }, body: { assigneeUserId: 'staff-a' } }));
    const again = await assignOwner.handler(apiEvent('staff-a', { path: { caseId }, body: { assigneeUserId: 'staff-a' } }));
    expect(again.statusCode).toBe(409);
    const change = await assignOwner.handler(apiEvent('admin-a', { path: { caseId }, body: { assigneeUserId: 'admin-a' } }));
    expect(change.statusCode).toBe(201);
    const events = await loadAllEvents(caseId);
    expect(events.at(-1)!.payload).toMatchObject({ assignee_user_id: 'admin-a', previous_assignee_user_id: 'staff-a' });
    expect(currentOwnerOf(events)).toBe('admin-a');
  });

  it('an owner change after a missed deadline is flagged in the event', async () => {
    // Emergency reported 3 days ago, never made safe: the 24-hour duty is missed.
    const caseId = await openCase('2026-12-13T09:00:00.000Z', { awarenessReason: 'Found in the post room on Wednesday', reportedAsEmergency: true });
    await addCaseEvent.handler(apiEvent('staff-a', { path: { caseId }, body: { eventType: 'classified', payload: { classification: 'emergency' } } }));
    const res = await assignOwner.handler(apiEvent('admin-a', { path: { caseId }, body: { assigneeUserId: 'staff-a' } }));
    expect(res.statusCode).toBe(201);
    expect(parse(res).afterMissedDeadline).toBe(true);
    const ev = (await loadAllEvents(caseId)).at(-1)!;
    expect(ev.payload['after_missed_deadline']).toBe(true);
    expect((ev.payload['missed_duties'] as string[]).length).toBeGreaterThan(0);
  });

  it('the owner must be active admin/staff of the same org: not a viewer, a tenant, or another org', async () => {
    const caseId = await openCase();
    member('tenant-a', 'org-a', 'tenant');
    for (const who of ['viewer-a', 'tenant-a', 'admin-b', 'nobody']) {
      const res = await assignOwner.handler(apiEvent('admin-a', { path: { caseId }, body: { assigneeUserId: who } }));
      expect(res.statusCode, who).toBe(400);
    }
    // Another org's admin cannot even see the case.
    expect((await assignOwner.handler(apiEvent('admin-b', { path: { caseId }, body: { assigneeUserId: 'admin-b' } }))).statusCode).toBe(404);
  });

  it('unassigned cases older than 1 working day are flagged; owned or recent ones are not', async () => {
    const old = await openCase('2026-12-14T09:00:00.000Z', { awarenessReason: 'Voicemail only heard on Wednesday' }); // Mon: grace ended Tue 23:59
    const fresh = await openCase('2026-12-16T09:00:00.000Z');
    const cases = parse(await listCases.handler(apiEvent('admin-a', { query: { orgId: 'org-a', owner: 'unassigned' } }))).cases;
    const byId = Object.fromEntries(cases.map((c: { caseId: string; unassignedOverdue: boolean }) => [c.caseId, c.unassignedOverdue]));
    expect(byId[old]).toBe(true);
    expect(byId[fresh]).toBe(false);

    await assignOwner.handler(apiEvent('admin-a', { path: { caseId: old }, body: { assigneeUserId: 'staff-a' } }));
    expect(parse(await getCase.handler(apiEvent('admin-a', { path: { caseId: old } }))).case.unassignedOverdue).toBe(false);
  });

  it('isUnassignedOverdue counts working days (skips weekends) and ignores closed cases', () => {
    const fri = '2026-12-11T10:00:00.000Z';
    // Fri awareness: grace ends Mon 14 Dec 23:59.
    expect(isUnassignedOverdue({ awareness_at: fri, isOpen: true }, new Date('2026-12-14T22:00:00.000Z'), holidays)).toBe(false);
    expect(isUnassignedOverdue({ awareness_at: fri, isOpen: true }, new Date('2026-12-15T09:00:00.000Z'), holidays)).toBe(true);
    expect(isUnassignedOverdue({ awareness_at: fri, isOpen: false }, new Date('2026-12-15T09:00:00.000Z'), holidays)).toBe(false);
    expect(isUnassignedOverdue({ awareness_at: fri, isOpen: true, assignee_user_id: 'u' }, new Date('2026-12-15T09:00:00.000Z'), holidays)).toBe(false);
  });

  it('buildAssignmentPayload: first owner has no previous owner; the same owner again is refused', async () => {
    const caseId = await openCase();
    const first = buildAssignmentPayload(await loadAllEvents(caseId), 'staff-a', NOW, holidays);
    expect(first).toEqual({ ok: true, payload: { assignee_user_id: 'staff-a', missed_duties: [], after_missed_deadline: false } });
    await assignOwner.handler(apiEvent('staff-a', { path: { caseId }, body: { assigneeUserId: 'staff-a' } }));
    expect(buildAssignmentPayload(await loadAllEvents(caseId), 'staff-a', NOW, holidays).ok).toBe(false);
  });

  it('tenants do not see owner details on the case', async () => {
    const caseId = await openCase();
    await assignOwner.handler(apiEvent('admin-a', { path: { caseId }, body: { assigneeUserId: 'staff-a' } }));
    // Give a tenant access via a pointer item, as redeem-invite does.
    member('tenant-a', 'org-a', 'tenant');
    table.put({ PK: 'USER#tenant-a', SK: `CASEPTR#${caseId}`, entity_type: 'CASE_POINTER', case_id: caseId, case_pk: 'ORG#org-a', case_sk: `CASE#${caseId}` });
    const c = parse(await getCase.handler(apiEvent('tenant-a', { path: { caseId } }))).case;
    expect(c.caseId).toBe(caseId);
    expect(c.assigneeUserId).toBeUndefined();
    expect(c.viewerRole).toBeUndefined();
  });
});

describe('POST /orgs/{orgId}/staff-invites', () => {
  it('an admin invites a viewer: Cognito sends the invite; the membership has the role and no email', async () => {
    cognitoMock.on(AdminCreateUserCommand).resolves({ User: { Attributes: [{ Name: 'sub', Value: NEW_SUB }] } });
    const res = await staffInvite.handler(apiEvent('admin-a', { path: { orgId: 'org-a' }, body: { email: 'Auditor@Example.com', role: 'viewer' } }));
    expect(res.statusCode).toBe(201);
    expect(parse(res)).toEqual({ userId: NEW_SUB, role: 'viewer', emailSent: true });

    const call = cognitoMock.commandCalls(AdminCreateUserCommand)[0]!.args[0].input;
    expect(call).toMatchObject({ UserPoolId: 'pool-test', Username: 'auditor@example.com', DesiredDeliveryMediums: ['EMAIL'] });

    const rows = table.all().filter((i) => i['entity_type'] === 'MEMBERSHIP' && i['user_id'] === NEW_SUB);
    expect(rows).toHaveLength(2);
    for (const r of rows) expect(r).toMatchObject({ org_id: 'org-a', role: 'viewer', status: 'active', invited_by: 'admin-a' });
    expect(JSON.stringify(table.all())).not.toContain('auditor@example.com'); // D12

    // The new viewer lands on the org and can read but not write.
    expect(parse(await listMyOrgs.handler(apiEvent(NEW_SUB))).orgs).toEqual([{ orgId: 'org-a', role: 'viewer', name: 'Org org-a' }]);
    expect((await listCases.handler(apiEvent(NEW_SUB, { query: { orgId: 'org-a' } }))).statusCode).toBe(200);
  });

  it('an existing landlord account is added without a second email', async () => {
    cognitoMock.on(AdminCreateUserCommand).rejects(new UsernameExistsException({ message: 'exists', $metadata: {} }));
    cognitoMock.on(AdminGetUserCommand).resolves({ UserAttributes: [{ Name: 'sub', Value: NEW_SUB }] });
    const res = await staffInvite.handler(apiEvent('admin-a', { path: { orgId: 'org-a' }, body: { email: 'x@example.com', role: 'staff' } }));
    expect(res.statusCode).toBe(201);
    expect(parse(res).emailSent).toBe(false);
    const dup = await staffInvite.handler(apiEvent('admin-a', { path: { orgId: 'org-a' }, body: { email: 'x@example.com', role: 'staff' } }));
    expect(dup.statusCode).toBe(409);
  });

  it('org isolation: an admin of org B cannot invite into org A, and staff cannot invite at all', async () => {
    cognitoMock.on(AdminCreateUserCommand).resolves({ User: { Attributes: [{ Name: 'sub', Value: NEW_SUB }] } });
    const before = table.all().length;
    const cross = await staffInvite.handler(apiEvent('admin-b', { path: { orgId: 'org-a' }, body: { email: 'x@example.com', role: 'admin' } }));
    expect(cross.statusCode).toBe(403);
    const staff = await staffInvite.handler(apiEvent('staff-a', { path: { orgId: 'org-a' }, body: { email: 'x@example.com', role: 'staff' } }));
    expect(staff.statusCode).toBe(403);
    expect(cognitoMock.commandCalls(AdminCreateUserCommand)).toHaveLength(0);
    expect(table.all().length).toBe(before);
  });

  it('validates the email and the role (tenant is not a staff role)', async () => {
    for (const body of [{ email: 'nope', role: 'staff' }, { email: 'a@b.co', role: 'tenant' }, { email: 'a@b.co' }]) {
      expect((await staffInvite.handler(apiEvent('admin-a', { path: { orgId: 'org-a' }, body }))).statusCode).toBe(400);
    }
  });
});

describe('staff list and role changes', () => {
  it('lists landlord members (not tenants) to any landlord role, with emails looked up, not stored', async () => {
    member('tenant-a', 'org-a', 'tenant');
    cognitoMock.on(ListUsersCommand).resolves({ Users: [{ Attributes: [{ Name: 'email', Value: 'someone@example.com' }] }] });
    const res = await listStaff.handler(apiEvent('viewer-a', { path: { orgId: 'org-a' } }));
    expect(res.statusCode).toBe(200);
    const staff = parse(res).staff as Array<{ userId: string; role: string }>;
    expect(staff.map((s) => s.userId).sort()).toEqual(['admin-a', 'staff-a', 'viewer-a']);
    expect(parse(res).you).toEqual({ userId: 'viewer-a', role: 'viewer' });
    expect((await listStaff.handler(apiEvent('admin-b', { path: { orgId: 'org-a' } }))).statusCode).toBe(403);
  });

  it('an admin sets a role (both membership rows, no UpdateItem); the change takes effect', async () => {
    const res = await setStaffRole.handler(apiEvent('admin-a', { path: { orgId: 'org-a', userId: 'staff-a' }, body: { role: 'viewer' } }));
    expect(res.statusCode).toBe(200);
    expect(table.get('USER#staff-a', 'MEMBERSHIP#org-a')).toMatchObject({ role: 'viewer' });
    expect(table.get('ORG#org-a', 'MEMBERSHIP#staff-a')).toMatchObject({ role: 'viewer' });
    const caseId = await openCase();
    const write = await addCaseEvent.handler(apiEvent('staff-a', { path: { caseId }, body: { eventType: 'comment_added', payload: { text: 'x' } } }));
    expect(write.statusCode).toBe(403);
    expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(0);
  });

  it('the last admin cannot be demoted; staff and other orgs cannot change roles', async () => {
    expect((await setStaffRole.handler(apiEvent('admin-a', { path: { orgId: 'org-a', userId: 'admin-a' }, body: { role: 'staff' } }))).statusCode).toBe(409);
    expect((await setStaffRole.handler(apiEvent('staff-a', { path: { orgId: 'org-a', userId: 'viewer-a' }, body: { role: 'admin' } }))).statusCode).toBe(403);
    expect((await setStaffRole.handler(apiEvent('admin-b', { path: { orgId: 'org-a', userId: 'staff-a' }, body: { role: 'admin' } }))).statusCode).toBe(403);
    expect((await setStaffRole.handler(apiEvent('admin-a', { path: { orgId: 'org-a', userId: 'admin-b' }, body: { role: 'staff' } }))).statusCode).toBe(404);
  });
});

