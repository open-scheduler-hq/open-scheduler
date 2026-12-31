import { createTranslator } from '@open-scheduler/core';
import { describe, expect, it } from 'vitest';
import {
  afterYear,
  covers,
  dayOpensAt,
  daysOfYear,
  isoDate,
  loadWindow,
  longestTitle,
  MAX_WINDOW_DAYS,
  midnightNear,
  opensAt,
  periodTitle,
  step,
  visibleRange,
  weekHeader,
  weekNumber,
  wholeDays,
  withPeriod,
  yearShows,
} from '../src/range';

const DAY = 86_400_000;
const day = (year: number, month: number, date: number, hours = 0) => new Date(year, month - 1, date, hours);

describe('midnightNear', () => {
  it('takes a moment as close to a midnight as asked for that midnight, and leaves any other', () => {
    const midnight = day(2027, 1, 17);
    const minutes = (count: number) => new Date(midnight.getTime() + count * 60_000);
    for (const off of [-3, -1, 0, 1, 3]) expect(midnightNear(minutes(off), 3 * 60_000), String(off)).toEqual(midnight);
    for (const off of [-4, 4, 720]) expect(midnightNear(minutes(off), 3 * 60_000), String(off)).toEqual(minutes(off));
    expect(midnightNear(minutes(1), 0)).toEqual(minutes(1));
  });
});

describe('visibleRange', () => {
  it('shows the whole month around the date', () => {
    expect(visibleRange('month', day(2026, 12, 14), 1)).toEqual({ start: day(2026, 12, 1), end: day(2027, 1, 1) });
    expect(visibleRange('month', day(2027, 2, 28), 1)).toEqual({ start: day(2027, 2, 1), end: day(2027, 3, 1) });
  });

  it('shows the week around the date, starting on the given weekday', () => {
    // 2026-12-16 is a Wednesday.
    expect(visibleRange('week', day(2026, 12, 16), 1)).toEqual({ start: day(2026, 12, 14), end: day(2026, 12, 21) });
    expect(visibleRange('week', day(2026, 12, 16), 0)).toEqual({ start: day(2026, 12, 13), end: day(2026, 12, 20) });
    expect(visibleRange('week', day(2026, 12, 14), 1).start).toEqual(day(2026, 12, 14));
  });
});

describe('yearShows', () => {
  const year = { start: day(2026, 1, 1), end: day(2027, 1, 1) };

  it('is the year’s start while the day and the week after it fit on screen, or the whole year does', () => {
    expect(yearShows(year, day(2026, 6, 10), 236.5)).toEqual(day(2026, 1, 1));
    expect(yearShows(year, day(2026, 12, 30), 365)).toEqual(day(2026, 1, 1));
  });

  it('is as far on as the day and the week after it need', () => {
    // 236 days up to 6 October: 29 September and a week.
    expect(yearShows(year, day(2026, 9, 29, 15), 236.5)).toEqual(day(2026, 2, 13));
  });

  it('is no further on than a scroll gets: the year ends where the axis does', () => {
    expect(yearShows(year, day(2026, 12, 30), 236.5)).toEqual(day(2026, 5, 9)); // 237 days to the end
    expect(yearShows(year, day(2026, 12, 31), 40)).toEqual(day(2026, 11, 22));
  });
});

describe('opensAt', () => {
  const december = { start: day(2026, 12, 1), end: day(2027, 1, 1) };

  it('is the period’s start while the day and the week after it fit on screen', () => {
    expect(opensAt(december, [day(2026, 12, 16, 15)], 23)).toEqual(day(2026, 12, 1));
    expect(opensAt(december, [day(2026, 12, 24)], 30)).toEqual(day(2026, 12, 2));
  });

  it('is the period’s start where the whole period fits', () => {
    expect(opensAt(december, [day(2026, 12, 31)], 31)).toEqual(day(2026, 12, 1));
    const week = { start: day(2026, 12, 14), end: day(2026, 12, 21) };
    expect(opensAt(week, [day(2026, 12, 20)], 7)).toEqual(day(2026, 12, 14));
    const march = { start: day(2026, 3, 23), end: day(2026, 3, 30) }; // an hour shorter, in Berlin
    expect(opensAt(march, [day(2026, 3, 29)], 7)).toEqual(day(2026, 3, 23));
  });

  it('is as far on as the day and the week after it need, also past the period’s end', () => {
    expect(opensAt(december, [day(2026, 12, 17, 15)], 23)).toEqual(day(2026, 12, 2));
    expect(opensAt(december, [day(2026, 12, 31, 23)], 23)).toEqual(day(2026, 12, 16));
  });

  it('gives the days after it two thirds of the others where less fits, and puts it first where two or three do', () => {
    expect(opensAt(december, [day(2026, 12, 16)], 9)).toEqual(day(2026, 12, 14));
    expect(opensAt(december, [day(2026, 12, 16)], 6)).toEqual(day(2026, 12, 15));
    expect(opensAt(december, [day(2026, 12, 16)], 3)).toEqual(day(2026, 12, 16));
    const week = { start: day(2026, 12, 14), end: day(2026, 12, 21) };
    expect(opensAt(week, [day(2026, 12, 17)], 2)).toEqual(day(2026, 12, 17));
    expect(opensAt(week, [day(2026, 12, 15)], 6)).toEqual(day(2026, 12, 14)); // Monday beside Tuesday
  });

  it('shows every day given where they fit together, else the last one, from the start where that will do', () => {
    expect(opensAt(december, [day(2026, 12, 28), day(2026, 12, 15)], 23)).toEqual(day(2026, 12, 13));
    expect(opensAt(december, [day(2026, 12, 28), day(2026, 12, 10)], 23)).toEqual(day(2026, 12, 10));
    expect(opensAt(december, [day(2026, 12, 28), day(2026, 12, 3)], 23)).toEqual(day(2026, 12, 1));
    expect(opensAt(december, [day(2026, 12, 31), day(2026, 12, 12)], 10)).toEqual(day(2026, 12, 9));
    expect(opensAt(december, [day(2026, 12, 3), day(2026, 12, 28)], 23)).toEqual(day(2026, 12, 13));
  });

  it('is the same again when asked for the day it answered, as a page that keeps it in its address does', () => {
    for (const fits of [1, 2, 6, 11, 23, 27]) {
      const today = day(2026, 12, 30);
      const opened = opensAt(december, [today, today], fits);
      expect(opensAt(december, [today, opened], fits)).toEqual(opened);
    }
  });

  it('leaves out days of other periods, and a width that isn’t known yet', () => {
    expect(opensAt(december, [day(2027, 1, 1), day(2026, 11, 30)], 23)).toEqual(day(2026, 12, 1));
    expect(opensAt(december, [], 23)).toEqual(day(2026, 12, 1));
    expect(opensAt(december, [day(2026, 12, 28)], 0)).toEqual(day(2026, 12, 1));
  });

  it('counts calendar days across a clock change', () => {
    const march = { start: day(2026, 3, 1), end: day(2026, 4, 1) }; // Berlin and New York both change in March
    expect(opensAt(march, [day(2026, 3, 31, 12)], 25)).toEqual(day(2026, 3, 14));
  });
});

describe('dayOpensAt', () => {
  const wednesday = { start: day(2026, 12, 16), end: day(2026, 12, 17) };

  it('is midnight while the hour and a working day after it fit on screen', () => {
    expect(dayOpensAt(wednesday, day(2026, 12, 16, 8), 16)).toEqual(day(2026, 12, 16));
    expect(dayOpensAt(wednesday, day(2026, 12, 16, 14), 24)).toEqual(day(2026, 12, 16));
  });

  it('is as far on as the hour and the ones after it need', () => {
    expect(dayOpensAt(wednesday, day(2026, 12, 16, 8), 11)).toEqual(day(2026, 12, 16, 5));
    expect(dayOpensAt(wednesday, day(2026, 12, 16, 10), 16)).toEqual(day(2026, 12, 16, 2));
  });

  it('puts the hour first where fewer than that fit, by the whole hour', () => {
    expect(dayOpensAt(wednesday, day(2026, 12, 16, 8), 3)).toEqual(day(2026, 12, 16, 8));
    expect(dayOpensAt(wednesday, new Date(2026, 11, 16, 14, 55), 3)).toEqual(day(2026, 12, 16, 14));
  });

  it('never shows the next day for it', () => {
    expect(dayOpensAt(wednesday, day(2026, 12, 16, 23), 3)).toEqual(day(2026, 12, 16, 21));
    expect(dayOpensAt(wednesday, day(2026, 12, 16, 20), 16)).toEqual(day(2026, 12, 16, 8));
    expect(dayOpensAt(wednesday, day(2026, 12, 16, 20), 30)).toEqual(day(2026, 12, 16));
  });

  it('is midnight while the width isn’t known yet', () => {
    expect(dayOpensAt(wednesday, day(2026, 12, 16, 8), 0)).toEqual(day(2026, 12, 16));
  });
});

describe('loadWindow', () => {
  it('adds a month on each side in month view and a week in week view', () => {
    const december = { start: day(2026, 12, 1), end: day(2027, 1, 1) };
    expect(loadWindow('month', december)).toEqual({ start: day(2026, 10, 31), end: day(2027, 2, 1) });
    const week = { start: day(2026, 12, 14), end: day(2026, 12, 21) };
    expect(loadWindow('week', week)).toEqual({ start: day(2026, 12, 7), end: day(2026, 12, 28) });
  });

  it('widens a visible range with times to whole days', () => {
    const range = { start: day(2026, 12, 14, 6), end: day(2026, 12, 14, 18) };
    expect(loadWindow('week', range)).toEqual({ start: day(2026, 12, 7), end: day(2026, 12, 22) });
  });

  it('never asks for more than the server allows', () => {
    const wide = { start: day(2026, 1, 1), end: day(2027, 6, 1) };
    const window = loadWindow('month', wide);
    expect(window.start).toEqual(day(2025, 12, 1));
    expect(window.end.getTime() - window.start.getTime()).toBe(MAX_WINDOW_DAYS * DAY);
  });
});

describe('covers', () => {
  const window = { start: day(2026, 12, 1), end: day(2027, 1, 1) };

  it('is true only when the range lies inside the window', () => {
    expect(covers(window, window)).toBe(true);
    expect(covers(window, { start: day(2026, 12, 5), end: day(2026, 12, 6) })).toBe(true);
    expect(covers(window, { start: day(2026, 11, 30), end: day(2026, 12, 6) })).toBe(false);
    expect(covers(window, { start: day(2026, 12, 30), end: day(2027, 1, 2) })).toBe(false);
  });

  it('is false when nothing has been loaded yet', () => {
    expect(covers(undefined, window)).toBe(false);
  });
});

describe('the day and year views (M5 spec §10)', () => {
  it('shows the day of the date, and the year of the date', () => {
    expect(visibleRange('day', day(2027, 3, 28, 15), 1)).toEqual({ start: day(2027, 3, 28), end: day(2027, 3, 29) });
    expect(visibleRange('year', day(2027, 12, 31, 23), 1)).toEqual({ start: day(2027, 1, 1), end: day(2028, 1, 1) });
    expect(visibleRange('year', day(2028, 1, 1), 1)).toEqual({ start: day(2028, 1, 1), end: day(2029, 1, 1) });
  });

  it('loads a year within the server’s limit', () => {
    const leap = visibleRange('year', day(2028, 6, 1), 1);
    const window = loadWindow('year', leap);
    expect(window.start <= leap.start && leap.end <= window.end).toBe(true);
    expect((window.end.getTime() - window.start.getTime()) / DAY).toBeLessThanOrEqual(MAX_WINDOW_DAYS + 1);
    const today = visibleRange('day', day(2027, 3, 28), 1);
    expect(covers(loadWindow('day', today), today)).toBe(true);
  });
});

describe('afterYear: where another view opens from the year view', () => {
  const year = day(2026, 1, 1);
  const june = day(2026, 6, 15, 12);

  it('goes back to the day the year was opened around, in the year shown', () => {
    expect(afterYear(year, june, day(2026, 12, 12))).toEqual(june);
    expect(afterYear(year, day(2026, 1, 1, 12), day(2026, 12, 12))).toEqual(day(2026, 1, 1, 12)); // January was shown
  });

  it('goes to today when that day is in another year, unknown, or the year’s start, which names no month', () => {
    const now = day(2026, 12, 12, 9);
    expect(afterYear(year, day(2025, 6, 15), now)).toEqual(now);
    expect(afterYear(year, undefined, now)).toEqual(now);
    expect(afterYear(year, year, now)).toEqual(now);
  });

  it('goes to the year’s start when today is in another year too', () => {
    expect(afterYear(year, undefined, day(2027, 2, 3))).toEqual(year);
    expect(afterYear(day(2025, 1, 1), june, day(2026, 12, 12))).toEqual(day(2025, 1, 1));
  });
});

describe('step: Back and Forward', () => {
  it('moves by the view’s period from the period that holds the date', () => {
    expect(step('day', day(2027, 3, 28, 10), 1, 1)).toEqual({ start: day(2027, 3, 29), end: day(2027, 3, 30) });
    expect(step('day', day(2027, 3, 1), -1, 1)).toEqual({ start: day(2027, 2, 28), end: day(2027, 3, 1) });
    expect(step('week', day(2026, 12, 16), 1, 1)).toEqual({ start: day(2026, 12, 21), end: day(2026, 12, 28) });
    expect(step('week', day(2026, 12, 16), -1, 0)).toEqual({ start: day(2026, 12, 6), end: day(2026, 12, 13) });
    expect(step('month', day(2027, 1, 31), 1, 1)).toEqual({ start: day(2027, 2, 1), end: day(2027, 3, 1) });
    expect(step('month', day(2027, 1, 15), -1, 1)).toEqual({ start: day(2026, 12, 1), end: day(2027, 1, 1) });
    expect(step('year', day(2027, 7, 4), -1, 1)).toEqual({ start: day(2026, 1, 1), end: day(2027, 1, 1) });
    expect(step('week', day(2026, 12, 16), 0, 1)).toEqual(visibleRange('week', day(2026, 12, 16), 1));
  });
});

describe('weekNumber', () => {
  it('numbers Monday weeks as ISO 8601 does, with the year they belong to', () => {
    expect(weekNumber(day(2026, 12, 28), 1)).toEqual({ week: 53, year: 2026 });
    expect(weekNumber(day(2027, 1, 3), 1)).toEqual({ week: 53, year: 2026 });
    expect(weekNumber(day(2027, 1, 4), 1)).toEqual({ week: 1, year: 2027 });
    expect(weekNumber(day(2027, 1, 12), 1)).toEqual({ week: 2, year: 2027 });
    expect(weekNumber(day(2024, 12, 30), 1)).toEqual({ week: 1, year: 2025 });
  });

  it('numbers Sunday weeks as Bryntum’s headers do: by their fourth day, a Wednesday', () => {
    expect(weekNumber(day(2026, 12, 16), 0)).toEqual({ week: 50, year: 2026 }); // the header's "Week 50"
    expect(weekNumber(day(2026, 6, 14), 0)).toEqual({ week: 24, year: 2026 });
    expect(weekNumber(day(2026, 12, 29), 0)).toEqual({ week: 52, year: 2026 }); // Sun 27 – Sat 2
    expect(weekNumber(day(2027, 1, 3), 0)).toEqual({ week: 1, year: 2027 }); // Sun 3 – Sat 9
    expect(weekNumber(day(2027, 1, 2), 0)).toEqual({ week: 52, year: 2026 });
  });
});

describe('longestTitle', () => {
  const en = createTranslator('en');

  it('is the longest month’s, and none where the view shows no month', () => {
    expect(longestTitle('month', day(2027, 1, 12), en)).toBe('September 2027');
    expect(longestTitle('agenda', day(2027, 1, 12), en)).toBe('September 2027');
    expect(longestTitle('week', day(2027, 1, 12), en)).toBe('');
  });
});

describe('periodTitle', () => {
  const en = createTranslator('en');
  const de = createTranslator('de');

  it('names the period in the element’s language', () => {
    expect(periodTitle('day', visibleRange('day', day(2027, 1, 12), 1), en)).toBe('Tuesday, January 12, 2027');
    expect(periodTitle('month', visibleRange('month', day(2027, 1, 12), 1), en)).toBe('January 2027');
    expect(periodTitle('year', visibleRange('year', day(2027, 1, 12), 1), en)).toBe('2027');
    expect(periodTitle('week', visibleRange('week', day(2027, 1, 12), 0), en)).toBe('Week 2, 2027');
    expect(periodTitle('day', visibleRange('day', day(2027, 1, 12), 1), de)).toBe('Dienstag, 12. Januar 2027');
    expect(periodTitle('month', visibleRange('month', day(2027, 1, 12), 1), de)).toBe('Januar 2027');
    expect(periodTitle('week', visibleRange('week', day(2027, 1, 12), 1), de)).toBe('Woche 2, 2027');
  });

  it('numbers a week as the time axis’s header does: by its fourth day, from the day it starts on', () => {
    expect(periodTitle('week', visibleRange('week', day(2026, 12, 16), 0), en)).toBe('Week 50, 2026');
    expect(periodTitle('week', visibleRange('week', day(2026, 12, 29), 0), en)).toBe('Week 52, 2026');
    expect(periodTitle('week', visibleRange('week', day(2026, 12, 29), 1), de)).toBe('Woche 53, 2026'); // ISO
    expect(periodTitle('week', visibleRange('week', day(2027, 1, 3), 0), en)).toBe('Week 1, 2027'); // Sun 3 – Sat 9
  });
});

describe('weekHeader', () => {
  it('names a week by its number and the month it begins in, in the element’s language', () => {
    const [en, de] = [createTranslator('en'), createTranslator('de')];
    expect(weekHeader(day(2026, 12, 27), en, 0)).toBe('Week 52 · Dec 2026');
    expect(weekHeader(day(2027, 1, 3), en, 0)).toBe('Week 1 · Jan 2027');
    expect(weekHeader(day(2026, 12, 28), de, 1)).toBe('KW 53 · Dez. 2026'); // to 3 January
    expect(weekHeader(day(2027, 1, 4), de, 1)).toBe('KW 1 · Jan. 2027');
    expect(weekHeader(day(2027, 3, 1), de, 1)).toBe('KW 9 · März 2027');
    // The axis's first cell may begin in the middle of a week: it's that week's all the same, not the next one's.
    expect(weekHeader(day(2027, 1, 29), de, 1)).toBe('KW 4 · Jan. 2027');
    expect(weekHeader(day(2027, 7, 2), de, 1)).toBe('KW 26 · Juni 2027'); // begun on 28 June
    expect(weekHeader(day(2027, 1, 2), en, 0)).toBe('Week 52 · Dec 2026');
  });
});

describe('isoDate', () => {
  it('writes a date’s day as the `date` attribute takes it', () => {
    expect(isoDate(day(2027, 1, 3, 23))).toBe('2027-01-03');
    expect(isoDate(day(2026, 12, 31))).toBe('2026-12-31');
    expect(isoDate(new Date(987, 0, 5))).toBe('0987-01-05');
  });
});

describe('the calendar’s agenda (Decision 3)', () => {
  const en = createTranslator('en');

  it('shows the month of the date, moves by a month, and is titled as the month', () => {
    expect(visibleRange('agenda', day(2027, 1, 12), 1)).toEqual({ start: day(2027, 1, 1), end: day(2027, 2, 1) });
    expect(step('agenda', day(2027, 1, 31), 1, 1)).toEqual({ start: day(2027, 2, 1), end: day(2027, 3, 1) });
    expect(step('agenda', day(2027, 1, 15), -1, 0)).toEqual({ start: day(2026, 12, 1), end: day(2027, 1, 1) });
    expect(periodTitle('agenda', visibleRange('agenda', day(2027, 1, 12), 1), en)).toBe('January 2027');
  });

  it('loads its month with a month on each side', () => {
    const january = visibleRange('agenda', day(2027, 1, 12), 1);
    expect(loadWindow('agenda', january)).toEqual(loadWindow('month', january));
  });
});

describe('titles in the Gregorian calendar', () => {
  it('names the Gregorian year and month for a tag whose own calendar is another', () => {
    const thai = createTranslator('th-TH');
    expect(periodTitle('year', visibleRange('year', day(2026, 12, 5), 1), thai)).toMatch(/2026/);
    const persian = createTranslator('fa-IR');
    const december = periodTitle('month', visibleRange('month', day(2026, 12, 5), 1), persian);
    expect(december).toBe(
      new Intl.DateTimeFormat('fa-IR', { year: 'numeric', month: 'long', calendar: 'gregory' }).format(
        day(2026, 12, 1),
      ),
    );
  });
});

describe('withPeriod', () => {
  const december = { start: new Date(2026, 11, 1), end: new Date(2027, 0, 1) };

  it('is the whole period where only a part of it is on screen, whichever part', () => {
    expect(withPeriod({ start: new Date(2026, 11, 1), end: new Date(2026, 11, 22) }, december)).toEqual(december);
    expect(withPeriod({ start: new Date(2026, 11, 10), end: new Date(2027, 0, 1) }, december)).toEqual(december);
  });

  it('goes on to what is on screen beyond the period', () => {
    const wide = { start: new Date(2026, 10, 29), end: new Date(2027, 0, 17) };
    expect(withPeriod(wide, december)).toEqual(wide);
    expect(withPeriod({ start: new Date(2026, 11, 10), end: wide.end }, december)).toEqual({
      start: december.start,
      end: wide.end,
    });
  });
});

describe('daysOfYear', () => {
  it('knows leap years', () => {
    expect([2026, 2028, 2100, 2000].map((year) => daysOfYear(new Date(year, 5, 1)))).toEqual([365, 366, 365, 366]);
  });
});

describe('wholeDays', () => {
  it('takes the midnight a scroll landed beside', () => {
    const shown = { start: new Date(2026, 5, 30, 19), end: new Date(2027, 6, 1, 3) };
    expect(wholeDays(shown)).toEqual({ start: new Date(2026, 6, 1), end: new Date(2027, 6, 1) });
  });
});
