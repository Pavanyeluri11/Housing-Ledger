import { describe, it, expect } from 'vitest';
import { londonWallClockToUtc, londonEndOfDayUtc, toLondonDate, dateToIsoDate, isoDateToParts } from '../src/clock/london-time.js';

describe('london-time', () => {
  it('converts a GMT (winter) wall-clock time to UTC with zero offset', () => {
    // 13 Nov 2026 is GMT (BST ended in late October 2026).
    const utc = londonWallClockToUtc({ year: 2026, month: 11, day: 13, hour: 9, minute: 0, second: 0 });
    expect(utc.toISOString()).toBe('2026-11-13T09:00:00.000Z');
  });

  it('converts a BST (summer) wall-clock time to UTC with a -1 hour offset', () => {
    // 15 June 2026 is BST (UTC+1): 23:59:59 local = 22:59:59 UTC.
    const utc = londonWallClockToUtc({ year: 2026, month: 6, day: 15, hour: 23, minute: 59, second: 59 });
    expect(utc.toISOString()).toBe('2026-06-15T22:59:59.000Z');
  });

  it('londonEndOfDayUtc resolves 23:59:59 local correctly across the GMT/BST boundary', () => {
    // 2026-03-29 is the last day of GMT before BST starts (clocks go forward
    // 2026-03-29 01:00 GMT); 23:59:59 that evening is already BST.
    const end = londonEndOfDayUtc({ year: 2026, month: 3, day: 29 });
    expect(end.toISOString()).toBe('2026-03-29T22:59:59.000Z');
  });

  it('londonEndOfDayUtc resolves correctly on a pure winter date', () => {
    const end = londonEndOfDayUtc({ year: 2026, month: 12, day: 25 });
    expect(end.toISOString()).toBe('2026-12-25T23:59:59.000Z');
  });

  it('toLondonDate reads back the correct calendar date for a UTC instant near midnight BST', () => {
    // 2026-07-01 00:30 BST = 2026-06-30 23:30 UTC. The LONDON calendar date
    // must read as 2026-07-01, even though the UTC date is still 2026-06-30 —
    // this is exactly the kind of boundary bug that justifies using Intl
    // rather than naive UTC date math anywhere clock logic touches "today".
    const utcInstant = new Date('2026-06-30T23:30:00.000Z');
    expect(dateToIsoDate(toLondonDate(utcInstant))).toBe('2026-07-01');
  });

  it('toLondonDate/isoDateToParts round-trip', () => {
    const parts = isoDateToParts('2026-11-13');
    expect(parts).toEqual({ year: 2026, month: 11, day: 13 });
    expect(dateToIsoDate(parts)).toBe('2026-11-13');
  });
});
