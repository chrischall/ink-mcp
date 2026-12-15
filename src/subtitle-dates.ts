// Parse the date / date-range a holiday category carries in its subtitle, so a
// category whose window has already passed can be marked rather than shown as if
// it were still current (ink_list_categories listed Hanukkah "December 4-12" as
// active on December 14). Handles the shapes Ink actually sends:
//   "January 1" · "February 17, 2026" · "December 4-12" · "Sept 11-13" ·
//   "Feb 19th - March 20th " · "Sunday, November 8" · "Saturday, October 31".
//
// A subtitle that is not a date (empty, or free text) returns null and the
// category is left untouched.

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

const WEEKDAY_PREFIX = /^(?:sun|mon|tue|wed|thu|fri|sat)[a-z]*\s*,?\s*/i;
const MONTH_WORD = /([A-Za-z]{3,9})/;
const DAY_NUMBER = /(\d{1,2})(?:st|nd|rd|th)?/i;

interface Part {
  month?: number;
  day: number;
}

function monthFromWord(word: string): number | undefined {
  const key = word.toLowerCase().slice(0, word.toLowerCase().startsWith('sept') ? 4 : 3);
  return MONTHS[key];
}

// Parse one side of a range (or a whole single date): an optional month word
// and a day number. Returns null when there is no day number to anchor on.
function parsePart(text: string): Part | null {
  const dayMatch = text.match(DAY_NUMBER);
  if (!dayMatch) return null;
  const day = Number(dayMatch[1]);
  if (day < 1 || day > 31) return null;
  const monthMatch = text.match(MONTH_WORD);
  const month = monthMatch ? monthFromWord(monthMatch[1]) : undefined;
  return { month, day };
}

export interface SubtitleDate {
  /** ISO yyyy-mm-dd of the end of the window (or the single date). */
  ends: string;
  /** Whether that end date is before today. */
  past: boolean;
}

/**
 * Parse a category subtitle into its end date and whether it has passed, or
 * null when the subtitle is not a date. `todayIso` must be yyyy-mm-dd; a
 * subtitle without a year is read in today's year (so a holiday earlier this
 * year reads as past).
 */
export function parseSubtitleDate(subtitle: string, todayIso: string): SubtitleDate | null {
  let text = subtitle.trim();
  if (!text) return null;
  text = text.replace(WEEKDAY_PREFIX, '');

  // A trailing 4-digit year, if present, overrides today's year.
  let year = Number(todayIso.slice(0, 4));
  const yearMatch = text.match(/,?\s*(\d{4})\s*$/);
  if (yearMatch) {
    year = Number(yearMatch[1]);
    text = text.slice(0, yearMatch.index).trim();
  }

  const sides = text.split(/\s*[-–—]\s*/);
  const start = parsePart(sides[0]!);
  if (!start || start.month === undefined) return null; // the first side must name a month
  const endRaw = sides.length > 1 ? parsePart(sides[sides.length - 1]!) : start;
  if (!endRaw) return null;
  const endMonth = endRaw.month ?? start.month; // "December 4-12" → end inherits December
  const endDay = endRaw.day;

  const ends = `${year}-${String(endMonth).padStart(2, '0')}-${String(endDay).padStart(2, '0')}`;
  return { ends, past: ends < todayIso };
}
