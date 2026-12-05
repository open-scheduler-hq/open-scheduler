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
});
