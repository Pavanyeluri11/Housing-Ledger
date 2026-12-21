/**
 * Email notifications via SES. PRD FR-11: receipt, status changes, written
 * summary, and deadline warnings at 50%/80% elapsed. Section 9: "Request
 * SES production access early; new accounts start in the sandbox and can
 * only email verified addresses" — this module itself is sandbox-agnostic;
 * that's an account/deploy-time concern (docs/DECISIONS.md), not something
 * code needs to branch on.
 */
import { SESClient, SendEmailCommand } from '@aws-sdk/client-ses';

const ses = new SESClient({});
const FROM_ADDRESS = process.env['SES_FROM_ADDRESS'] ?? 'no-reply@housingledger.example';

export interface SendEmailInput {
  readonly to: string;
  readonly subject: string;
  readonly textBody: string;
}

export async function sendEmail(input: SendEmailInput, client: SESClient = ses): Promise<{ messageId: string }> {
  const result = await client.send(
    new SendEmailCommand({
      Source: FROM_ADDRESS,
      Destination: { ToAddresses: [input.to] },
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
