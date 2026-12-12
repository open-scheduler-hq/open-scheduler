import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Utilization, UtilizationValue } from '../src/api/types';
import { createTranslator } from '../src/i18n';
import { wallClock } from '../src/time/zone';
import {
  groupUtilization,
  UtilizationFeed,
  utilizationAlt,
  utilizationCells,
  utilizationLevel,
  utilizationStep,
  utilizationText,
} from '../src/timeline/utilization';

function working(present: number, available: number, booked: number): UtilizationValue {
  return { state: 'working', present, available, booked, ratio: booked / available };
}
const AWAY: UtilizationValue = { state: 'away', present: 0, available: 0, booked: 0, ratio: null };
const OFF: UtilizationValue = { state: 'off', present: 0, available: 0, booked: 0, ratio: null };

/** A small seeded generator (mulberry32), so the property's cases are the same on every run. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('groupUtilization (M5 spec §13.2: a group adds up its working members)', () => {
  it('sums booked and available over the working members, and present too', () => {
    // Alice at 120 % and Bob at 50 % on a Wednesday: (9.6 + 4) ÷ 16.
    const [wednesday] = groupUtilization([[working(8, 8, 9.6)], [working(8, 8, 4)]]);
    expect(wednesday).toEqual({ state: 'working', present: 16, available: 16, booked: 13.6, ratio: 0.85 });
  });

  it('leaves out members who are away or off, and is away only when none works', () => {
    expect(
      groupUtilization([
        [working(8, 8, 4), AWAY, OFF],
        [AWAY, AWAY, OFF],
        [OFF, OFF, OFF],
      ]),
    ).toEqual([{ state: 'working', present: 8, available: 8, booked: 4, ratio: 0.5 }, AWAY, OFF]);
  });

  it('is empty for a group without members', () => {
    expect(groupUtilization([])).toEqual([]);
  });

  it('lies between its working members’ smallest and largest ratio (500 seeded cases)', () => {
    const next = random(20261205);
    for (let round = 0; round < 500; round += 1) {
      const buckets = 1 + Math.floor(next() * 4);
      const members = Array.from({ length: 1 + Math.floor(next() * 5) }, () =>
        Array.from({ length: buckets }, (): UtilizationValue => {
          const pick = next();
          if (pick < 0.15) return AWAY;
          if (pick < 0.3) return OFF;
          const present = 1 + Math.floor(next() * 40);
          const available = present * (0.1 + 0.9 * next());
          return working(present, available, available * 2 * next());
        }),
      );
      groupUtilization(members).forEach((value, index) => {
        const ratios = members.flatMap((member) => {
          const own = member[index];
          return own?.state === 'working' && own.ratio !== null ? [own.ratio] : [];
        });
        if (ratios.length === 0) {
          expect(value.ratio).toBeNull();
          return;
        }
        expect(value.ratio).not.toBeNull();
        expect(value.ratio ?? Number.NaN).toBeGreaterThanOrEqual(Math.min(...ratios) - 1e-9);
        expect(value.ratio ?? Number.NaN).toBeLessThanOrEqual(Math.max(...ratios) + 1e-9);
      });
    }
  });
});

describe('utilizationLevel (M5 spec §14)', () => {
  it('is calm up to 80 %, full up to 100 %, and over above', () => {
    const level = (ratio: number) => utilizationLevel(working(8, 8, 8 * ratio));
    expect([level(0), level(0.8), level(0.8001), level(1), level(1.0001), level(1.2)]).toEqual([
      'calm',
      'calm',
      'full',
      'full',
      'over',
      'over',
    ]);
  });

  it('is away or off as the value is', () => {
    expect([utilizationLevel(AWAY), utilizationLevel(OFF)]).toEqual(['away', 'off']);
  });
});

describe('utilizationText (M5 spec §14: the hover)', () => {
  const en = createTranslator('en');
  const de = createTranslator('de');
  const alice = { name: 'Alice', capacity: 100, unit: '%' };

  it('names the average load while the person is there, against what they have', () => {
    expect(utilizationText(en, alice, 'Wed, Dec 9', working(8, 8, 9.6))).toBe(
      'Alice, Wed, Dec 9: 120 of 100 % booked (120%)',
    );
    expect(utilizationText(en, { name: 'Bob', capacity: 100, unit: '%' }, 'week 50', working(24, 24, 12))).toBe(
      'Bob, week 50: 50 of 100 % booked (50%)',
    );
    expect(utilizationText(en, { name: 'Dana', capacity: 8, unit: 'h/day' }, 'Mon, Jan 11', working(8, 8, 4.8))).toBe(
      'Dana, Mon, Jan 11: 4.8 of 8 h/day booked (60%)',
    );
  });

  it('counts in the reader’s unit, in the singular for one', () => {
    const unit = {
      capacity_unit: 'units',
      capacity_unit_texts: { en: { one: 'unit', other: 'units' }, de: { one: null, other: 'Stück' } },
    };
    const laptop = { name: 'Laptop', capacity: 1, unit };
    expect(utilizationText(en, laptop, 'Wed', working(8, 8, 4))).toBe('Laptop, Wed: 0.5 of 1 unit booked (50%)');
    expect(utilizationText(en, { ...laptop, capacity: 5 }, 'Wed', working(8, 8, 1.6))).toBe(
      'Laptop, Wed: 1 of 5 units booked (20%)',
    );
    expect(utilizationText(de, laptop, 'Mi.', working(8, 8, 4))).toBe(
      'Laptop, Mi.: 0,5 von 1 Stück gebucht (50\u00a0%)',
    );
  });

  it('reads what is left when the person is partly away', () => {
    expect(utilizationText(en, alice, 'Mon, Jan 11', working(8, 4, 2))).toBe(
      'Alice, Mon, Jan 11: 25 of 50 % booked (50%)',
    );
  });

  it('says Away, a group’s share, and nothing for off', () => {
    expect(utilizationText(en, alice, 'Thu, Dec 10', AWAY)).toBe('Alice, Thu, Dec 10: Away');
    expect(utilizationText(en, { name: 'Engineering' }, 'Wed, Dec 9', working(16, 16, 13.6))).toBe(
      'Engineering, Wed, Dec 9: 85% booked',
    );
    expect(utilizationText(en, alice, 'Sat, Dec 12', OFF)).toBe('');
  });

  it('speaks German', () => {
    expect(utilizationText(de, alice, 'Mi., 9. Dez.', working(8, 8, 9.6))).toBe(
      'Alice, Mi., 9. Dez.: 120 von 100 % gebucht (120\u00a0%)',
    );
    expect(utilizationText(de, alice, 'Do., 10. Dez.', AWAY)).toBe('Alice, Do., 10. Dez.: Abwesend');
    expect(utilizationText(de, { name: 'Engineering' }, 'KW 50', working(16, 16, 13.6))).toBe(
      'Engineering, KW 50: 85\u00a0% gebucht',
    );
  });
});

describe('utilizationAlt (a cell in words, for who can’t see its colour or text)', () => {
  const en = createTranslator('en');
  const de = createTranslator('de');

  it('names the row, the period and the share booked, and says over', () => {
    expect(utilizationAlt(en, 'Alice', 'Wed, Dec 9', working(8, 8, 4.8), 'calm')).toBe('Alice, Wed, Dec 9: 60% booked');
    expect(utilizationAlt(en, 'Alice', 'Wed, Dec 9', working(8, 8, 8), 'full')).toBe('Alice, Wed, Dec 9: 100% booked');
    expect(utilizationAlt(en, 'Alice', 'week 50', working(8, 8, 9.6), 'over')).toBe(
      'Alice, week 50: 120% booked, over capacity',
    );
    expect(utilizationAlt(de, 'Alice', 'KW 50', working(8, 8, 9.6), 'over')).toBe(
      'Alice, KW 50: 120\u00a0% gebucht, überbucht',
    );
  });

  it('says Away, the tentative part, and the units left the cell writes', () => {
    expect(utilizationAlt(en, 'Bob', 'Thu, Dec 10', AWAY, 'away')).toBe('Bob, Thu, Dec 10: Away');
    expect(utilizationAlt(de, 'Bob', 'Do., 10. Dez.', AWAY, 'away')).toBe('Bob, Do., 10. Dez.: Abwesend');
    const maybe = { ...working(8, 8, 4), tentative: 1 };
    expect(utilizationAlt(en, 'Bob', 'Thu, Dec 10', maybe, 'calm')).toBe(
      'Bob, Thu, Dec 10: 50% booked, 25% of it tentative',
    );
    expect(utilizationAlt(de, 'Bob', 'Do., 10. Dez.', maybe, 'calm')).toBe(
      'Bob, Do., 10. Dez.: 50\u00a0% gebucht, davon 25\u00a0% vorläufig',
    );
    expect(utilizationAlt(en, 'Laptops', 'Thu, Dec 10', working(8, 8, 2), 'over', '0 of 5')).toBe(
      'Laptops, Thu, Dec 10: 0 of 5 left, 25% booked, over capacity',
    );
    expect(utilizationAlt(de, 'Laptops', 'Do., 10. Dez.', working(8, 8, 2), 'calm', '3 von 5')).toBe(
      'Laptops, Do., 10. Dez.: 3 von 5 frei, 25\u00a0% gebucht',
    );
  });
});

describe('utilizationCells', () => {
  const data: Utilization = {
    step: 'day',
    time_zone: 'Europe/Berlin',
    buckets: [
      { start: '2027-01-11T00:00:00+01:00', end: '2027-01-12T00:00:00+01:00' },
      { start: '2027-01-12T00:00:00+01:00', end: '2027-01-13T00:00:00+01:00' },
    ],
    resources: [],
  };

  it('puts each bucket at its instant in the display zone', () => {
    const toNewYork = (utc: Date) => wallClock(utc, 'America/New_York');
    const [monday, tuesday] = utilizationCells(data, [working(8, 8, 4), AWAY], toNewYork);
    // Berlin's midnight is 6 PM in New York the evening before.
    expect(monday?.start.getTime()).toBe(wallClock(new Date('2027-01-10T23:00:00Z'), 'America/New_York').getTime());
    expect([monday?.start.getHours(), monday?.end.getHours(), tuesday?.value.state]).toEqual([18, 18, 'away']);
  });

  it('names each bucket by its own first day, as the workspace’s zone writes it (review I3)', () => {
    const toNewYork = (utc: Date) => wallClock(utc, 'America/New_York');
    // Shown from 6 PM the evening before in New York, the cells are still Monday's and Tuesday's.
    expect(utilizationCells(data, [OFF, OFF], toNewYork).map((one) => one.day)).toEqual(['2027-01-11', '2027-01-12']);
  });

  it('pairs buckets with values and stops at the shorter', () => {
    expect(utilizationCells(data, [OFF], (utc) => utc)).toHaveLength(1);
  });
});

describe('utilizationStep (M5 spec §14: the bucket follows the view)', () => {
  it('is a day in the day, week and month views, and a week in the year', () => {
    expect(['day', 'week', 'month', 'year'].map((view) => utilizationStep(view))).toEqual([
      'day',
      'day',
      'day',
      'week',
    ]);
  });
});

describe('UtilizationFeed (M5 spec §14: freshness)', () => {
  const WINDOW = { start: new Date('2027-01-11T00:00:00Z'), end: new Date('2027-01-18T00:00:00Z') };
  const LATER = { start: new Date('2027-01-18T00:00:00Z'), end: new Date('2027-01-25T00:00:00Z') };
  const answer = (step: Utilization['step']): Utilization => ({ step, time_zone: 'UTC', buckets: [], resources: [] });

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads at once when shown, and once 500 ms after the last of a burst of changes', async () => {
    const read = vi.fn(async () => answer('day'));
    const paint = vi.fn();
    const feed = new UtilizationFeed(read, paint);
    feed.show(WINDOW);
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(paint).toHaveBeenCalledTimes(1);

    feed.changed();
    await vi.advanceTimersByTimeAsync(300);
    feed.changed();
    await vi.advanceTimersByTimeAsync(300);
    feed.changed();
    await vi.advanceTimersByTimeAsync(499);
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(read).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenLastCalledWith(WINDOW, expect.any(AbortSignal));
  });

  it('never paints an answer to an older request', async () => {
    const pending: Array<(data: Utilization) => void> = [];
    const read = vi.fn(() => new Promise<Utilization>((resolve) => pending.push(resolve)));
    const paint = vi.fn();
    const feed = new UtilizationFeed(read, paint);
    feed.show(WINDOW);
    feed.show(LATER);
    pending[1]?.(answer('week'));
    pending[0]?.(answer('day'));
    await vi.advanceTimersByTimeAsync(0);
    expect(paint.mock.calls).toEqual([[answer('week'), LATER]]);
  });

  it('tries a failed read once more after 3 s, keeping the cells it shows meanwhile (review I4)', async () => {
    const read = vi.fn().mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce(answer('day'));
    const paint = vi.fn();
    const failed = vi.fn();
    const feed = new UtilizationFeed(read, paint, { failed });
    feed.show(WINDOW);
    await vi.advanceTimersByTimeAsync(2_999);
    expect([read.mock.calls.length, paint.mock.calls.length]).toEqual([1, 0]);
    await vi.advanceTimersByTimeAsync(1);
    expect(paint.mock.calls).toEqual([[answer('day'), WINDOW]]);
    expect(failed).not.toHaveBeenCalled();
  });

  it('paints nothing and reports the failure when the second try fails too, so no stale cells stay', async () => {
    const error = new Error('offline');
    const paint = vi.fn();
    const failed = vi.fn();
    const read = vi.fn(() => Promise.reject(error));
    const feed = new UtilizationFeed(read, paint, { failed });
    feed.show(WINDOW);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(paint.mock.calls).toEqual([[null, WINDOW]]);
    expect(failed.mock.calls).toEqual([[error]]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(read).toHaveBeenCalledTimes(2); // then it waits for the next change
  });

  it('cancels a waiting retry when a change or another window comes', async () => {
    const read = vi.fn().mockRejectedValueOnce(new Error('timeout')).mockResolvedValue(answer('day'));
    const paint = vi.fn();
    const feed = new UtilizationFeed(read, paint);
    feed.show(WINDOW);
    await vi.advanceTimersByTimeAsync(0);
    feed.show(LATER);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(read.mock.calls.map(([window]) => window)).toEqual([WINDOW, LATER]);
    expect(paint.mock.calls).toEqual([[answer('day'), LATER]]);
  });

  it('aborts a read that a newer one or a stop made pointless (review I2)', async () => {
    const signals: AbortSignal[] = [];
    const read = vi.fn((_window: unknown, signal: AbortSignal) => {
      signals.push(signal);
      return new Promise<Utilization>(() => {});
    });
    const feed = new UtilizationFeed(read, vi.fn());
    feed.show(WINDOW);
    feed.show(LATER);
    expect(signals.map((signal) => signal.aborted)).toEqual([true, false]);
    feed.stop();
    expect(signals[1]?.aborted).toBe(true);
  });

  it('stops: no timer, no answer, no reads on changes, until shown again', async () => {
    const pending: Array<(data: Utilization) => void> = [];
    const read = vi.fn(() => new Promise<Utilization>((resolve) => pending.push(resolve)));
    const paint = vi.fn();
    const feed = new UtilizationFeed(read, paint);
    feed.show(WINDOW);
    feed.changed();
    feed.stop();
    pending[0]?.(answer('day'));
    await vi.advanceTimersByTimeAsync(1_000);
    feed.changed();
    await vi.advanceTimersByTimeAsync(1_000);
    expect([read.mock.calls.length, paint.mock.calls.length]).toEqual([1, 0]);
    feed.show(WINDOW);
    expect(read).toHaveBeenCalledTimes(2);
  });
});
