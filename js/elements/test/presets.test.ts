import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { MIN_YEAR_TICK, viewPreset } from '../src/presets';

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
