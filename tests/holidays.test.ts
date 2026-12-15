import { describe, it, expect } from 'vitest';
import {
  easter,
  mothersDay,
  fathersDay,
  memorialDay,
  holidayDate,
  holidayKeyFromName,
  nextHolidayIso,
  nextMonthDayIso,
  annotateEventDate,
} from '../src/holidays.js';

const md = (month: number, day: number) => ({ month, day });

describe('computed civil holidays', () => {
  it('Easter (Gregorian computus)', () => {
    expect(easter(2026)).toEqual(md(4, 5));
    expect(easter(2027)).toEqual(md(3, 28));
    expect(easter(2028)).toEqual(md(4, 16));
  });
  it("Mother's Day — 2nd Sunday of May", () => {
    expect(mothersDay(2026)).toEqual(md(5, 10));
    expect(mothersDay(2027)).toEqual(md(5, 9));
    expect(mothersDay(2028)).toEqual(md(5, 14));
  });
  it("Father's Day — 3rd Sunday of June", () => {
    expect(fathersDay(2026)).toEqual(md(6, 21));
    expect(fathersDay(2027)).toEqual(md(6, 20));
    expect(fathersDay(2028)).toEqual(md(6, 18));
  });
  it('Memorial Day — last Monday of May', () => {
    expect(memorialDay(2026)).toEqual(md(5, 25));
    expect(memorialDay(2027)).toEqual(md(5, 31));
    expect(memorialDay(2028)).toEqual(md(5, 29));
  });
});

describe('lunisolar table', () => {
  it('has the known 2026–2028 dates', () => {
    expect(holidayDate('hanukkah', 2026)).toEqual(md(12, 4));
    expect(holidayDate('hanukkah', 2027)).toEqual(md(12, 24));
    expect(holidayDate('hanukkah', 2028)).toEqual(md(12, 12));
    expect(holidayDate('lunar_new_year', 2026)).toEqual(md(2, 17));
    expect(holidayDate('lunar_new_year', 2027)).toEqual(md(2, 6));
    expect(holidayDate('lunar_new_year', 2028)).toEqual(md(1, 26));
    expect(holidayDate('eid', 2026)).toEqual(md(3, 20));
    expect(holidayDate('eid', 2027)).toEqual(md(3, 9));
    expect(holidayDate('eid', 2028)).toEqual(md(2, 26));
    expect(holidayDate('diwali', 2026)).toEqual(md(11, 8));
    expect(holidayDate('diwali', 2027)).toEqual(md(10, 29));
    expect(holidayDate('diwali', 2028)).toEqual(md(10, 17));
  });
  it('returns undefined outside the table', () => {
    expect(holidayDate('diwali', 2031)).toBeUndefined();
  });
});

describe('holidayKeyFromName', () => {
  it('maps Ink names to keys', () => {
    expect(holidayKeyFromName('Easter')).toBe('easter');
    expect(holidayKeyFromName("Mother's Day")).toBe('mothers_day');
    expect(holidayKeyFromName('Lunar New Year')).toBe('lunar_new_year');
    expect(holidayKeyFromName('Eid')).toBe('eid');
    expect(holidayKeyFromName('Eid & Ramadan')).toBe('eid');
    expect(holidayKeyFromName('Diwali')).toBe('diwali');
  });
  it('is undefined for non-holidays', () => {
    expect(holidayKeyFromName('Birthday')).toBeUndefined();
    expect(holidayKeyFromName('Anniversary')).toBeUndefined();
  });
});

describe('next-occurrence helpers', () => {
  it('rolls to next year once this year has passed', () => {
    // 2026-12-14: Easter 2026 (04-05) has passed, so the next is Easter 2027.
    expect(nextHolidayIso('easter', '2026-12-14')).toBe('2027-03-28');
    // Hanukkah 2026 (12-04) has also passed on 12-14 → next is 2027-12-24.
    expect(nextHolidayIso('hanukkah', '2026-12-14')).toBe('2027-12-24');
  });
  it('keeps this year when the date is still ahead', () => {
    expect(nextHolidayIso('easter', '2026-01-01')).toBe('2026-04-05');
  });
  it('fixed month/day next occurrence', () => {
    expect(nextMonthDayIso(12, 25, '2026-12-14')).toBe('2026-12-25');
    expect(nextMonthDayIso(1, 1, '2026-12-14')).toBe('2027-01-01');
  });
  it('puts February 29 on the 28th in a year without one', () => {
    expect(nextMonthDayIso(2, 29, '2026-12-14')).toBe('2027-02-28');
    expect(nextMonthDayIso(2, 29, '2027-02-28')).toBe('2027-02-28');
    expect(nextMonthDayIso(2, 29, '2027-03-01')).toBe('2028-02-29');
  });
});

describe('annotateEventDate', () => {
  it("flags Ink's stale 2027-everywhere dates as suspect", () => {
    // Easter: Ink says 3/28 (its 2027 value); the next one is 2026-04-05.
    expect(annotateEventDate('Easter', 3, 28, '2026-02-01')).toEqual({
      next_date: '2026-04-05',
      date_source: 'computed',
      ink_date_suspect: true,
    });
  });
  it("does not flag Ink's date when it is right for the next occurrence", () => {
    expect(annotateEventDate('Easter', 3, 28, '2026-12-14')).toEqual({
      next_date: '2027-03-28',
      date_source: 'computed',
      ink_date_suspect: false,
    });
  });
  it('does not take another word for a holiday', () => {
    expect(annotateEventDate('Eastern Orthodox Christmas', 1, 7, '2026-12-14')).toEqual({ next_date: '2027-01-07', date_source: 'ink' });
  });
  it('does not flag a fixed holiday Ink gets right', () => {
    // Christmas is not a computed key; falls back to Ink's own 12/25.
    expect(annotateEventDate('Christmas', 12, 25, '2026-12-14')).toEqual({
      next_date: '2026-12-25',
      date_source: 'ink',
    });
  });
  it('gives a dateless personal type no date', () => {
    expect(annotateEventDate('Birthday', 0, 0, '2026-12-14')).toEqual({});
  });
  it('is not suspect when Ink matches the computed date (e.g. during 2027)', () => {
    const a = annotateEventDate('Easter', 3, 28, '2027-01-01');
    expect(a.next_date).toBe('2027-03-28');
    expect(a.ink_date_suspect).toBe(false);
  });
});
