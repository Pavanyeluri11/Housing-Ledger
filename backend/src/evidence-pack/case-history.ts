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
  readonly story: readonly { readonly when: string; readonly text: string }[];
  readonly letters: readonly { readonly heading: string; readonly inShort: readonly string[]; readonly lines: readonly string[] }[];
  readonly files: readonly { readonly name: string; readonly added: string }[];
  readonly missing: readonly string[];
  readonly about: readonly string[];
}

const STATUS_TEXT: Readonly<Record<string, string>> = {
  draft: 'Not sent yet.',
  reported: 'Reported. The landlord has not yet checked how serious it is.',
  triaged: 'Treated as a hazard. The landlord still has to investigate.',
  normal_repair: 'Being handled as a normal repair.',
  investigated: 'Investigated. The written summary for the tenant is due.',
  summary_sent: 'Written summary given. The repair work is under way.',
  made_safe: 'Made safe. Further work is still to come.',
  resolved: 'Marked as fixed. Waiting for the tenant to confirm.',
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
  emergency: 'an emergency hazard',
  significant: 'a significant hazard',
  not_significant: 'not significant (a normal repair)',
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
    lines.push('The landlord told the tenant that all the work needed had already been done, so a written summary was not needed.');
  } else {
    const c = (p['contents'] ?? {}) as Record<string, unknown>;
    if (c['hazardFound'] === true) {
      lines.push(c['hazardLevel'] === 'emergency' ? 'The investigation found an emergency hazard.' : 'The investigation found a significant hazard.');
    } else if (c['hazardFound'] === false) {
      lines.push('The investigation did not find a significant or emergency hazard.');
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
    if (c['noActionReason'] === true) lines.push('No further action was planned. The letter explains why.');
  }
  lines.push(`Given to the tenant${how ? ` ${how}` : ''} on ${ukDateTime(given)}.`);
  return lines;
}

function actorName(e: CaseEvent): string {
  if (e.actor_role === 'tenant') return 'The tenant';
  if (e.actor_role === 'system') return 'The system';
  return 'Staff';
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
      return `Staff recorded a report that came in by ${channel}.${aware ? ` The landlord became aware on ${ukDateTime(aware)}.` : ''}${desc ? ` Details: ${quoted(desc)}` : ''}`;
    }
    case 'classified': {
      const c = CLASSIFICATION_TEXT[String(p['classification'])];
      return c ? `Staff assessed the problem as ${c}.` : 'Staff assessed the problem.';
    }
    case 'reclassified': {
      const name = (c: unknown) => CLASSIFICATION_TEXT[String(c)] ?? String(c);
      const reason = str(p['reason']);
      return `Staff changed their assessment from ${name(p['from'])} to ${name(p['to'])}.${reason ? ` Reason: ${quoted(reason)}` : ''}`;
    }
    case 'investigation_logged': {
      const findings = str(p['findings']);
      return `Staff recorded that the investigation was done.${findings ? ` Findings: ${quoted(findings)}` : ''}`;
    }
    case 'summary_sent':
    case 'works_completed_notice': {
      const given = str(p['givenAt']);
      const how = GIVEN_METHOD_TEXT[String(p['method'] ?? '')];
      const when = given && given !== e.at ? ` It was given on ${ukDateTime(given)}.` : '';
      return e.event_type === 'summary_sent'
        ? `Staff gave the tenant a written summary${how ? ` ${how}` : ''}.${when} The letter is shown below.`
        : `Staff told the tenant that all the work was done, so no written summary was needed${how ? ` (given ${how})` : ''}.${when} The letter is shown below.`;
    }
    case 'made_safe':
      return 'Staff recorded that the home was made safe.';
    case 'alt_accommodation_offered':
      return 'The tenant was offered somewhere else to stay.';
    case 'further_works_done':
    case 'spw_completed':
      return 'Staff recorded that the repair work was finished.';
    case 'spw_begun':
      return 'Staff recorded that work to stop the problem coming back has started.';
    case 'spw_steps_taken':
      return 'Staff recorded the first steps towards the longer-term work.';
    case 'tenant_confirmed':
      return 'The tenant confirmed the problem is fixed.';
    case 'tenant_disputed': {
      const note = str(p['note']);
      return `The tenant said the problem is not fixed.${note ? ` They wrote: ${quoted(note)}` : ''}`;
    }
    case 'staff_responded': {
      const note = str(p['note']);
      return `Staff responded to the tenant's concern.${note ? ` ${quoted(note)}` : ''}`;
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
        ? 'A member of staff was put in charge of the case, after a legal deadline had been missed.'
        : 'A member of staff was put in charge of the case.';
    case 'deadline_breached': {
      const d = str(p['description']);
      return d ? `A legal deadline was missed: ${d}.` : 'A legal deadline was missed.';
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
      return { text: 'Met', missed: false };
    case 'missed':
    case 'missed_with_endeavours_evidence':
      return { text: d.doneAt ? 'Missed (done late)' : 'Missed', missed: true };
    case 'not_required':
      return { text: 'Not required', missed: false };
    case 'open':
      return { text: 'Still open', missed: false };
  }
}

export function buildCaseHistory(input: CaseHistoryInput): CaseHistory {
  const summary: [string, string][] = [['Case reference', input.caseRef]];
  const address = (input.addressLines ?? []).map((l) => l.trim()).filter(Boolean);
  if (address.length > 0) summary.push(['Address', address.join(', ')]);
  summary.push(['Problem reported', input.hazardLabel]);
  summary.push(['Landlord became aware', ukDateTime(input.awarenessAt)]);
  summary.push(['Where the case stands', input.caseState ? (STATUS_TEXT[input.caseState] ?? 'Open') : 'Open']);
  summary.push(['This summary prepared', ukDateTime(input.generatedAt)]);

  const warnings: string[] = [];
  if (!input.chainValid) {
    warnings.push('This record did not pass its automatic integrity check when the pack was made. Please contact HousingLedger support before relying on it.');
  }
  for (const m of input.missingFiles) warnings.push(`This file could not be included in the pack: ${m.split('/').pop()}`);

  const dutyNotes = [
    'Worked out automatically from the recorded steps, as at the date this summary was prepared.',
    'Where a duty is shown as missed, the landlord may still be able to show it took reasonable steps. This summary does not judge that.',
  ];
  if (input.duties.some((d) => d.needsLegalConfirmation)) dutyNotes.push('* Our reading of this duty still needs legal confirmation.');

  const duties = input.duties.map((d): HistoryDutyRow => {
    const o = dutyOutcome(d);
    return {
      duty: `${d.duty}${d.needsLegalConfirmation ? ' *' : ''}${d.sourceSection ? ` (section ${d.sourceSection})` : ''}`,
      due: ukDateTime(d.dueAt),
      done: d.doneAt ? ukDateTime(d.doneAt) : '-',
      outcome: o.text,
      missed: o.missed,
    };
  });

  const story: { when: string; text: string }[] = [];
  const letters: { heading: string; inShort: string[]; lines: string[] }[] = [];
  for (const e of input.events) {
    const text = storySentence(e);
    if (text) story.push({ when: ukDateTime(e.at), text });
    if (e.event_type === 'summary_sent' || e.event_type === 'works_completed_notice') {
      const letter = typeof e.payload['summary'] === 'string' ? e.payload['summary'] : undefined;
      if (letter) {
        const given = str(e.payload['givenAt']) ?? e.at;
        letters.push({
          heading: `${e.event_type === 'summary_sent' ? 'Written summary' : 'Notice that the work was done'}, given ${ukDateTime(given)}`,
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
    files: input.files.map((f) => ({ name: f.name, added: f.addedAt ? ukDateTime(f.addedAt) : '-' })),
    missing: input.missingFiles.map((m) => m.split('/').pop() ?? m),
    about: [
      'Every step in this case was recorded with its date and time when it happened. Once recorded, an entry cannot be edited or deleted afterwards. It can only be added to.',
      'The folder called technical-proof, in the same download as this document, lets a lawyer or other expert confirm that nothing has been changed since. You do not need it to read this summary.',
    ],
  };
}
