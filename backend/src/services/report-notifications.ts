/**
 * HL-016: email notifications that must NEVER block or fail the action that
 * triggered them. Every send is recorded in the ledger as `email_delivered`
 * (with the SES message ID) or `email_failed` (with the error name), and any
 * error here, including a failure to write that event, is logged and
 * swallowed.
 *
 * Recipient addresses are deliberately NOT written to the ledger: it is
 * append-only and can't be corrected or erased, so it records the recipient's
 * role (`repairs_inbox`, `tenant`, `staff`) instead.
 */
import { plainStep } from '../domain/plain-steps.js';
import { appendCaseEvent } from '../db/case-store.js';
import { getOrganisation } from '../db/org-store.js';
import { resolveTenantEmail } from './user-lookup.js';
import {
  caseReference,
  newReportStaffEmail,
  reportReceiptEmail,
  sendEmail,
  type SendEmailInput,
} from '../notifications/email-templates.js';
import type { HolidaySet } from '../clock/bank-holidays.js';
import type { DeadlineRecord } from '../db/records.js';

export type EmailKind = 'new_report' | 'report_receipt' | 'deadline_warning' | 'deadline_breached';
export type RecipientRole = 'repairs_inbox' | 'tenant' | 'staff';

/** How long one send may take before it counts as failed. Keeps a slow SES call from holding up the report. */
const SEND_TIMEOUT_MS = 4000;

export type SendOutcome =
  | { readonly ok: true; readonly messageId: string }
  | { readonly ok: false; readonly error: string };

type Sender = (input: SendEmailInput) => Promise<{ messageId: string }>;

/** Sends one email; never throws. */
export async function trySend(input: SendEmailInput, sender: Sender = sendEmail): Promise<SendOutcome> {
  if (!input.to) return { ok: false, error: 'NoRecipientAddress' };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const err = new Error(`no reply from SES within ${SEND_TIMEOUT_MS}ms`);
        err.name = 'EmailTimeout';
        reject(err);
      }, SEND_TIMEOUT_MS);
    });
    const { messageId } = await Promise.race([sender(input), timeout]);
    return { ok: true, messageId };
  } catch (err) {
    const name = err instanceof Error && err.name ? err.name : 'UnknownError';
    console.warn(`[email] send failed (${name})`, err instanceof Error ? err.message : err);
    return { ok: false, error: name };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface EmailOutcomeContext {
  readonly caseId: string;
  readonly orgId: string | undefined;
  readonly ownerUserId: string | undefined;
  readonly holidays: HolidaySet;
}

/** Writes `email_delivered` / `email_failed` for one send; never throws. */
export async function recordEmailOutcome(
  ctx: EmailOutcomeContext,
  kind: EmailKind,
  recipient: RecipientRole,
  outcome: SendOutcome,
): Promise<void> {
  try {
    await appendCaseEvent({
      caseId: ctx.caseId,
      orgId: ctx.orgId,
      ownerUserId: ctx.ownerUserId,
      eventType: outcome.ok ? 'email_delivered' : 'email_failed',
      actorId: 'system',
      actorRole: 'system',
      at: new Date().toISOString(),
      payload: outcome.ok
        ? { kind, recipient, ses_message_id: outcome.messageId }
        : { kind, recipient, error: outcome.error },
      holidays: ctx.holidays,
    });
  } catch (err) {
    console.error('[email] could not record the email outcome in the ledger', err);
  }
}

const DUE_FMT = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Europe/London',
});

/** The nearest open deadline, in words, for the staff email. Product targets are labelled as such, never as legal deadlines. */
export function describeFirstDeadline(deadlines: readonly DeadlineRecord[]): string | undefined {
  const open = deadlines.filter((d) => d.status === 'open');
  if (open.length === 0) return undefined;
  const first = open.reduce((min, d) => (d.due_at < min.due_at ? d : min), open[0]!);
  const step = plainStep(first.rule_id, first.description).staff;
  const label = first.is_product_target ? `${step} (our own target, not set by law)` : step;
  return `${label}: due ${DUE_FMT.format(new Date(first.due_at))} (UK time)`;
}

export interface NewReportNotice extends EmailOutcomeContext {
  readonly hazardLabel: string;
  readonly reportedAsEmergency: boolean;
  readonly tenantUserId: string;
  /** The tenant's email from the token, if the token carried one. */
  readonly tenantEmailFromToken?: string;
  readonly deadlines: readonly DeadlineRecord[];
}

/**
 * On `submitted`: email the org's repairs inbox (linked cases) and send the
 * tenant a receipt (FR-11). Never throws.
 */
export async function notifyNewReport(notice: NewReportNotice, sender: Sender = sendEmail): Promise<void> {
  try {
    const sends: Array<Promise<[EmailKind, RecipientRole, SendOutcome]>> = [];

    const org = notice.orgId
      ? await getOrganisation(notice.orgId).catch((err) => {
          console.error('[email] could not load the organisation', err);
          return undefined;
        })
      : undefined;
    const repairsInbox = org?.repairs_email ?? '';

    if (notice.orgId) {
      const siteUrl = process.env['SITE_URL'];
      const firstDeadline = describeFirstDeadline(notice.deadlines);
      const email = newReportStaffEmail({
        caseId: notice.caseId,
        hazardLabel: notice.hazardLabel,
        reportedAsEmergency: notice.reportedAsEmergency,
        ...(firstDeadline ? { firstDeadline } : {}),
        ...(siteUrl ? { caseUrl: `${siteUrl.replace(/\/$/, '')}/cases/${notice.caseId}` } : {}),
      });
      sends.push(trySend({ ...email, to: repairsInbox }, sender).then((o) => ['new_report', 'repairs_inbox', o]));
    }

    // Access tokens carry no email claim, so the token is rarely enough;
    // resolveTenantEmail() falls back to the USER record, then Cognito.
    const tenantEmail = notice.tenantEmailFromToken ?? (await resolveTenantEmail(notice.tenantUserId)) ?? '';
    // Replies to the receipt go to the landlord's repairs inbox, so the
    // sending address never needs a mailbox of its own.
    const receipt = reportReceiptEmail(notice.caseId, notice.hazardLabel);
    sends.push(
      trySend({ ...receipt, to: tenantEmail, ...(repairsInbox ? { replyTo: repairsInbox } : {}) }, sender).then((o) => [
        'report_receipt',
        'tenant',
        o,
      ]),
    );

    const outcomes = await Promise.all(sends);
    // Sequential, so the ledger events don't race each other for the next seq.
    for (const [kind, recipient, outcome] of outcomes) {
      await recordEmailOutcome(notice, kind, recipient, outcome);
    }
  } catch (err) {
    console.error(`[email] new-report notification failed for ${caseReference(notice.caseId)}`, err);
  }
}
