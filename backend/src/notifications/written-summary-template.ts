/**
 * HL-005: the Awaab's Law written summary, built from the template in MHCLG's
 * guidance [G1] section 7.2 ("Written summary template", published
 * 30 Nov 2026; "Its use is not mandatory"). Pure: no AWS, no clock reads.
 *
 * The required contents come from [G1] section 7.1 (the Regulations):
 *  - whether the investigation identified a significant or emergency hazard, and what it is
 *  - each action, with a target timeframe to begin and to complete it, OR
 *    that no action is required and why
 *  - how to contact the landlord
 *
 * The server renders the final letter from structured fields, so the text
 * the tenant is given, the text that is hashed (`contentHash`) and the text
 * shown on their case page are the same string.
 *
 * No imports: the frontend imports this file too, for an exact live preview.
 * Hashing lives in written-summary-hash.ts (it needs node:crypto).
 *
 * Wording: the fixed sentences below are taken from the government template
 * where possible. They still need owner or legal review before customers use
 * them (ROADMAP HL-005 risks; DECISIONS.md D15).
 */
/** Bump when the rendered wording or structure changes. Recorded on every summary_sent. */
export const WRITTEN_SUMMARY_TEMPLATE_VERSION = 'mhclg-template-2026-11-30.v1';

export const GUIDANCE_TEMPLATE_URL =
  'https://www.gov.uk/government/publications/awaabs-law-phase-2-guidance-for-social-housing-landlords/awaabs-law-phase-2-guidance-for-social-landlords#issuing-a-written-summary-to-tenants';
const MAKE_THINGS_RIGHT_NEW_LAW_URL = 'https://housinghub.campaign.gov.uk/make-things-right/new-law/';
const MAKE_THINGS_RIGHT_URL = 'https://housinghub.campaign.gov.uk/make-things-right/';
const TENANT_GUIDANCE_URL = 'https://www.gov.uk/government/publications/awaabs-law-guidance-for-tenants-in-social-housing';
const TENANT_GUIDANCE_SECTION_11_URL = `${TENANT_GUIDANCE_URL}/awaabs-law-guidance-for-tenants-in-social-housing#what-if-your-landlord-doesnt-act`;
const HOUSING_OMBUDSMAN_URL = 'https://www.housing-ombudsman.org.uk';

/** The 9 sections of the government template, in order. Sections without content are left out and the rest renumbered, as in the guidance's worked example. */
export const TEMPLATE_SECTIONS = [
  { id: 'what_we_found', heading: 'What we found' },
  { id: 'safety_steps', heading: 'Safety steps taken' },
  { id: 'staying_safe', heading: 'Staying safe during repairs' },
  { id: 'follow_up', heading: 'Follow-up investigations' },
  { id: 'fixing', heading: 'Fixing the problem' },
  { id: 'preventing', heading: 'Stopping the problem coming back' },
  { id: 'somewhere_else', heading: 'Somewhere else to stay' },
  { id: 'no_further_action', heading: 'No further action required' },
  { id: 'complaints', heading: 'Complaints process' },
] as const;

export type SectionId = (typeof TEMPLATE_SECTIONS)[number]['id'];

/** Free-text sections staff (or the AI draft) may fill. 1, 8 and 9 are built from structured fields. */
export const FREE_TEXT_SECTIONS = ['safety_steps', 'staying_safe', 'follow_up', 'fixing', 'preventing', 'somewhere_else'] as const;
export type FreeTextSection = (typeof FREE_TEXT_SECTIONS)[number];

/** What an action is ([G1] 7.1: "'Action' includes any temporary safety measures, follow up investigations, relevant safety work, supplementary preventative works ... and provision of temporary alternative accommodation"). */
export const ACTION_KINDS = ['temporary_measure', 'follow_up_investigation', 'safety_work', 'preventative_work', 'alternative_accommodation'] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];

/** Which section each kind of action is listed under. */
const ACTION_SECTION: Record<ActionKind, FreeTextSection> = {
  temporary_measure: 'safety_steps',
  follow_up_investigation: 'follow_up',
  safety_work: 'fixing',
  preventative_work: 'preventing',
  alternative_accommodation: 'somewhere_else',
};

export interface SummaryAction {
  readonly kind: ActionKind;
  readonly description: string;
  /** Target date to begin, YYYY-MM-DD (UK date). */
  readonly targetBegin: string;
  /** Target date to complete, YYYY-MM-DD. */
  readonly targetComplete: string;
}

export interface WrittenSummaryInput {
  /** Did the investigation identify a significant or emergency hazard? Staff's finding, never the AI's. Undefined only in a draft preview. */
  readonly hazardFound: boolean | undefined;
  readonly hazardLevel?: 'significant' | 'emergency';
  /** What the hazard is / what was found, in staff's words. */
  readonly finding: string;
  readonly sections: Partial<Record<FreeTextSection, string>>;
  readonly actions: readonly SummaryAction[];
  readonly noActionReason?: string;
  /** How to contact the landlord (phone, postal address, the case page). No email addresses: DECISIONS.md D12/D15. */
  readonly landlordContact: string;
  /** The landlord's own complaints process, in a sentence or two. Optional. */
  readonly complaintsProcess?: string;
}

export interface LetterContext {
  readonly caseRef: string;
  readonly hazardLabel: string;
  /** e.g. "16 December 2026" */
  readonly reportedOn: string;
  readonly orgName: string;
  /** The date the summary is given, e.g. "18 December 2026". */
  readonly letterDate: string;
}

const LONG_DATE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const LONDON_LONG_DATE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/London' });

/** An instant as a UK date, e.g. "18 December 2026". */
export function londonLongDate(iso: string): string {
  return LONDON_LONG_DATE.format(new Date(iso));
}

/** "2027-01-04" -> "4 January 2027". Invalid input is returned unchanged (and fails validation elsewhere). */
export function formatIsoDate(iso: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const d = new Date(`${iso}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? iso : LONG_DATE.format(d);
}

function actionLine(a: SummaryAction): string {
  return `- ${a.description.trim().replace(/\.$/, '')}. We aim to start this by ${formatIsoDate(a.targetBegin)} and complete it by ${formatIsoDate(a.targetComplete)}.`;
}

function whatWeFound(input: WrittenSummaryInput): string {
  const lead =
    input.hazardFound === undefined
      ? '[SAY WHETHER THE INVESTIGATION IDENTIFIED A SIGNIFICANT OR EMERGENCY HAZARD]'
      : input.hazardFound
        ? `The investigation identified ${input.hazardLevel === 'emergency' ? 'an emergency' : 'a significant'} hazard.`
        : 'The investigation did not identify a significant or emergency hazard.';
  return [lead, input.finding.trim()].filter(Boolean).join('\n');
}

/** The body of each section, or undefined to leave the section out. */
export function sectionBodies(input: WrittenSummaryInput): Array<{ id: SectionId; heading: string; body: string }> {
  const out: Array<{ id: SectionId; heading: string; body: string }> = [];
  for (const section of TEMPLATE_SECTIONS) {
    let body: string | undefined;
    if (section.id === 'what_we_found') body = whatWeFound(input);
    else if (section.id === 'no_further_action') {
      body = input.noActionReason?.trim()
        ? `The investigation found that no further action is needed under Awaab's Law. ${input.noActionReason.trim()}`
        : undefined;
    } else if (section.id === 'complaints') {
      body = [
        "If you do not agree with this outcome or how this case has been handled, you have the right to raise a complaint.",
        input.complaintsProcess?.trim() || 'Contact us using the details below and we will deal with it through our complaints process.',
        `If you are still unhappy once our complaints process has finished, you can contact the Housing Ombudsman Service: ${HOUSING_OMBUDSMAN_URL}`,
        `You can find information about the complaints process and the options available to you through the Make Things Right campaign (${MAKE_THINGS_RIGHT_URL}) and in section 11 of the Awaab's Law tenant guidance (${TENANT_GUIDANCE_SECTION_11_URL}).`,
      ].join('\n');
    } else {
      const text = input.sections[section.id]?.trim();
      const actions = input.actions.filter((a) => ACTION_SECTION[a.kind] === section.id).map(actionLine);
      const parts = [text, ...actions].filter((p): p is string => Boolean(p));
      body = parts.length > 0 ? parts.join('\n') : undefined;
    }
    if (body) out.push({ id: section.id, heading: section.heading, body });
  }
  return out;
}

export function summarySubject(caseRef: string): string {
  return `Written summary of our investigation: case ${caseRef}`;
}

/** The complete letter, as plain text. Deterministic: same input, same text. */
export function renderWrittenSummary(input: WrittenSummaryInput, ctx: LetterContext): { subject: string; text: string } {
  const sections = sectionBodies(input)
    .map((s, i) => `${i + 1}. ${s.heading}\n${s.body}`)
    .join('\n\n');
  const text = [
    'Dear tenant,',
    `You reported a problem (${ctx.hazardLabel}) at your home on ${ctx.reportedOn}. Your case reference is ${ctx.caseRef}.`,
    [
      "Awaab's Law means that we must:",
      '- investigate and fix emergency hazards within 24 hours',
      '- investigate potential significant hazards within 10 working days and then fix significant hazards within 5 working days of the investigation finishing',
      "- meet other requirements under the Awaab's Law Regulations",
    ].join('\n'),
    `Further information and guidance on Awaab's Law can be found on the Make Things Right website (${MAKE_THINGS_RIGHT_NEW_LAW_URL}) and in the Awaab's Law tenant guidance (${TENANT_GUIDANCE_URL}).`,
    "We have investigated your issue under Awaab's Law and are writing to explain what we found.",
    sections,
    `We are committed to keeping you informed and keeping your home safe. If you have any questions or concerns, please contact us: ${input.landlordContact.trim() || '[HOW TO CONTACT US]'}`,
    ['Yours sincerely,', ctx.orgName, ctx.letterDate].join('\n'),
  ].join('\n\n');
  return { subject: summarySubject(ctx.caseRef), text };
}

/** Any `[SOMETHING]` left for staff to fill in. */
export function findPlaceholders(text: string): string[] {
  return [...text.matchAll(/\[[^[\]\n]{1,80}\]/g)].map((m) => m[0]);
}

const EMAIL_RE = /[^\s@<>()]+@[^\s@<>()]+\.[a-z]{2,}/i;
export function containsEmailAddress(text: string): boolean {
  return EMAIL_RE.test(text);
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_TEXT = 3000;

export type ParseResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly errors: string[] };

/**
 * Checks the structured fields against the required contents ([G1] 7.1)
 * and the product rules. Returns every problem at once, so the form can
 * show them all.
 */
export function parseWrittenSummaryInput(raw: Readonly<Record<string, unknown>>): ParseResult<WrittenSummaryInput> {
  const errors: string[] = [];
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

  if (typeof raw['hazardFound'] !== 'boolean') errors.push('Say whether the investigation identified a significant or emergency hazard (hazardFound).');
  const hazardFound = raw['hazardFound'] === true;
  const hazardLevel = raw['hazardLevel'];
  if (hazardFound && hazardLevel !== 'significant' && hazardLevel !== 'emergency') {
    errors.push('Say whether the hazard found is significant or an emergency (hazardLevel).');
  }
  const finding = str(raw['finding']);
  if (!finding) errors.push('The finding is required: what the investigation found (finding).');
  if (finding.length > MAX_TEXT) errors.push(`The finding must be at most ${MAX_TEXT} characters.`);

  const sectionsRaw = (raw['sections'] ?? {}) as Record<string, unknown>;
  const sections: Partial<Record<FreeTextSection, string>> = {};
  if (typeof sectionsRaw !== 'object' || sectionsRaw === null) errors.push('sections must be an object.');
  else {
    for (const id of FREE_TEXT_SECTIONS) {
      const v = sectionsRaw[id];
      if (v === undefined || v === null || v === '') continue;
      if (typeof v !== 'string') errors.push(`sections.${id} must be text.`);
      else if (v.length > MAX_TEXT) errors.push(`sections.${id} must be at most ${MAX_TEXT} characters.`);
      else if (v.trim()) sections[id] = v.trim();
    }
  }

  const actionsRaw = raw['actions'] ?? [];
  const actions: SummaryAction[] = [];
  if (!Array.isArray(actionsRaw)) errors.push('actions must be a list.');
  else if (actionsRaw.length > 20) errors.push('At most 20 actions.');
  else {
    actionsRaw.forEach((a: unknown, i: number) => {
      const r = (a ?? {}) as Record<string, unknown>;
      const n = i + 1;
      if (!(ACTION_KINDS as readonly string[]).includes(String(r['kind']))) errors.push(`Action ${n}: choose what kind of action it is.`);
      const description = str(r['description']);
      if (!description) errors.push(`Action ${n}: describe the action.`);
      const begin = str(r['targetBegin']);
      const complete = str(r['targetComplete']);
      const validDate = (d: string) => ISO_DATE.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`));
      if (!validDate(begin)) errors.push(`Action ${n}: a target date to begin is required.`);
      if (!validDate(complete)) errors.push(`Action ${n}: a target date to complete is required.`);
      if (validDate(begin) && validDate(complete) && complete < begin) errors.push(`Action ${n}: the target completion date is before the start date.`);
      actions.push({ kind: r['kind'] as ActionKind, description, targetBegin: begin, targetComplete: complete });
    });
  }
  const noActionReason = str(raw['noActionReason']);
  if (actions.length === 0 && !noActionReason) {
    errors.push('Add at least one action with target dates to begin and complete it, or say why no action is required (noActionReason).');
  }

  const landlordContact = str(raw['landlordContact']);
  if (!landlordContact) errors.push('How to contact the landlord is required (landlordContact).');
  const complaintsProcess = str(raw['complaintsProcess']);

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      hazardFound,
      ...(hazardFound ? { hazardLevel: hazardLevel as 'significant' | 'emergency' } : {}),
      finding,
      sections,
      actions,
      ...(noActionReason ? { noActionReason } : {}),
      landlordContact,
      ...(complaintsProcess ? { complaintsProcess } : {}),
    },
  };
}

/** Checks on the final rendered text: no placeholders left, no email addresses (they would be stored in the permanent record). */
export function checkRenderedText(text: string): string[] {
  const errors: string[] = [];
  const left = findPlaceholders(text);
  if (left.length > 0) errors.push(`Fill in or remove every placeholder before sending: ${[...new Set(left)].slice(0, 5).join(', ')}`);
  if (containsEmailAddress(text)) {
    errors.push('Remove email addresses from the letter: it is kept in the permanent case record, which cannot be edited. Give a phone number or postal address instead.');
  }
  return errors;
}
