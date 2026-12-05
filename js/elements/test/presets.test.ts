import { describe, expect, it } from 'vitest';
import { viewPreset, yearTickWidth } from '../src/presets';

describe('the views’ presets (M5 spec §10, docs/bryntum.md)', () => {
  it('fits twelve months of day ticks, at least 3 px each', () => {
    expect(yearTickWidth(300, 365)).toBe(3);
    expect(yearTickWidth(1100, 365)).toBe(3);
    expect(yearTickWidth(4000, 365)).toBe(10);
    expect(yearTickWidth(0, 366)).toBe(3);
  });

  it('gives the year day ticks under a month row that rounds the span, and the day hours', () => {
    const year = viewPreset('year', 4000) as {
      tickWidth: number;
      mainHeaderLevel: number;
      timeResolution: { unit: string };
      headers: { unit: string }[];
    };
    expect(year.tickWidth).toBe(10);
    expect(year.mainHeaderLevel).toBe(0);
    expect(year.timeResolution.unit).toBe('day');
    expect(year.headers.map((header) => header.unit)).toEqual(['month', 'week', 'day']);
    expect(viewPreset('day', 1000)).toMatchObject({ base: 'hourAndDay' });
    expect(viewPreset('week', 1000)).toMatchObject({ base: 'dayAndWeek' });
    expect(viewPreset('month', 1000)).toMatchObject({ base: 'dayAndMonth', tickWidth: 40 });
  });
});
