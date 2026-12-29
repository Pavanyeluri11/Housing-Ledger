/**
 * HL-016: new-report email to the repairs inbox, tenant receipt, and the
 * "email never blocks the report" guarantee.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { SendEmailInput } from '../src/notifications/email-templates.js';

const { ddb } = await import('../src/db/client.js');
const ddbMock = mockClient(ddb as unknown as DynamoDBDocumentClient);
const { GetCommand, QueryCommand, TransactWriteCommand, BatchGetCommand } = await import('@aws-sdk/lib-dynamodb');
const { newReportStaffEmail, caseReference } = await import('../src/notifications/email-templates.js');
const { notifyNewReport, trySend, describeFirstDeadline } = await import('../src/services/report-notifications.js');

const holidays = { dates: new Set<string>(), source: 'fallback' as const };

const caseRecord = {
  PK: 'ORG#org-1',
  SK: 'CASE#case-1',
  entity_type: 'CASE',
  case_id: 'abcdef12-0000-0000-0000-000000000000',
  org_id: 'org-1',
  mode: 'linked',
  state: 'reported',
  awareness_at: '2026-12-01T09:00:00.000Z',
  rule_set_version: 'awaab-phase2-2026-11-30',
  reported_by_user_id: 'tenant-1',
  created_at: '2026-12-01T09:00:00.000Z',
  updated_at: '2026-12-01T09:00:00.000Z',
};

const deadline = (overrides: Record<string, unknown>) => ({
  PK: 'D',
  SK: 'D',
  entity_type: 'DEADLINE' as const,
  case_id: 'case-1',
  rule_id: 'r',
  description: 'Make safe',
  due_at: '2026-12-02T09:00:00.000Z',
  status: 'open' as const,
  is_product_target: false,
  started_by_seq: 0,
  rule_set_version: 'v',
  updated_at: '2026-12-01T09:00:00.000Z',
  ...overrides,
});

function mockTable() {
  ddbMock.on(GetCommand).callsFake((input: { Key: { PK: string; SK: string } }) => {
    if (input.Key.SK === 'ORG#META') return { Item: { repairs_email: 'repairs@landlord.example', org_id: 'org-1' } };
    return { Item: caseRecord };
  });
  ddbMock.on(QueryCommand).resolves({ Items: [] });
  ddbMock.on(TransactWriteCommand).resolves({});
  ddbMock.on(BatchGetCommand).resolves({ Responses: {} });
}

function ledgerEvents() {
  return ddbMock.commandCalls(TransactWriteCommand).map((c) => {
    const item = c.args[0].input.TransactItems![0]!.Put!.Item as { event_type: string; payload: Record<string, unknown> };
    return { type: item.event_type, payload: item.payload };
  });
}

const notice = {
  caseId: caseRecord.case_id,
  orgId: 'org-1',
  ownerUserId: undefined,
  holidays,
  hazardLabel: 'Damp and mould',
  reportedAsEmergency: false,
  tenantUserId: 'tenant-1',
  tenantEmailFromToken: 'tenant@example.com',
  deadlines: [deadline({})],
};

beforeEach(() => {
  ddbMock.reset();
});

describe('newReportStaffEmail', () => {
  it('puts EMERGENCY first in the subject for emergency reports', () => {
    const email = newReportStaffEmail({ caseId: caseRecord.case_id, hazardLabel: 'Electrical hazard', reportedAsEmergency: true });
    expect(email.subject.startsWith('EMERGENCY')).toBe(true);
    expect(email.subject).toContain(caseReference(caseRecord.case_id));
  });

  it('has no EMERGENCY marker otherwise, and includes reference, hazard, first deadline and link', () => {
    const email = newReportStaffEmail({
      caseId: caseRecord.case_id,
      hazardLabel: 'Damp and mould',
      reportedAsEmergency: false,
      firstDeadline: 'Investigate: due Mon',
      caseUrl: 'https://site.example/cases/x',
    });
    expect(email.subject).not.toContain('EMERGENCY');
    expect(email.textBody).toContain('HL-ABCDEF12');
    expect(email.textBody).toContain('Damp and mould');
    expect(email.textBody).toContain('Investigate: due Mon');
    expect(email.textBody).toContain('https://site.example/cases/x');
  });
});

describe('describeFirstDeadline', () => {
  it('picks the nearest open deadline and labels product targets', () => {
    const text = describeFirstDeadline([
      deadline({ description: 'Later', due_at: '2026-12-10T09:00:00.000Z' }),
      deadline({ description: 'Triage', due_at: '2026-12-02T09:00:00.000Z', is_product_target: true }),
      deadline({ description: 'Done', due_at: '2026-12-01T10:00:00.000Z', status: 'met' }),
    ]);
    expect(text).toMatch(/^Triage \(product target, not a legal deadline\): due /);
  });

  it('returns undefined when nothing is open', () => {
    expect(describeFirstDeadline([deadline({ status: 'met' })])).toBeUndefined();
  });
});

describe('trySend', () => {
  it('never throws, and reports the error name', async () => {
    const failing = async (): Promise<{ messageId: string }> => {
      const err = new Error('Email address is not verified.');
      err.name = 'MessageRejected';
      throw err;
    };
    await expect(trySend({ to: 'a@b.example', subject: 's', textBody: 't' }, failing)).resolves.toEqual({
      ok: false,
      error: 'MessageRejected',
    });
  });

  it('treats a missing recipient as a failure rather than calling SES', async () => {
    let called = false;
    const outcome = await trySend({ to: '', subject: 's', textBody: 't' }, async () => {
      called = true;
      return { messageId: 'x' };
    });
    expect(outcome).toEqual({ ok: false, error: 'NoRecipientAddress' });
    expect(called).toBe(false);
  });
});

describe('notifyNewReport', () => {
  it('emails the repairs inbox and the tenant, and records email_delivered with the SES message ID', async () => {
    mockTable();
    const sent: SendEmailInput[] = [];
    await notifyNewReport(notice, async (input) => {
      sent.push(input);
      return { messageId: `msg-${sent.length}` };
    });

    expect(sent.map((s) => s.to).sort()).toEqual(['repairs@landlord.example', 'tenant@example.com']);
    const events = ledgerEvents();
    expect(events).toHaveLength(2);
    expect(events.every((e) => e.type === 'email_delivered')).toBe(true);
    expect(events.map((e) => e.payload['recipient']).sort()).toEqual(['repairs_inbox', 'tenant']);
    expect(events.every((e) => typeof e.payload['ses_message_id'] === 'string')).toBe(true);
    // The ledger never stores the address itself.
    expect(JSON.stringify(events)).not.toContain('@');
  });

  it('with SES failing, resolves normally and records email_failed with the error name', async () => {
    mockTable();
    await expect(
      notifyNewReport(notice, async () => {
        const err = new Error('throttled');
        err.name = 'Throttling';
        throw err;
      }),
    ).resolves.toBeUndefined();
    const events = ledgerEvents();
    expect(events.map((e) => e.type)).toEqual(['email_failed', 'email_failed']);
    expect(events[0]!.payload['error']).toBe('Throttling');
  });

  it('never throws even when the ledger write for the outcome fails', async () => {
    mockTable();
    ddbMock.on(TransactWriteCommand).rejects(new Error('ddb down'));
    await expect(notifyNewReport(notice, async () => ({ messageId: 'm' }))).resolves.toBeUndefined();
  });

  it('unlinked case: only the tenant receipt is sent', async () => {
    mockTable();
    const sent: string[] = [];
    await notifyNewReport({ ...notice, orgId: undefined, ownerUserId: 'tenant-1' }, async (input) => {
      sent.push(input.to);
      return { messageId: 'm' };
    });
    expect(sent).toEqual(['tenant@example.com']);
  });
});

describe('tenant email lookup when the token has no email (access tokens never do)', () => {
  const tenantSub = '11111111-2222-4333-8444-555555555555';

  it('finds the address in the tenant Cognito pool, sends the receipt with Reply-To the repairs inbox, and backfills the USER record', async () => {
    const { CognitoIdentityProviderClient, ListUsersCommand } = await import('@aws-sdk/client-cognito-identity-provider');
    const { PutCommand } = await import('@aws-sdk/lib-dynamodb');
    const cognitoMock = mockClient(CognitoIdentityProviderClient);
    cognitoMock.on(ListUsersCommand).resolves({ Users: [{ Attributes: [{ Name: 'email', Value: 'real-tenant@example.com' }] }] });
    process.env['TENANT_POOL_ID'] = 'pool-x';
    mockTable();
    ddbMock.on(GetCommand).callsFake((input: { Key: { PK: string; SK: string } }) => {
      if (input.Key.SK === 'ORG#META') return { Item: { repairs_email: 'repairs@landlord.example', org_id: 'org-1' } };
      if (input.Key.PK.startsWith('USER#')) return { Item: { PK: input.Key.PK, SK: input.Key.SK, user_id: tenantSub, persona: 'tenant' } };
      return { Item: caseRecord };
    });
    ddbMock.on(PutCommand).resolves({});

    const sent: SendEmailInput[] = [];
    const { tenantEmailFromToken: _omit, ...noTokenEmail } = notice;
    await notifyNewReport({ ...noTokenEmail, tenantUserId: tenantSub }, async (input) => {
      sent.push(input);
      return { messageId: 'm' };
    });

    const receipt = sent.find((s) => s.to === 'real-tenant@example.com');
    expect(receipt?.replyTo).toBe('repairs@landlord.example');
    expect(cognitoMock.commandCalls(ListUsersCommand)[0]!.args[0].input.Filter).toBe(`sub = "${tenantSub}"`);
    const backfill = ddbMock.commandCalls(PutCommand)[0]!.args[0].input;
    expect(backfill.Item!['email']).toBe('real-tenant@example.com');
    expect(backfill.ConditionExpression).toContain('attribute_not_exists(email)');
    expect(ledgerEvents().every((e) => e.type === 'email_delivered')).toBe(true);
    cognitoMock.restore();
    delete process.env['TENANT_POOL_ID'];
  });

  it('refuses a user id that is not a UUID rather than putting it into the Cognito filter', async () => {
    const { CognitoIdentityProviderClient, ListUsersCommand } = await import('@aws-sdk/client-cognito-identity-provider');
    const { lookupCognitoEmail } = await import('../src/services/user-lookup.js');
    const cognitoMock = mockClient(CognitoIdentityProviderClient);
    await expect(lookupCognitoEmail('pool-x', 'x" or email ^= "')).resolves.toBeUndefined();
    expect(cognitoMock.commandCalls(ListUsersCommand)).toHaveLength(0);
    cognitoMock.restore();
  });
});
