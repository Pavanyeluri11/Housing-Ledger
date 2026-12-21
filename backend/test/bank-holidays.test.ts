import { describe, it, expect } from 'vitest';
import {
  isWorkingDay,
  isBankHoliday,
  nextWorkingDayAfter,
  addWorkingDaysSkippingHolidays,
  loadFallbackHolidaySet,
} from '../src/clock/bank-holidays.js';

const holidays = loadFallbackHolidaySet();

describe('bank-holidays (fallback dataset)', () => {
  it('loads the fallback with source "fallback"', () => {
    expect(holidays.source).toBe('fallback');
    expect(holidays.dates.size).toBeGreaterThan(0);
  });

  it('identifies known England & Wales bank holidays from the fallback data', () => {
    expect(isBankHoliday({ year: 2026, month: 12, day: 25 }, holidays)).toBe(true); // Christmas Day
    expect(isBankHoliday({ year: 2026, month: 4, day: 3 }, holidays)).toBe(true); // Good Friday 2026
    expect(isBankHoliday({ year: 2026, month: 1, day: 1 }, holidays)).toBe(true); // New Year's Day
  });

  it('does not misidentify an ordinary day as a bank holiday', () => {
    expect(isBankHoliday({ year: 2026, month: 11, day: 13 }, holidays)).toBe(false);
  });

  describe('isWorkingDay', () => {
    it('a weekday that is not a bank holiday is a working day', () => {
      // 2026-11-13 is a Friday, not a bank holiday.
      expect(isWorkingDay({ year: 2026, month: 11, day: 13 }, holidays)).toBe(true);
    });
    it('Saturday is not a working day', () => {
      // 2026-11-14 is a Saturday.
      expect(isWorkingDay({ year: 2026, month: 11, day: 14 }, holidays)).toBe(false);
    });
    it('Sunday is not a working day', () => {
      expect(isWorkingDay({ year: 2026, month: 11, day: 15 }, holidays)).toBe(false);
    });
    it('a bank holiday weekday is not a working day', () => {
      expect(isWorkingDay({ year: 2026, month: 12, day: 25 }, holidays)).toBe(false); // Christmas Day 2026, a Friday
    });
  });

  describe('nextWorkingDayAfter', () => {
    it('AC-02: Friday before a bank-holiday Monday — counting starts Tuesday', () => {
      // "Report submitted Friday 18:00 before a bank holiday Monday.
      // Counting starts Tuesday; the deadline skips the holiday." Fixture:
      // Easter 2026 — Good Friday 2026-04-03 and Easter Monday 2026-04-06
      // are BOTH real bank holidays in the fallback dataset (confirmed
      // against the data directly, not assumed), bracketing the weekend.
      // Starting from the last working Thursday before that block,
      // 2026-04-02, the next working day must skip Good Friday, the
      // weekend, AND Easter Monday, landing on Tuesday 2026-04-07.
      const thursday = { year: 2026, month: 4, day: 2 };
      expect(isBankHoliday({ year: 2026, month: 4, day: 3 }, holidays)).toBe(true); // sanity: Good Friday really is a holiday
      expect(isBankHoliday({ year: 2026, month: 4, day: 6 }, holidays)).toBe(true); // sanity: Easter Monday really is a holiday
      const next = nextWorkingDayAfter(thursday, holidays);
      expect(next).toEqual({ year: 2026, month: 4, day: 7 }); // Tuesday
    });

    it('AC-03: report submitted on a Sunday — counting starts Monday', () => {
      const sunday = { year: 2026, month: 11, day: 15 };
      const next = nextWorkingDayAfter(sunday, holidays);
      expect(next).toEqual({ year: 2026, month: 11, day: 16 }); // Monday
    });

    it('never returns the input date itself, even if it is already a working day', () => {
      const wednesday = { year: 2026, month: 11, day: 11 };
      expect(isWorkingDay(wednesday, holidays)).toBe(true);
      const next = nextWorkingDayAfter(wednesday, holidays);
      expect(next).not.toEqual(wednesday);
      expect(next).toEqual({ year: 2026, month: 11, day: 12 }); // Thursday
    });

    it('skips a holiday that directly follows a weekend', () => {
      // New Year's Day 2028 falls on a Saturday observed with a substitute
      // bank holiday Monday 2028-01-03. Starting from Friday 2027-12-31.
      const next = nextWorkingDayAfter({ year: 2027, month: 12, day: 31 }, holidays);
      expect(next).toEqual({ year: 2028, month: 1, day: 4 }); // Tuesday, after the Mon substitute holiday
    });
  });

  describe('addWorkingDaysSkippingHolidays', () => {
    it('AC-01: 10 working days from a Tuesday with no bank holidays in between', () => {
      // "Damp report submitted Monday 10:00, no bank holidays. Investigation
      // due 23:59:59 on the Monday two weeks later." Awareness Monday
      // 2026-11-09 -> next working day Tuesday 2026-11-10 (day 1) -> +9 more
      // working days = day 10, landing on the Monday two weeks after the
      // original Monday.
      const startDay1 = { year: 2026, month: 11, day: 10 }; // Tuesday, already "day 1"
      const day10 = addWorkingDaysSkippingHolidays(startDay1, 9, holidays);
      expect(day10).toEqual({ year: 2026, month: 11, day: 23 }); // Monday, two weeks after 2026-11-09
    });

    it('AC-05: 3 working days from a Wednesday lands on the following Monday', () => {
      // "Investigation concluded on a Wednesday. Summary due Monday (3
      // working days later)." Wednesday 2026-11-11 -> day1 Thu 11-12, +2 =
      // day3 Monday 11-16.
      const day1 = { year: 2026, month: 11, day: 12 }; // Thursday, "day 1"
      const day3 = addWorkingDaysSkippingHolidays(day1, 2, holidays);
      expect(day3).toEqual({ year: 2026, month: 11, day: 16 }); // Monday
    });

    it('AC-05: 5 working days from the same Wednesday lands on the Wednesday after next', () => {
      // "make-safe due the following Wednesday (5 working days later)"
      const day1 = { year: 2026, month: 11, day: 12 }; // Thursday, "day 1"
      const day5 = addWorkingDaysSkippingHolidays(day1, 4, holidays);
      expect(day5).toEqual({ year: 2026, month: 11, day: 18 }); // Wednesday
    });

    it('skips a bank holiday that falls inside the counted window', () => {
      // Starting the Tuesday before Christmas week 2026: Tue 2026-12-22 is
      // day 1. Day 2 would naively be Wed 12-23, day 3 Thu 12-24, but Fri
      // 12-25 (Christmas) and the following Mon 12-28 (substitute Boxing
      // Day) must both be skipped.
      const day1 = { year: 2026, month: 12, day: 22 }; // Tuesday
      const day5 = addWorkingDaysSkippingHolidays(day1, 4, holidays);
      // Tue22(d1) Wed23(d2) Thu24(d3) [Fri25 skip] [Sat/Sun skip] [Mon28 skip] Tue29(d4) Wed30(d5)
      expect(day5).toEqual({ year: 2026, month: 12, day: 30 });
    });

    it('rejects a negative working-day count', () => {
      expect(() => addWorkingDaysSkippingHolidays({ year: 2026, month: 1, day: 1 }, -1, holidays)).toThrow();
    });

    it('adding zero working days returns the start date unchanged', () => {
      const start = { year: 2026, month: 11, day: 10 };
      expect(addWorkingDaysSkippingHolidays(start, 0, holidays)).toEqual(start);
    });
  });
});
