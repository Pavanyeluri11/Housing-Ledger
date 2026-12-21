/**
 * Europe/London timezone helpers.
 *
 * All conversions use `Intl.DateTimeFormat` with `timeZone: 'Europe/London'`,
 * which correctly resolves BST/GMT for any instant using the ICU tz database
 * bundled with Node — no hardcoded DST transition dates, no third-party
 * timezone library.
 *
 * Two distinct operations are needed and must not be confused:
 *   1. UTC instant -> Europe/London calendar date (for "which day did this
 *      happen, locally" — e.g. to find the start of a working-day clock).
 *   2. Europe/London wall-clock date+time -> UTC instant (for "store/display
 *      the deadline that falls at 23:59:59 local time on this date").
 */

const LONDON_PARTS_FORMAT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

export interface DateParts {
  readonly year: number;
  readonly month: number; // 1-12
  readonly day: number;
}

export interface DateTimeParts extends DateParts {
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

function partsOf(date: Date): DateTimeParts {
  const parts = LONDON_PARTS_FORMAT.formatToParts(date);
  const map: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== 'literal') map[part.type] = part.value;
  }
  return {
    year: Number(map['year']),
    month: Number(map['month']),
    day: Number(map['day']),
    hour: Number(map['hour']),
    minute: Number(map['minute']),
    second: Number(map['second']),
  };
}

/** The Europe/London calendar date (year/month/day) a UTC instant falls on. */
export function toLondonDate(utcInstant: Date): DateParts {
  const { year, month, day } = partsOf(utcInstant);
  return { year, month, day };
}

/** Formats date parts as an ISO calendar date string, e.g. "2026-11-13". */
export function dateToIsoDate(parts: DateParts): string {
  const y = String(parts.year).padStart(4, '0');
  const m = String(parts.month).padStart(2, '0');
  const d = String(parts.day).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Parses an ISO calendar date string ("2026-11-13") into date parts. */
export function isoDateToParts(isoDate: string): DateParts {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) throw new Error(`invalid ISO date: ${isoDate}`);
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

/**
 * The UTC offset (in minutes) Europe/London is observing at the given UTC
 * instant — +60 during BST, 0 during GMT. Found by formatting the instant in
 * London time and re-reading those wall-clock numbers as if they were UTC;
 * the difference from the real UTC instant is exactly the offset. This is
 * the standard offset-discovery technique and needs no transition-date table.
 */
function londonOffsetMinutesAt(utcInstant: Date): number {
  const { year, month, day, hour, minute, second } = partsOf(utcInstant);
  const asIfUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  return Math.round((asIfUtc - utcInstant.getTime()) / 60_000);
}

/**
 * Converts a Europe/London wall-clock date+time into the UTC instant it
 * represents, correctly handling BST/GMT.
 *
 * Uses one round of fixed-point iteration on the offset: format a first
 * guess, read the offset that guess resolves to, and correct for it. One
 * iteration is sufficient because the London UTC offset only ever takes two
 * values (0 or 60 minutes) and the guess starts within 60 minutes of the
 * truth, so a single correction converges exactly — except inside the ~1
 * hour "spring forward" gap (clocks jump 01:00->02:00 GMT->BST) where that
 * wall-clock time does not exist at all. Deadlines in this system are always
 * stamped at 23:59:59 or computed by adding whole hours/days to a real
 * instant, so that non-existent-time gap is never hit in practice; it is
 * called out here rather than silently mishandled.
 */
export function londonWallClockToUtc(wallClock: DateTimeParts): Date {
  const naiveUtc = Date.UTC(
    wallClock.year,
    wallClock.month - 1,
    wallClock.day,
    wallClock.hour,
    wallClock.minute,
    wallClock.second,
  );
  const firstGuess = new Date(naiveUtc);
  const offsetMinutes = londonOffsetMinutesAt(firstGuess);
  return new Date(naiveUtc - offsetMinutes * 60_000);
}

/** The UTC instant at which 23:59:59.000 falls, Europe/London local time, on the given calendar date. */
export function londonEndOfDayUtc(date: DateParts): Date {
  return londonWallClockToUtc({ ...date, hour: 23, minute: 59, second: 59 });
}
