/**
 * Email notifications via SES. PRD FR-11: receipt, status changes, written
 * summary, and deadline warnings at 50%/80% elapsed. Section 9: "Request
 * SES production access early; new accounts start in the sandbox and can
 * only email verified addresses" — this module itself is sandbox-agnostic;
 * that's an account/deploy-time concern (docs/DECISIONS.md), not something
 * code needs to branch on.
 */
import { plainStep } from '../domain/plain-steps.js';
import { SESClient, SendEmailCommand } from '@aws-sdk/client-ses';

// maxAttempts 2: one retry for a transient SES error, then give up quickly.
// Callers treat any failure as "record email_failed and carry on" (HL-016).
const ses = new SESClient({ maxAttempts: 2 });
const FROM_ADDRESS = process.env['SES_FROM_ADDRESS'] ?? 'no-reply@housingledger.example';

export interface SendEmailInput {
  readonly to: string;
  readonly subject: string;
  readonly textBody: string;
  /** Where replies should go (e.g. the landlord's repairs inbox). The sending address has no mailbox. */
  readonly replyTo?: string;
}

export async function sendEmail(input: SendEmailInput, client: SESClient = ses): Promise<{ messageId: string }> {
  const result = await client.send(
    new SendEmailCommand({
      Source: FROM_ADDRESS,
      Destination: { ToAddresses: [input.to] },
      ...(input.replyTo ? { ReplyToAddresses: [input.replyTo] } : {}),
      Message: { Subject: { Data: input.subject }, Body: { Text: { Data: input.textBody } } },
    }),
  );
  return { messageId: result.MessageId ?? '' };
}

export function reportReceiptEmail(caseId: string, hazardType: string): SendEmailInput {
  return {
    to: '', // filled by caller with the tenant's email
    subject: `We've received your report — case ${caseId}`,
    textBody:
      `Thank you for reporting a problem (${hazardType.replace(/_/g, ' ')}).\n\n` +
      `Your case reference is ${caseId}. We will keep you updated by email as your case progresses.\n\n` +
      `If anyone is in danger right now, please call 999.`,
  };
}

export interface NewReportEmailInput {
  readonly caseId: string;
  readonly hazardLabel: string;
  /** The tenant said "I think this is an emergency". Staff still classify. */
  readonly reportedAsEmergency: boolean;
  /** Plain-English first deadline, e.g. "Triage (product target): due Mon 7 Dec, 17:00". Absent if none applies. */
  readonly firstDeadline?: string;
  /** Link to the case on the staff site. Absent if the site URL isn't configured. */
  readonly caseUrl?: string;
}

/** Human case reference, the same format the frontend shows (HL-XXXXXXXX). */
export function caseReference(caseId: string): string {
  return `HL-${caseId.slice(0, 8).toUpperCase()}`;
}

/**
 * HL-016: new-report alert to the landlord's repairs inbox. Emergency reports
 * put "EMERGENCY" first in the subject so they stand out in a busy inbox.
 * Wording says "reported as an emergency" because only staff classify.
 */
export function newReportStaffEmail(input: NewReportEmailInput): SendEmailInput {
  const ref = caseReference(input.caseId);
  const subject = `${input.reportedAsEmergency ? 'EMERGENCY: ' : ''}New repair report ${ref}: ${input.hazardLabel}`;
  const lines = [
    `A tenant has reported a problem in their home. The Awaab's Law time limits start now.`,
    '',
    `Case reference: ${ref}`,
    `Problem: ${input.hazardLabel}`,
    `The tenant says it is an emergency: ${input.reportedAsEmergency ? 'YES' : 'no'}`,
    `First time limit: ${input.firstDeadline ?? 'none yet'}`,
  ];
  if (input.caseUrl) lines.push('', `Open the case: ${input.caseUrl}`);
  lines.push('', 'Please look at this report and decide how serious it is as soon as you can.');
  return { to: '', subject, textBody: lines.join('\n') };
}

const DUE_FMT = new Intl.DateTimeFormat('en-GB', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Europe/London',
});

/** "Tuesday 12 January, 23:59" in UK time, instead of a raw timestamp. */
function dueText(dueAt: string): string {
  const d = new Date(dueAt);
  return Number.isNaN(d.getTime()) ? dueAt : `${DUE_FMT.format(d)} (UK time)`;
}

/**
 * Reminder before a time limit runs out. `ruleId` picks the plain wording
 * (domain/plain-steps.ts); `description` is the fallback for unknown rules.
 */
export function deadlineWarningEmail(caseId: string, description: string, dueAt: string, percentElapsed: number, ruleId = ''): SendEmailInput {
  const ref = caseReference(caseId);
  const step = plainStep(ruleId, description).staff;
  return {
    to: '',
    subject: `Reminder: time running out on case ${ref}`,
    textBody:
      `Case ${ref}: "${step}" must be done by ${dueText(dueAt)}.\n` +
      `${Math.round(percentElapsed * 100)}% of the time allowed has already gone.`,
  };
}

export function deadlineBreachedEmail(caseId: string, description: string, dueAt: string, ruleId = ''): SendEmailInput {
  const ref = caseReference(caseId);
  const step = plainStep(ruleId, description).staff;
  return {
    to: '',
    subject: `Time limit passed on case ${ref}`,
    textBody: `Case ${ref}: "${step}" had to be done by ${dueText(dueAt)}, and the time has now run out.\nRecord what has been done on the case as soon as you can.`,
  };
}

export function writtenSummaryEmail(caseId: string, summaryText: string): SendEmailInput {
  return {
    to: '',
    subject: `An update on your case — ${caseId}`,
    textBody: summaryText,
  };
}
