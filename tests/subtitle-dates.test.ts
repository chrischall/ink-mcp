import { describe, it, expect } from 'vitest';
import { parseSubtitleDate } from '../src/subtitle-dates.js';

const TODAY = '2026-12-14';

describe('parseSubtitleDate', () => {
  it('parses a same-month range and inherits the month on the end', () => {
    expect(parseSubtitleDate('December 4-12', TODAY)).toEqual({ ends: '2026-12-12', past: true });
    expect(parseSubtitleDate('Sept 11-13', TODAY)).toEqual({ ends: '2026-09-13', past: true });
  });

  it('parses a cross-month range with ordinals and trailing space', () => {
    expect(parseSubtitleDate('Feb 19th - March 20th ', TODAY)).toEqual({ ends: '2026-03-20', past: true });
  });

  it('parses a single date', () => {
    expect(parseSubtitleDate('January 1', '2026-02-01')).toEqual({ ends: '2026-01-01', past: true });
    expect(parseSubtitleDate('July 4', TODAY)).toEqual({ ends: '2026-07-04', past: true });
  });

  it('honours an explicit year', () => {
    expect(parseSubtitleDate('April 5, 2026', TODAY)).toEqual({ ends: '2026-04-05', past: true });
    expect(parseSubtitleDate('February 17, 2026', TODAY)).toEqual({ ends: '2026-02-17', past: true });
  });

  it('strips a weekday prefix', () => {
    expect(parseSubtitleDate('Sunday, November 8', TODAY)).toEqual({ ends: '2026-11-08', past: true });
    expect(parseSubtitleDate('Saturday, October 31', TODAY)).toEqual({ ends: '2026-10-31', past: true });
  });

  it('reports a still-current window as not past', () => {
    expect(parseSubtitleDate('December 4-12', '2026-12-10')).toEqual({ ends: '2026-12-12', past: false });
    expect(parseSubtitleDate('December 25', '2026-12-14')).toEqual({ ends: '2026-12-25', past: false });
  });

  it('reads a date without a year as next year when that is close', () => {
    expect(parseSubtitleDate('January 1', TODAY)).toEqual({ ends: '2027-01-01', past: false });
    expect(parseSubtitleDate('February 14', TODAY)).toEqual({ ends: '2027-02-14', past: false });
    expect(parseSubtitleDate('January 1, 2026', TODAY)).toEqual({ ends: '2026-01-01', past: true });
  });

  it('ends a range that crosses New Year in the following year', () => {
    expect(parseSubtitleDate('December 26 - January 1', TODAY)).toEqual({ ends: '2027-01-01', past: false });
    expect(parseSubtitleDate('December 26 - January 1', '2026-06-01')).toEqual({ ends: '2027-01-01', past: false });
    expect(parseSubtitleDate('December 26 - January 1', '2027-01-01')).toEqual({ ends: '2027-01-01', past: false });
    expect(parseSubtitleDate('December 26 - January 1, 2026', TODAY)).toEqual({ ends: '2026-01-01', past: true });
  });

  it('returns null for an empty or non-date subtitle', () => {
    expect(parseSubtitleDate('', TODAY)).toBeNull();
    expect(parseSubtitleDate('As low as $1.20 per card', TODAY)).toBeNull();
    expect(parseSubtitleDate('New Arrivals', TODAY)).toBeNull();
  });
});
