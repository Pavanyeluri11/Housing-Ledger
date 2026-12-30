/**
 * HL-002: wording for staff-logged reports (channel, who reported it, and the
 * "Landlord aware" / "Logged in HousingLedger" pair). Pure (no React), so
 * the backend test suite can check it.
 */

export const CHANNEL_LABELS: Record<string, string> = {
  app: 'Tenant app',
  phone: 'Phone call',
  email: 'Email',
  letter: 'Letter',
  in_person_staff: 'In person (staff)',
  contractor: 'Contractor',
  third_party_rep: 'Advocate or representative',
  letter_of_claim: "Solicitor's letter (letter of claim)",
  ombudsman_or_regulator: 'Ombudsman or Regulator',
  other: 'Other',
};

/** Channels a staff member can choose, in picker order. */
export const STAFF_CHANNELS = [
  'phone',
  'email',
  'letter',
  'in_person_staff',
  'contractor',
  'third_party_rep',
  'letter_of_claim',
  'ombudsman_or_regulator',
  'other',
] as const;

export const REPORTER_LABELS: Record<string, string> = {
  tenant: 'Tenant',
  household_member: 'Someone in the household',
  staff: 'Our staff',
  contractor: 'Contractor',
  representative: 'Advocate or representative',
  solicitor: 'Solicitor',
  regulator: 'Ombudsman or Regulator',
  other: 'Someone else',
};

export function channelLabel(channel: string | undefined): string {
  return CHANNEL_LABELS[channel ?? 'app'] ?? 'Other';
}

/** The milestone badge for the opening event. A letter of claim is "Day Zero" ([G1] section 13.3). */
export function openingMilestone(channel: string | undefined): string {
  return channel === 'letter_of_claim' ? "Solicitor's letter received: time limits start" : 'Time limits start';
}

const TIME_FMT = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Europe/London',
});

/** Both times, so late logging is visible: "Landlord aware: ..." and "Logged in HousingLedger: ...". */
export function awarenessLines(payload: Record<string, unknown>): string[] {
  const lines: string[] = [];
  const aware = payload['awarenessAt'];
  const entered = payload['enteredAt'];
  if (typeof aware === 'string') lines.push(`Landlord first heard about it: ${TIME_FMT.format(new Date(aware))}`);
  if (typeof entered === 'string') lines.push(`Recorded in HousingLedger: ${TIME_FMT.format(new Date(entered))}`);
  return lines;
}
