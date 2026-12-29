/**
 * HL-005: checks for recording the written summary (`summary_sent`) and the
 * "no summary needed, all works completed" notice (`works_completed_notice`).
 * Pure: no AWS, `now` passed in.
 *
 * Sources ([G1] = MHCLG Awaab's Law Phase 2 guidance for social landlords):
 *  - 7.1: required contents (checked by written-summary-template.ts).
 *  - 7.3: "The timeframe of 3 working days is for the summary to be given by
 *    the landlord not received by the tenant. Landlords are encouraged to
 *    keep a record of when the written summary was given." The five methods
 *    are in person, by post, by email, by text message, left at their home.
 *  - 7 (intro): no summary is needed if "all required works (both to make
 *    the home safe and prevent the problem recurring) are completed ...
 *    before the end of the 3 working day period", but the landlord "must
 *    still inform the tenant that the work has been completed".
 *  - 7 (intro): "Where multiple investigations are required for one issue,
 *    a social landlord must usually issue a written summary after each
 *    investigation."
 */
import type { HolidaySet } from '../clock/bank-holidays.js';
import { addWorkingDaysSkippingHolidays, nextWorkingDayAfter } from '../clock/bank-holidays.js';
import { londonEndOfDayUtc, toLondonDate } from '../clock/london-time.js';
import { isLoggedLate } from './staff-report.js';
import type { CaseEvent, CaseEventType } from './types.js';

export const GIVEN_METHODS = ['email', 'post', 'in_person', 'text', 'left_at_home'] as const;
export type GivenMethod = (typeof GIVEN_METHODS)[number];

export const GIVEN_REASON_MIN_LENGTH = 10;
export const MAX_NOTICE_CHARS = 3000;

type Ev = Pick<CaseEvent, 'seq' | 'event_type' | 'at' | 'payload'>;

export interface GivenRecord {
  readonly givenAt: string;
  readonly givenAtReason?: string;
  readonly method: GivenMethod;
  /** Who gave it: the signed-in staff user's id (`givenBy` = actor), unless they record a role. Never a name or email. */
  readonly loggedLate: boolean;
}

export type Check<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly message: string };

/** `givenAt` / `method` / reason, shared by both events. */
export function checkGiven(payload: Readonly<Record<string, unknown>>, ctx: { now: Date; holidays: HolidaySet; notBefore?: string }): Check<GivenRecord> {
  const method = payload['method'];
  if (!(GIVEN_METHODS as readonly string[]).includes(String(method))) {
    return { ok: false, message: `method must be one of: ${GIVEN_METHODS.join(', ')}` };
  }
  const raw = payload['givenAt'];
  const givenAt = raw === undefined ? ctx.now.toISOString() : raw;
  if (typeof givenAt !== 'string' || Number.isNaN(Date.parse(givenAt)) || !/(Z|[+-]\d{2}:\d{2})$/.test(givenAt)) {
    return { ok: false, message: 'givenAt must be an ISO date-time with a time zone' };
  }
  const given = new Date(givenAt);
  if (given.getTime() > ctx.now.getTime() + 2 * 60_000) return { ok: false, message: 'givenAt cannot be in the future' };
  if (ctx.notBefore && given.getTime() < Date.parse(ctx.notBefore)) {
    return { ok: false, message: 'givenAt cannot be before the investigation concluded' };
  }
  const reasonRaw = payload['givenAtReason'];
  const reason = typeof reasonRaw === 'string' ? reasonRaw.trim().slice(0, 1000) : '';
  const loggedLate = isLoggedLate(given, ctx.now, ctx.holidays);
  if (loggedLate && reason.length < GIVEN_REASON_MIN_LENGTH) {
    return { ok: false, message: `givenAtReason (at least ${GIVEN_REASON_MIN_LENGTH} characters) is required when it was given more than 1 working day before it is recorded` };
  }
  return {
    ok: true,
    value: { givenAt: given.toISOString(), ...(reason ? { givenAtReason: reason } : {}), method: method as GivenMethod, loggedLate },
  };
}

/** The investigation a summary or notice is for: the latest one with no summary or notice yet. */
export function openInvestigation(events: readonly Ev[]): Ev | undefined {
  const sorted = [...events].sort((a, b) => a.seq - b.seq);
  const investigations = sorted.filter((e) => e.event_type === 'investigation_logged');
  const handled = new Set(
    sorted
      .filter((e) => e.event_type === 'summary_sent' || e.event_type === 'works_completed_notice')
      .map((e) => (typeof e.payload['investigationSeq'] === 'number' ? (e.payload['investigationSeq'] as number) : undefined))
      .filter((s): s is number => s !== undefined),
  );
  // Old summaries without investigationSeq count against the investigation they followed.
  for (const e of sorted.filter((x) => (x.event_type === 'summary_sent' || x.event_type === 'works_completed_notice') && typeof x.payload['investigationSeq'] !== 'number')) {
    const before = investigations.filter((i) => i.seq < e.seq).pop();
    if (before) handled.add(before.seq);
  }
  return [...investigations].reverse().find((i) => !handled.has(i.seq));
}

/** End of the 3rd working day after the investigation concluded ([G1] 7: day 1 is the day after). */
export function summaryWindowEnd(investigationAt: string, holidays: HolidaySet): Date {
  const first = nextWorkingDayAfter(toLondonDate(new Date(investigationAt)), holidays);
  return londonEndOfDayUtc(addWorkingDaysSkippingHolidays(first, 2, holidays));
}

const SAFETY_WORK_DONE: readonly CaseEventType[] = ['made_safe'];
const PREVENTATIVE_WORK_DONE: readonly CaseEventType[] = ['spw_completed', 'further_works_done'];

export interface WorksCompletedCheck {
  readonly investigationSeq: number;
  readonly safetyWorkAt: string;
  readonly preventativeWorkAt: string;
  readonly windowEndsAt: string;
}

/**
 * `works_completed_notice` is allowed only if relevant safety work AND
 * supplementary preventative work were both recorded as complete after the
 * investigation and before the end of its 3-working-day window. Works
 * recorded as completed count at the time they were logged.
 */
export function checkWorksCompleted(events: readonly Ev[], investigation: Ev, holidays: HolidaySet): Check<WorksCompletedCheck> {
  const windowEnd = summaryWindowEnd(investigation.at, holidays);
  const after = events.filter((e) => e.seq > investigation.seq);
  const within = (types: readonly CaseEventType[]) =>
    after.find((e) => types.includes(e.event_type) && Date.parse(e.at) <= windowEnd.getTime());
  const safety = within(SAFETY_WORK_DONE);
  const preventative = within(PREVENTATIVE_WORK_DONE);
  const missing: string[] = [];
  if (!safety) missing.push('relevant safety work (record "made safe")');
  if (!preventative) missing.push('supplementary preventative work (record "preventative work completed")');
  if (missing.length > 0) {
    return {
      ok: false,
      message: `A written summary is still required: not all works were recorded as complete within 3 working days of the investigation (by ${windowEnd.toISOString()}). Missing: ${missing.join('; ')}.`,
    };
  }
  return { ok: true, value: { investigationSeq: investigation.seq, safetyWorkAt: safety!.at, preventativeWorkAt: preventative!.at, windowEndsAt: windowEnd.toISOString() } };
}
