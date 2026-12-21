/**
 * Bank holiday lookup and working-day arithmetic for England & Wales.
 *
 * PRD section 6: "A working day is Monday to Friday, excluding England and
 * Wales bank holidays. Load these from https://www.gov.uk/bank-holidays.json,
 * cache them, and keep a checked-in fallback copy." This module implements
 * the pure arithmetic against a `HolidaySet`; `holiday-source.ts` (not pure —
 * does network/SSM I/O) is responsible for producing a `HolidaySet` from the
 * live feed, the cache, or this checked-in fallback, in that preference order.
 */

import fallbackData from './bank-holidays-fallback.json' with { type: 'json' };
import { dateToIsoDate, type DateParts } from './london-time.js';

export interface HolidaySet {
  /** ISO calendar dates ("2026-12-25") that are bank holidays. */
  readonly dates: ReadonlySet<string>;
  readonly source: 'live' | 'cached' | 'fallback';
}

export function holidaySetFromGovUkJson(json: {
  division: string;
  events: ReadonlyArray<{ date: string }>;
}, source: HolidaySet['source']): HolidaySet {
  return {
    dates: new Set(json.events.map((e) => e.date)),
    source,
  };
}

/** The checked-in fallback, loaded synchronously — used when no live/cached data is available. */
export function loadFallbackHolidaySet(): HolidaySet {
  return holidaySetFromGovUkJson(fallbackData, 'fallback');
}

function isWeekend(date: DateParts): boolean {
  // Date.UTC with any time-of-day of noon avoids any DST-edge ambiguity when
  // deriving the day-of-week; we only need the weekday, not a real instant.
  const dow = new Date(Date.UTC(date.year, date.month - 1, date.day, 12)).getUTCDay();
  return dow === 0 || dow === 6; // Sunday=0, Saturday=6
}

export function isBankHoliday(date: DateParts, holidays: HolidaySet): boolean {
  return holidays.dates.has(dateToIsoDate(date));
}

/** True if `date` is a working day: not a weekend, not an England & Wales bank holiday. */
export function isWorkingDay(date: DateParts, holidays: HolidaySet): boolean {
  return !isWeekend(date) && !isBankHoliday(date, holidays);
}

function addCalendarDays(date: DateParts, days: number): DateParts {
  const d = new Date(Date.UTC(date.year, date.month - 1, date.day, 12));
  d.setUTCDate(d.getUTCDate() + days);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

/**
 * The next working day strictly after `date` (never returns `date` itself,
 * even if `date` is already a working day) — this is the PRD's "counting
 * starts on the next working day after awareness" rule (section 6).
 */
export function nextWorkingDayAfter(date: DateParts, holidays: HolidaySet): DateParts {
  let candidate = addCalendarDays(date, 1);
  while (!isWorkingDay(candidate, holidays)) {
    candidate = addCalendarDays(candidate, 1);
  }
  return candidate;
}

/**
 * Adds `workingDays` working days to `startDate`, where `startDate` is
 * assumed to ALREADY be a working day (the caller — typically
 * `nextWorkingDayAfter` — is responsible for that). Adding 1 working day to
 * a working day lands on the next working day; this is "counting" N working
 * days forward, landing ON the Nth one (inclusive of the day you land on,
 * exclusive of the start date itself) — matching PRD AC-01 and AC-05 exactly.
 */
export function addWorkingDays(startDate: DateParts, workingDays: number): DateParts {
  if (workingDays < 0) throw new Error('workingDays must be >= 0');
  let current = startDate;
  for (let i = 0; i < workingDays; i++) {
    current = addCalendarDays(current, 1);
    while (isWeekend(current)) {
      current = addCalendarDays(current, 1);
    }
  }
  return current;
}

/**
 * Same as {@link addWorkingDays} but also skips bank holidays — the real
 * working-day advance used everywhere except the weekend-only internal step
 * above. Split into two functions so `addWorkingDays`'s loop body logic is
 * simple to reason about; this wrapper is what callers should actually use.
 */
export function addWorkingDaysSkippingHolidays(
  startDate: DateParts,
  workingDays: number,
  holidays: HolidaySet,
): DateParts {
  if (workingDays < 0) throw new Error('workingDays must be >= 0');
  let current = startDate;
  let remaining = workingDays;
  while (remaining > 0) {
    current = addCalendarDays(current, 1);
    if (isWorkingDay(current, holidays)) {
      remaining -= 1;
    }
  }
  return current;
}
