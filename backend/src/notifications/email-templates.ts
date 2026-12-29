/**
 * Email notifications via SES. PRD FR-11: receipt, status changes, written
 * summary, and deadline warnings at 50%/80% elapsed. Section 9: "Request
 * SES production access early; new accounts start in the sandbox and can
 * only email verified addresses" — this module itself is sandbox-agnostic;
 * that's an account/deploy-time concern (docs/DECISIONS.md), not something
 * code needs to branch on.
 */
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
  const subject = `${input.reportedAsEmergency ? 'EMERGENCY: ' : ''}New hazard report ${ref}: ${input.hazardLabel}`;
  const lines = [
    `A tenant has reported a hazard. The landlord is now aware, and the Awaab's Law clock has started.`,
    '',
    `Case reference: ${ref}`,
    `Hazard: ${input.hazardLabel}`,
    `Reported as an emergency by the tenant: ${input.reportedAsEmergency ? 'YES' : 'no'}`,
    `First deadline: ${input.firstDeadline ?? 'none yet'}`,
  ];
  if (input.caseUrl) lines.push('', `Open the case: ${input.caseUrl}`);
  lines.push('', 'Please triage this report as soon as possible.');
  return { to: '', subject, textBody: lines.join('\n') };
}

export function deadlineWarningEmail(caseId: string, description: string, dueAt: string, percentElapsed: number): SendEmailInput {
  return {
    to: '',
    subject: `Deadline approaching — case ${caseId}`,
    textBody:
      `Case ${caseId}: "${description}" is due at ${dueAt}.\n` +
      `${Math.round(percentElapsed * 100)}% of the allowed time has elapsed.`,
  };
}

export function deadlineBreachedEmail(caseId: string, description: string, dueAt: string): SendEmailInput {
  return {
    to: '',
    subject: `Deadline missed — case ${caseId}`,
    textBody: `Case ${caseId}: "${description}" was due at ${dueAt} and has now been missed.`,
  };
}

export function writtenSummaryEmail(caseId: string, summaryText: string): SendEmailInput {
  return {
    to: '',
    subject: `An update on your case — ${caseId}`,
    textBody: summaryText,
  };
}
