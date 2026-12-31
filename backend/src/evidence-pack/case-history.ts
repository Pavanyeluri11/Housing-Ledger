/**
 * Plain-language content of the evidence pack's `timeline.pdf`. Pure.
 *
 * The PDF is for housing officers, tenants and Ombudsman caseworkers, so
 * nothing here may mention hashes, seals, entry numbers, event-type codes or
 * the record's internal format. The tamper-proofing lives in the
 * `technical-proof/` folder (DECISIONS.md D21). `pdf.ts` only draws what this
 * module returns, and a test checks every string in it for banned words.
 *
 * The wording of each event follows `frontend/src/components/Timeline.tsx`
 * (EVENT_COPY and bodyFor); it is copied here, not imported, because the
 * backend must not depend on the frontend.
 */
import type { CaseEvent } from '../domain/types.js';
import { caseHazardLabel } from '../domain/types.js';
import type { DutyRow } from './duty-table.js';
import { plainStep, SERIOUSNESS } from '../domain/plain-steps.js';

const UK_PARTS = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: 'Europe/London',
});

function partsOf(iso: string): Record<string, string> | undefined {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return undefined;
  const out: Record<string, string> = {};
  for (const p of UK_PARTS.formatToParts(d)) out[p.type] = p.value;
  return out;
}

/** "12 Jan 2027" in UK time. */
export function ukDate(iso: string | undefined): string {
  if (!iso) return '-';
  const p = partsOf(iso);
  return p ? `${p['day']} ${p['month']} ${p['year']}` : iso;
}

/** "12 Jan 2027, 09:14" in UK time, 24-hour clock. */
export function ukDateTime(iso: string | undefined): string {
  if (!iso) return '-';
  const p = partsOf(iso);
  return p ? `${p['day']} ${p['month']} ${p['year']}, ${p['hour']}:${p['minute']}` : iso;
}

/** "2027-01-12" in UK time (for file names). */
export function londonDateString(iso: string): string {
  const p = new Intl.DateTimeFormat('en-GB', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Europe/London' }).formatToParts(new Date(iso));
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? '';
  return `${g('year')}-${g('month')}-${g('day')}`;
}

export interface HistoryFile {
  readonly name: string;
  /** When the file was added to the case (ISO), if known. */
  readonly addedAt: string | undefined;
  readonly kind?: 'photo' | 'document';
  /** The seq of the `attachment_added` event, so the timeline can show the photo. */
  readonly addedAtSeq?: number | undefined;
}

/** How a timeline entry is drawn: its dot colour in the PDF. */
export type StoryTone = 'start' | 'normal' | 'good' | 'bad';

export interface StoryEntry {
  /** "14 Dec 2026, 09:05" (kept for tests and plain lists). */
  readonly when: string;
  readonly date: string;
  readonly time: string;
  /** "Tenant", "Landlord" or "HousingLedger". */
  readonly who: string;
  readonly tone: StoryTone;
  readonly text: string;
  /** The photo or document this entry added, by its name in the pack. */
  readonly fileName?: string;
}

export interface HistoryFileRow {
  readonly name: string;
  readonly added: string;
  readonly kind: 'photo' | 'document';
  /** "the tenant" / "the landlord", when known. */
  readonly addedBy?: string;
}

export interface CaseHistoryInput {
  readonly caseRef: string;
  readonly hazardLabel: string;
  readonly addressLines?: readonly string[];
  readonly awarenessAt: string | undefined;
  readonly caseState?: string;
  readonly generatedAt: string;
  readonly chainValid: boolean;
  readonly events: readonly CaseEvent[];
  readonly duties: readonly DutyRow[];
  readonly files: readonly HistoryFile[];
  readonly missingFiles: readonly string[];
}

export interface HistoryDutyRow {
  readonly duty: string;
  /** "Within 10 working days (...)": how long the law allows, in everyday words. */
  readonly allowed: string;
  readonly due: string;
  readonly done: string;
  readonly outcome: string;
  readonly missed: boolean;
}

export interface CaseHistory {
  readonly summary: readonly (readonly [string, string])[];
  readonly warnings: readonly string[];
  readonly dutyNotes: readonly string[];
  readonly duties: readonly HistoryDutyRow[];
  readonly story: readonly StoryEntry[];
  readonly letters: readonly { readonly heading: string; readonly inShort: readonly string[]; readonly lines: readonly string[] }[];
  readonly files: readonly HistoryFileRow[];
  readonly missing: readonly string[];
  /** Counts for the "at a glance" boxes. */
  readonly glance: { readonly done: number; readonly late: number; readonly open: number; readonly photos: number; readonly documents: number };
  readonly about: readonly string[];
}

const STATUS_TEXT: Readonly<Record<string, string>> = {
  draft: 'Not sent yet.',
  reported: 'Reported. The landlord has not looked at it yet.',
  triaged: 'The landlord is treating it as serious and needs to come and check it.',
  normal_repair: 'Being handled as a normal repair.',
  investigated: 'The landlord has checked the problem. They now need to send the tenant a letter saying what they found.',
  summary_sent: 'The tenant has been sent the letter. Repairs are under way.',
  made_safe: 'The home has been made safe. More repairs are still to come.',
  resolved: 'The landlord says it is fixed. Waiting for the tenant to confirm.',
  closed: 'Closed.',
  disputed: 'The tenant says it is not fixed.',
};

const CHANNEL_TEXT: Readonly<Record<string, string>> = {
  app: 'the tenant app',
  phone: 'phone',
  email: 'email',
  letter: 'letter',
  in_person_staff: 'a visit in person',
  contractor: 'a contractor',
  third_party_rep: 'an advocate or representative',
  letter_of_claim: 'a letter of claim',
  ombudsman_or_regulator: 'the Ombudsman or Regulator',
  other: 'another route',
};

const CLASSIFICATION_TEXT: Readonly<Record<string, string>> = {
  emergency: 'an emergency',
  significant: 'serious (a risk to health or safety)',
  not_significant: 'a normal repair (not serious)',
};

const GIVEN_METHOD_TEXT: Readonly<Record<string, string>> = {
  email: 'by email',
  post: 'by post',
  in_person: 'in person',
  text: 'by text message',
  left_at_home: 'by leaving it at the home',
};

const COMPLAINT_STAGE_TEXT: Readonly<Record<string, string>> = { '1': 'stage 1', '2': 'stage 2', ombudsman: 'Ombudsman' };

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

const ACTION_KIND_TEXT: Readonly<Record<string, string>> = {
  temporary_measure: 'Temporary safety step',
  follow_up_investigation: 'Further investigation',
  safety_work: 'Repair to make it safe',
  preventative_work: 'Work to stop it coming back',
  alternative_accommodation: 'Somewhere else to stay',
};

/** A few plain lines about a letter, built from what staff recorded (not from the letter text). */
function letterInShort(e: { event_type: string; at: string; payload: Readonly<Record<string, unknown>> }): string[] {
  const p = e.payload;
  const lines: string[] = [];
  const given = str(p['givenAt']) ?? e.at;
  const how = GIVEN_METHOD_TEXT[String(p['method'] ?? '')];
  if (e.event_type === 'works_completed_notice') {
    lines.push('The landlord told the tenant that all the work was already done, so no letter about the findings was needed.');
  } else {
    const c = (p['contents'] ?? {}) as Record<string, unknown>;
    if (c['hazardFound'] === true) {
      lines.push(c['hazardLevel'] === 'emergency' ? 'The check found an emergency: something that needs making safe straight away.' : 'The check found a serious problem: a risk to health or safety.');
    } else if (c['hazardFound'] === false) {
      lines.push('The check did not find anything serious or dangerous.');
    }
    const actions = Array.isArray(c['actions']) ? (c['actions'] as Array<Record<string, unknown>>) : [];
    for (const a of actions) {
      const kind = ACTION_KIND_TEXT[String(a['kind'] ?? '')] ?? 'Action';
      const what = str(a['description']);
      const begin = str(a['targetBegin']);
      const end = str(a['targetComplete']);
      const when = begin && end ? ` Planned to start by ${ukDate(begin)} and finish by ${ukDate(end)}.` : '';
      lines.push(`${kind}${what ? `: ${what}` : ''}.${when}`.replace('..', '.'));
    }
    if (c['noActionReason'] === true) lines.push('Nothing more was planned. The letter explains why.');
  }
  lines.push(`Sent to the tenant${how ? ` ${how}` : ''} on ${ukDateTime(given)}.`);
  return lines;
}

const GOOD_EVENTS = new Set(['made_safe', 'further_works_done', 'spw_completed', 'tenant_confirmed', 'alt_accommodation_offered']);
const BAD_EVENTS = new Set(['deadline_breached', 'tenant_disputed']);
const START_EVENTS = new Set(['submitted', 'case_opened']);

function toneOf(e: CaseEvent): StoryTone {
  if (START_EVENTS.has(e.event_type)) return 'start';
  if (BAD_EVENTS.has(e.event_type)) return 'bad';
  if (GOOD_EVENTS.has(e.event_type)) return 'good';
  return 'normal';
}

function whoLabel(e: CaseEvent): string {
  if (e.actor_role === 'tenant') return 'Tenant';
  if (e.actor_role === 'system') return 'HousingLedger';
  return 'Landlord';
}

function actorName(e: CaseEvent): string {
  if (e.actor_role === 'tenant') return 'The tenant';
  if (e.actor_role === 'system') return 'HousingLedger';
  return 'The landlord';
}

function quoted(text: string): string {
  return `"${text.length > 700 ? `${text.slice(0, 700)}..." (shortened)` : `${text}"`}`;
}

/** One short plain sentence for an event, or undefined for routine plumbing that a reader doesn't need. */
export function storySentence(e: CaseEvent): string | undefined {
  const p = e.payload;
  const who = actorName(e);
  switch (e.event_type) {
    case 'submitted': {
      const label = caseHazardLabel(typeof p['hazard_type'] === 'string' ? (p['hazard_type'] as never) : undefined, p['hazard_category']);
      const room = str(p['room']);
      const desc = str(p['description']);
      return `The tenant reported a problem${label !== 'Hazard' ? `: ${label.toLowerCase()}` : ''}${room ? ` in the ${room.toLowerCase()}` : ''}.${desc ? ` They wrote: ${quoted(desc)}` : ''}`;
    }
    case 'case_opened': {
      const channel = CHANNEL_TEXT[String(p['channel'] ?? 'other')] ?? 'another route';
      const aware = str(p['awarenessAt']);
      const desc = str(p['description']);
      return `The landlord recorded a report that came in by ${channel}.${aware ? ` They first heard about it on ${ukDateTime(aware)}.` : ''}${desc ? ` Details: ${quoted(desc)}` : ''}`;
    }
    case 'classified': {
      const c = CLASSIFICATION_TEXT[String(p['classification'])];
      return c ? `The landlord decided the problem is ${c}.` : 'The landlord looked at how serious the problem is.';
    }
    case 'reclassified': {
      const name = (c: unknown) => CLASSIFICATION_TEXT[String(c)] ?? String(c);
      const reason = str(p['reason']);
      return `The landlord changed their mind about how serious it is: from ${name(p['from'])} to ${name(p['to'])}.${reason ? ` Reason: ${quoted(reason)}` : ''}`;
    }
    case 'investigation_logged': {
      const findings = str(p['findings']);
      return `The landlord checked the problem.${findings ? ` What they found: ${quoted(findings)}` : ''}`;
    }
    case 'summary_sent':
    case 'works_completed_notice': {
      const given = str(p['givenAt']);
      const how = GIVEN_METHOD_TEXT[String(p['method'] ?? '')];
      const when = given && given !== e.at ? ` It was given on ${ukDateTime(given)}.` : '';
      return e.event_type === 'summary_sent'
        ? `The landlord sent the tenant a letter saying what they found${how ? `, ${how}` : ''}.${when} The letter is copied at the end of this document.`
        : `The landlord told the tenant that all the work was done${how ? `, ${how}` : ''}.${when} The message is copied at the end of this document.`;
    }
    case 'made_safe':
      return 'The landlord made the home safe.';
    case 'alt_accommodation_offered':
      return 'The tenant was offered somewhere else to stay.';
    case 'further_works_done':
    case 'spw_completed':
      return 'The landlord finished the repair work.';
    case 'spw_begun':
      return 'The landlord started work to stop the problem coming back.';
    case 'spw_steps_taken':
      return 'The landlord took the first steps towards the work to stop it coming back.';
    case 'tenant_confirmed':
      return 'The tenant confirmed the problem is fixed.';
    case 'tenant_disputed': {
      const note = str(p['note']);
      return `The tenant said the problem is not fixed.${note ? ` They wrote: ${quoted(note)}` : ''}`;
    }
    case 'staff_responded': {
      const note = str(p['note']);
      return `The landlord replied to the tenant.${note ? ` ${quoted(note)}` : ''}`;
    }
    case 'auto_closed':
      return 'The case was closed automatically because the tenant did not respond.';
    case 'comment_added': {
      const text = str(p['note']) ?? str(p['text']) ?? str(p['comment']);
      return text ? `${who} added a note: ${quoted(text)}` : `${who} added a note.`;
    }
    case 'attachment_added': {
      const mime = str(p['mime']) ?? '';
      return `${who} added a ${mime.startsWith('image/') || !mime ? 'photo' : 'document'}.`;
    }
    case 'case_owner_assigned':
      return p['after_missed_deadline'] === true
        ? 'A named person at the landlord took charge of the case. This was after a time limit had already passed.'
        : 'A named person at the landlord took charge of the case.';
    case 'deadline_breached': {
      const rule = str(p['rule_id']) ?? str(p['ruleId']);
      const d = str(p['description']);
      const step = rule || d ? plainStep(rule ?? '', d ?? '').staff : undefined;
      return step ? `A time limit passed without this being done: ${step.charAt(0).toLowerCase()}${step.slice(1)}.` : 'A time limit passed without the step being done.';
    }
    case 'complaint_linked': {
      const stage = COMPLAINT_STAGE_TEXT[String(p['stage'])] ?? String(p['stage']);
      const ref = str(p['reference']);
      return `A ${stage} complaint${ref ? ` (reference ${ref})` : ''} was linked to this case.`;
    }
    case 'tenant_linked':
      return 'The tenant joined the case online.';
    default:
      return undefined;
  }
}

function dutyOutcome(d: DutyRow): { text: string; missed: boolean } {
  switch (d.outcome) {
    case 'met':
      return { text: 'Done in time', missed: false };
    case 'missed':
    case 'missed_with_endeavours_evidence':
      return { text: d.doneAt ? 'Done, but late' : 'Not done in time', missed: true };
    case 'not_required':
      return { text: 'Not needed', missed: false };
    case 'open':
      return { text: 'Not due yet', missed: false };
  }
}

export function buildCaseHistory(input: CaseHistoryInput): CaseHistory {
  const summary: [string, string][] = [['Case reference', input.caseRef]];
  const address = (input.addressLines ?? []).map((l) => l.trim()).filter(Boolean);
  if (address.length > 0) summary.push(['Address', address.join(', ')]);
  summary.push(['Problem', input.hazardLabel]);
  summary.push(['Landlord first heard about it', ukDateTime(input.awarenessAt)]);
  summary.push(['Where things are now', input.caseState ? (STATUS_TEXT[input.caseState] ?? 'Open') : 'Open']);
  summary.push(['This document made on', ukDateTime(input.generatedAt)]);

  const warnings: string[] = [];
  if (!input.chainValid) {
    warnings.push('Warning: when this document was made, the automatic check found that the record may have been changed. Please contact HousingLedger before relying on it.');
  }
  for (const m of input.missingFiles) warnings.push(`This file could not be included in the pack: ${m.split('/').pop()}`);

  const dutyNotes = [
    'These time limits come from Awaab\'s Law, which sets how quickly social landlords in England must deal with dangerous problems in a home. "Working days" means Monday to Friday, not counting bank holidays.',
    'HousingLedger worked this out from the dates recorded on the case. If something was not done in time, the landlord may still be able to show they did everything they reasonably could. This document does not judge that.',
  ];
  if (input.duties.some((d) => d.needsLegalConfirmation)) dutyNotes.push('* This time limit is our reading of the law. It has not yet been checked by a lawyer.');

  const duties = input.duties.map((d): HistoryDutyRow => {
    const o = dutyOutcome(d);
    const step = plainStep(d.ruleId, d.duty);
    return {
      duty: `${step.staff}${d.needsLegalConfirmation ? ' *' : ''}`,
      allowed: step.timeAllowed,
      due: ukDateTime(d.dueAt),
      done: d.doneAt ? ukDateTime(d.doneAt) : '-',
      outcome: o.text,
      missed: o.missed,
    };
  });

  const fileBySeq = new Map<number, HistoryFile>();
  for (const f of input.files) if (f.addedAtSeq !== undefined) fileBySeq.set(f.addedAtSeq, f);
  const eventBySeq = new Map(input.events.map((e) => [e.seq, e]));

  const story: StoryEntry[] = [];
  const letters: { heading: string; inShort: string[]; lines: string[] }[] = [];
  for (const e of input.events) {
    const text = storySentence(e);
    if (text) {
      const file = e.event_type === 'attachment_added' ? fileBySeq.get(e.seq) : undefined;
      const full = ukDateTime(e.at);
      const [date, time] = full.includes(', ') ? full.split(', ') : [full, ''];
      story.push({ when: full, date: date!, time: time!, who: whoLabel(e), tone: toneOf(e), text, ...(file ? { fileName: file.name } : {}) });
    }
    if (e.event_type === 'summary_sent' || e.event_type === 'works_completed_notice') {
      const letter = typeof e.payload['summary'] === 'string' ? e.payload['summary'] : undefined;
      if (letter) {
        const given = str(e.payload['givenAt']) ?? e.at;
        letters.push({
          heading: `${e.event_type === 'summary_sent' ? 'Letter about what the landlord found' : 'Message saying the work was done'}, sent ${ukDateTime(given)}`,
          inShort: letterInShort(e),
          lines: letter.split(/\r?\n/),
        });
      }
    }
  }

  return {
    summary,
    warnings,
    dutyNotes,
    duties,
    story,
    letters,
    files: input.files.map((f): HistoryFileRow => {
      const by = f.addedAtSeq === undefined ? undefined : eventBySeq.get(f.addedAtSeq);
      return {
        name: f.name,
        added: f.addedAt ? ukDateTime(f.addedAt) : '-',
        kind: f.kind ?? (/\.(jpe?g|png|heic)$/i.test(f.name) ? 'photo' : 'document'),
        ...(by ? { addedBy: actorName(by).toLowerCase() } : {}),
      };
    }),
    missing: input.missingFiles.map((m) => m.split('/').pop() ?? m),
    glance: {
      done: duties.filter((d) => d.outcome === 'Done in time').length,
      late: duties.filter((d) => d.missed).length,
      open: duties.filter((d) => d.outcome === 'Not due yet').length,
      photos: input.files.filter((f) => (f.kind ?? 'photo') === 'photo').length,
      documents: input.files.filter((f) => f.kind === 'document').length,
    },
    about: [
      'Each step in this case was written down, with the date and time, as it happened. Once something is written down it cannot be changed or deleted. New steps can only be added.',
      'The download this document came in also has a folder called technical-proof. A lawyer or expert can use it to confirm nothing has been changed. You do not need it to read this document.',
    ],
  };
}
