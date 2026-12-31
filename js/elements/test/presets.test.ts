import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { MIN_YEAR_TICK, viewPreset, weekDay, yearDay } from '../src/presets';

describe('the views’ presets (M5 spec §10, docs/bryntum.md)', () => {
  it('gives the year day ticks under a month row that rounds the span, and the day hours', () => {
    const year = viewPreset('year') as {
      tickWidth: number;
      mainHeaderLevel: number;
      timeResolution: { unit: string };
      headers: { unit: string }[];
    };
    expect(year.tickWidth).toBe(MIN_YEAR_TICK); // Bryntum widens it to fit (docs/bryntum.md)
    expect(MIN_YEAR_TICK).toBe(3);
    expect(year.mainHeaderLevel).toBe(0);
    expect(year.timeResolution.unit).toBe('day');
    expect(year.headers.map((header) => header.unit)).toEqual(['month', 'week', 'day']);
    expect(viewPreset('day')).toMatchObject({ base: 'hourAndDay' });
    expect(viewPreset('week')).toMatchObject({ base: 'dayAndWeek' });
    expect(viewPreset('month')).toMatchObject({ base: 'dayAndMonth', tickWidth: 40 });
  });

  it('names a week as the element does, over the days as Bryntum names them', () => {
    const { headers } = viewPreset('week', 0, (start) => `the week from ${start.getDate()}`) as {
      headers: { unit: string; dateFormat?: string; renderer?: (start: Date) => string }[];
    };
    expect(headers.map((header) => header.unit)).toEqual(['week', 'day']);
    expect(headers[0]?.renderer?.(new Date(2027, 0, 4))).toBe('the week from 4');
    const presets = createRequire(import.meta.url).resolve(
      '@bryntum/scheduler-community/lib/Scheduler/preset/PresetManager.js',
    );
    const own = /\bdayAndWeek: \{[\s\S]*?unit: 'day',\s*dateFormat: '([^']+)'/.exec(readFileSync(presets, 'utf8'))?.[1];
    expect(headers[1]?.dateFormat).toBe(own);
    expect(viewPreset('week')).not.toHaveProperty('headers');
  });

  it('gives a week’s and a month’s days the least width a page asks for, and leaves the other views alone', () => {
    const presets = createRequire(import.meta.url).resolve(
      '@bryntum/scheduler-community/lib/Scheduler/preset/PresetManager.js',
    );
    const own = /\bdayAndWeek: \{[^{]*\btickWidth: (\d+),/.exec(readFileSync(presets, 'utf8'))?.[1];
    expect(viewPreset('week')).toMatchObject({ tickWidth: Number(own) }); // Bryntum's own, unless a page asks
    expect(viewPreset('week', 288)).toMatchObject({ base: 'dayAndWeek', tickWidth: 288 });
    expect(viewPreset('month', 288)).toMatchObject({ base: 'dayAndMonth', tickWidth: 288 });
    // Never narrower than without it.
    expect(viewPreset('week', 60)).toEqual(viewPreset('week'));
    expect(viewPreset('month', 60)).toMatchObject({ tickWidth: 60 });
    expect(viewPreset('month', 20)).toEqual(viewPreset('month'));
    expect(viewPreset('day', 288)).toEqual(viewPreset('day'));
    expect(viewPreset('year', 288)).toEqual(viewPreset('year'));
  });
});

describe('how wide a day of a week is', () => {
  it('is a seventh of the axis where the seven nearly fit, so that none is off the screen', () => {
    expect(weekDay(1940, 288, 16)).toBeCloseTo(277.14, 2);
    expect(weekDay(1512, 288, 16)).toBe(216); // three quarters: an hour is 9 px
    expect(weekDay(630, 100, 16)).toBe(90); // Bryntum's own days too
  });

  it('is as wide as it was where the seven fit, or are too many for the axis', () => {
    for (const axis of [2016, 2500, 3500]) expect(weekDay(axis, 288, 16), String(axis)).toBe(288);
    for (const axis of [1511, 880, 246, 0]) expect(weekDay(axis, 288, 16), String(axis)).toBe(288);
  });

  it('holds a day’s name in a larger text, in wide letters too: 3.6 times its size', () => {
    expect(weekDay(539, 100, 16)).toBe(77);
    expect(weekDay(539, 100, 25)).toBe(100); // 90 px for the name
    expect(weekDay(637, 100, 25)).toBe(91);
    // More than the days have by themselves: they get it, and share the axis from there on.
    for (const axis of [539, 750, 1000, 1008, 2000]) expect(weekDay(axis, 100, 40), String(axis)).toBe(144);
    expect(weekDay(1512, 288, 40)).toBe(216);
  });
});

describe('yearDay', () => {
  it('fits the year to the axis, down to the least a day may be', () => {
    expect(yearDay(1941, 365) * 365).toBeCloseTo(1941, 6);
    expect(yearDay(1941, 366) * 366).toBeCloseTo(1941, 6);
    expect(yearDay(1000, 365)).toBe(MIN_YEAR_TICK);
  });
});
