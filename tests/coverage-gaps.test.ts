import { describe, it, expect } from 'vitest';
import { holidayDate, nextHolidayIso, annotateEventDate } from '../src/holidays.js';
import { isMediaUrl } from '../src/sanitize.js';
import { parseSubtitleDate } from '../src/subtitle-dates.js';
import { annotateEventTypes, summarizeCategories, summarizeCountries } from '../src/tools/_shared.js';

// These cover branches the Part 1 commits left untested (CI enforces 100%).

describe('holidays: computed-holiday switch arms', () => {
  it('resolves Mother\'s / Father\'s / Memorial Day through holidayDate', () => {
    expect(holidayDate('mothers_day', 2026)).toEqual({ month: 5, day: 10 });
    expect(holidayDate('fathers_day', 2026)).toEqual({ month: 6, day: 21 });
    expect(holidayDate('memorial_day', 2026)).toEqual({ month: 5, day: 25 });
  });

  it('annotateEventDate computes those via name match', () => {
    expect(annotateEventDate("Mother's Day", 0, 0, '2026-01-01')).toMatchObject({
      next_date: '2026-05-10',
      date_source: 'computed',
    });
  });

  it('returns undefined once the lunisolar table runs out', () => {
    expect(nextHolidayIso('hanukkah', '2031-01-01')).toBeUndefined();
  });

  it('a lunisolar holiday past the table falls back to Ink\'s own month/day', () => {
    // nextHolidayIso is undefined past 2030, so annotateEventDate uses month/day.
    expect(annotateEventDate('Hanukkah', 12, 6, '2031-01-01')).toMatchObject({
      next_date: '2031-12-06',
      date_source: 'ink',
    });
  });
});

describe('subtitle-dates: rejected parts', () => {
  it('rejects an out-of-range day and an end side with no day', () => {
    expect(parseSubtitleDate('February 99', '2026-01-01')).toBeNull();
    expect(parseSubtitleDate('December 4 - festive season', '2026-01-01')).toBeNull();
  });
});

describe('_shared: non-array payloads pass through', () => {
  it('summarizeCategories / annotateEventTypes / summarizeCountries return input unchanged', () => {
    expect(summarizeCategories({ nope: 1 })).toEqual({ nope: 1 });
    expect(annotateEventTypes({ nope: 1 })).toEqual({ nope: 1 });
    expect(summarizeCountries({ nope: 1 })).toEqual({ nope: 1 });
  });

  it('summarizeCategories tolerates a non-string subtitle and missing products', () => {
    const r = summarizeCategories({ categories: [{ id: 1, title: 'X', subtitle: 42 }] }) as any;
    expect(r.categories[0]).toMatchObject({ id: 1, product_count: 0 });
    expect(r.categories[0].ends).toBeUndefined();
  });

  it('annotateEventTypes tolerates non-typed name/month/day', () => {
    const r = annotateEventTypes({ event_types: [{ name: 7, month: 'x', day: null }] }, '2026-01-01') as any;
    expect(r.event_types[0].next_date).toBeUndefined();
  });

  it('summarizeCountries unknown country returns an empty result', () => {
    expect(summarizeCountries({ countries: [{ name: 'US', code: 'US' }] }, 'zz')).toEqual({ country: null, states: [] });
  });

  it('non-object payloads coalesce to empty', () => {
    expect(annotateEventTypes(null)).toBeNull();
    expect(summarizeCountries(undefined)).toBeUndefined();
  });

  it('country match tolerates missing code/name and non-array states', () => {
    const data = { countries: [{ timing: 'n/a' }, { name: 'Narnia', code: 'NA', states: 'oops' }] };
    const r = summarizeCountries(data, 'narnia') as any;
    expect(r.country).toMatchObject({ code: 'NA' });
    expect(r.states).toEqual([]);
  });
});

describe('sanitize: isMediaUrl malformed-URL guard', () => {
  it('returns false when an http(s) string is not a parseable URL', () => {
    expect(isMediaUrl('https://exam ple.com/space in host')).toBe(false);
  });
});

describe('_shared: summarizeCountries single-country path', () => {
  const data = {
    countries: [
      {
        name: 'United States',
        code: 'US',
        timing: '3-5 days',
        states: [
          { name: 'North Carolina', shortname: 'NC', cities: ['Raleigh'] },
          { name: 'Ohio', shortname: 'OH' },
        ],
      },
    ],
  };

  it('returns a matched country\'s states, with and without cities', () => {
    const byCode = summarizeCountries(data, 'us') as any;
    expect(byCode.country).toMatchObject({ code: 'US' });
    expect(byCode.states[0]).toMatchObject({ shortname: 'NC', cities: ['Raleigh'] });
    expect(byCode.states[1].cities).toBeUndefined();
    const byName = summarizeCountries(data, 'United States') as any;
    expect(byName.states).toHaveLength(2);
  });
});
