// Correct dates for the holidays Ink tags cards with. Ink's own event_type/list
// hardcodes a single stale value per holiday — every one of them is the 2027
// occurrence (Easter 3/28, Mother's 5/9, Father's 6/20, Memorial 5/31,
// Hanukkah 12/24, Lunar New Year 2/6, Eid 3/9, Diwali 10/29), so in any other
// year they are wrong. We compute the movable civil holidays ourselves and keep
// a small checked-in table for the lunisolar ones, then expose the next
// occurrence from a given "today".
//
// All dates are civil Gregorian dates in the holiday's own locale; a month is
// 1-based. ISO strings are compared lexicographically, which is correct for
// zero-padded yyyy-mm-dd.

export interface MonthDay {
  /** 1-based month (1 = January). */
  month: number;
  day: number;
}

export type HolidayKey =
  | 'easter'
  | 'mothers_day'
  | 'fathers_day'
  | 'memorial_day'
  | 'hanukkah'
  | 'lunar_new_year'
  | 'eid'
  | 'diwali';

/** Gregorian Easter (the Anonymous Gregorian / Meeus–Jones–Butcher algorithm). */
export function easter(year: number): MonthDay {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return { month, day };
}

// Day-of-week of a Gregorian date, 0 = Sunday. Uses UTC so it never depends on
// the host timezone.
function weekday(year: number, month1: number, day: number): number {
  return new Date(Date.UTC(year, month1 - 1, day)).getUTCDay();
}

/** The day-of-month of the Nth given weekday (0=Sun) in a month. */
function nthWeekday(year: number, month1: number, targetDow: number, n: number): number {
  const firstDow = weekday(year, month1, 1);
  const offset = (targetDow - firstDow + 7) % 7;
  return 1 + offset + (n - 1) * 7;
}

/** The day-of-month of the LAST given weekday (0=Sun) in a month. */
function lastWeekday(year: number, month1: number, targetDow: number): number {
  const daysInMonth = new Date(Date.UTC(year, month1, 0)).getUTCDate();
  const lastDow = weekday(year, month1, daysInMonth);
  return daysInMonth - ((lastDow - targetDow + 7) % 7);
}

/** US Mother's Day — the 2nd Sunday of May. */
export function mothersDay(year: number): MonthDay {
  return { month: 5, day: nthWeekday(year, 5, 0, 2) };
}

/** US Father's Day — the 3rd Sunday of June. */
export function fathersDay(year: number): MonthDay {
  return { month: 6, day: nthWeekday(year, 6, 0, 3) };
}

/** US Memorial Day — the last Monday of May. */
export function memorialDay(year: number): MonthDay {
  return { month: 5, day: lastWeekday(year, 5, 1) };
}

// Lunisolar / moon-sighting holidays, 2026–2030, as [month, day] of the first
// (Hanukkah: first night) or main (Diwali: Lakshmi Puja) day. Sources, checked
// 2026-12-14:
//   Hanukkah — Chabad.org "When Is Hanukkah 2026–2030" (first night).
//   Lunar New Year — travelchinaguide.com / usemooncal.com.
//   Eid al-Fitr — qppstudio.net (calculated 1 Shawwal; a moon sighting may move
//     it ±1 day).
//   Diwali — drikpanchang.com / farmersalmanac.com (Lakshmi Puja; the US
//     observance can be a day earlier than India in some years, e.g. 2030).
const LUNISOLAR: Record<'hanukkah' | 'lunar_new_year' | 'eid' | 'diwali', Record<number, MonthDay>> = {
  hanukkah: {
    2026: { month: 12, day: 4 },
    2027: { month: 12, day: 24 },
    2028: { month: 12, day: 12 },
    2029: { month: 12, day: 1 },
    2030: { month: 12, day: 20 },
  },
  lunar_new_year: {
    2026: { month: 2, day: 17 },
    2027: { month: 2, day: 6 },
    2028: { month: 1, day: 26 },
    2029: { month: 2, day: 13 },
    2030: { month: 2, day: 3 },
  },
  eid: {
    2026: { month: 3, day: 20 },
    2027: { month: 3, day: 9 },
    2028: { month: 2, day: 26 },
    2029: { month: 2, day: 14 },
    2030: { month: 2, day: 4 },
  },
  diwali: {
    2026: { month: 11, day: 8 },
    2027: { month: 10, day: 29 },
    2028: { month: 10, day: 17 },
    2029: { month: 11, day: 5 },
    2030: { month: 10, day: 26 },
  },
};

/** The holiday's civil date for `year`, or undefined if it is outside our table. */
export function holidayDate(key: HolidayKey, year: number): MonthDay | undefined {
  switch (key) {
    case 'easter':
      return easter(year);
    case 'mothers_day':
      return mothersDay(year);
    case 'fathers_day':
      return fathersDay(year);
    case 'memorial_day':
      return memorialDay(year);
    default:
      return LUNISOLAR[key][year];
  }
}

// Match an Ink event-type (or category) name to a holiday key. Substrings so
// "Eid & Ramadan" and "Lunar New Year" match; ordered so nothing collides.
const NAME_MATCHERS: ReadonlyArray<[RegExp, HolidayKey]> = [
  [/\beaster\b/i, 'easter'],
  [/mother'?s day/i, 'mothers_day'],
  [/father'?s day/i, 'fathers_day'],
  [/memorial day/i, 'memorial_day'],
  [/hanukkah|chanukah/i, 'hanukkah'],
  [/lunar new year|chinese new year/i, 'lunar_new_year'],
  [/\beid\b/i, 'eid'],
  [/diwali|deepavali/i, 'diwali'],
];

/** The holiday a name refers to, or undefined for a non-holiday / personal type. */
export function holidayKeyFromName(name: string): HolidayKey | undefined {
  for (const [re, key] of NAME_MATCHERS) if (re.test(name)) return key;
  return undefined;
}

function iso(year: number, md: MonthDay): string {
  return `${year}-${String(md.month).padStart(2, '0')}-${String(md.day).padStart(2, '0')}`;
}

/**
 * The next occurrence (ISO yyyy-mm-dd) of a computed holiday on or after
 * `todayIso`, searching the current year then the next; undefined when the
 * lunisolar table has run out. `todayIso` must be yyyy-mm-dd.
 */
export function nextHolidayIso(key: HolidayKey, todayIso: string): string | undefined {
  const year = Number(todayIso.slice(0, 4));
  for (const y of [year, year + 1]) {
    const md = holidayDate(key, y);
    if (md && iso(y, md) >= todayIso) return iso(y, md);
  }
  return undefined;
}

/** The next occurrence of a fixed month/day on or after `todayIso`. February 29 is the 28th in a year without one. */
export function nextMonthDayIso(month: number, day: number, todayIso: string): string {
  const year = Number(todayIso.slice(0, 4));
  const inYear = (y: number) => iso(y, { month, day: Math.min(day, new Date(Date.UTC(y, month, 0)).getUTCDate()) });
  return inYear(year) >= todayIso ? inYear(year) : inYear(year + 1);
}

export interface EventDateAnnotation {
  next_date?: string;
  date_source?: 'computed' | 'ink';
  ink_date_suspect?: boolean;
}

/**
 * The date annotation for one event type, given Ink's own month/day (0 when
 * absent) and today. A recognised holiday is COMPUTED (and flagged
 * `ink_date_suspect` when Ink's month/day is not the one of that next date); an
 * unrecognised type with a fixed month/day falls back to Ink's own value; a
 * dateless personal type (Birthday, Anniversary) gets nothing.
 */
export function annotateEventDate(name: string, month: number, day: number, todayIso: string): EventDateAnnotation {
  const key = holidayKeyFromName(name);
  if (key) {
    const nextDate = nextHolidayIso(key, todayIso);
    if (nextDate) {
      const suspect = month > 0 && day > 0 && nextDate.slice(5) !== iso(0, { month, day }).slice(2);
      return { next_date: nextDate, date_source: 'computed', ink_date_suspect: suspect };
    }
    // Table exhausted (beyond its range): fall back to Ink's own month/day.
  }
  if (month > 0 && day > 0) {
    return { next_date: nextMonthDayIso(month, day, todayIso), date_source: 'ink' };
  }
  return {};
}
