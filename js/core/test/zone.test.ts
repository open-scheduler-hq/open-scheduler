/**
 * Display-zone conversion (M2 spec §2.3, §10.2). `pnpm test:zones` runs this file in four process zones; the expected
 * values come from `Intl` alone, so they hold in every one of them.
 */
import { describe, expect, it } from 'vitest';
import { displayZone, fromWallClock, isZone, wallClock } from '../src/time/zone';

const MINUTE = 60_000;

const formats = new Map<string, Intl.DateTimeFormat>();

/** The wall clock of `utc` in `zone`, as `YYYY-MM-DD HH:MM`, read with Intl only. */
function fields(utc: Date, zone: string): string {
  let format = formats.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
    formats.set(zone, format);
  }
  const parts = Object.fromEntries(format.formatToParts(utc).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

/** What a browser-local Date shows. */
function shown(local: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())} ${pad(local.getHours())}:${pad(local.getMinutes())}`;
}

/** The earliest instant up to two hours before `utc` that shows the same wall clock: the first of a repeat. Clocks
 * go back by whole half hours, so those are the only instants to try. */
function firstOccurrence(utc: Date, zone: string): Date {
  const wall = fields(utc, zone);
  for (let back = 120; back > 0; back -= 30) {
    const candidate = new Date(utc.getTime() - back * MINUTE);
    if (fields(candidate, zone) === wall) return candidate;
  }
  return utc;
}

const DST_DAYS: [string, string, string][] = [
  ['Europe/Berlin', '2027-03-27T22:00:00Z', '2027-03-28T23:00:00Z'],
  ['Europe/Berlin', '2027-10-30T22:00:00Z', '2027-10-31T23:00:00Z'],
  ['America/New_York', '2027-03-14T04:00:00Z', '2027-03-15T05:00:00Z'],
  ['America/New_York', '2027-11-07T03:00:00Z', '2027-11-08T06:00:00Z'],
  ['Australia/Lord_Howe', '2026-10-03T13:00:00Z', '2026-10-04T14:00:00Z'], // clocks jump 30 minutes
  ['Australia/Lord_Howe', '2027-04-03T12:30:00Z', '2027-04-04T13:30:00Z'], // and go back 30 minutes
];

describe('wallClock and fromWallClock', () => {
  it.each(DST_DAYS)('round trip every minute of a DST day in %s from %s', (zone, from, to) => {
    let browserGaps = 0;
    for (let t = Date.parse(from); t < Date.parse(to); t += MINUTE) {
      const utc = new Date(t);
      const local = wallClock(utc, zone);
      if (shown(local) !== fields(utc, zone)) {
        browserGaps += 1; // the process's own clocks skip this time: the known limit of spec §10.2
        continue;
      }
      const back = fromWallClock(local, zone);
      expect(back.toISOString(), `${zone} ${utc.toISOString()}`).toBe(firstOccurrence(utc, zone).toISOString());
    }
    expect(browserGaps).toBeLessThanOrEqual(60);
  });

  it('shows the zone’s wall clock in the Date’s own fields', () => {
    expect(shown(wallClock(new Date('2026-12-14T08:00:00Z'), 'Europe/Berlin'))).toBe('2026-12-14 09:00');
    expect(shown(wallClock(new Date('2026-12-14T08:00:00Z'), 'Asia/Kolkata'))).toBe('2026-12-14 13:30');
    const precise = wallClock(new Date('2026-12-14T08:00:12.345Z'), 'Europe/Berlin');
    expect([precise.getSeconds(), precise.getMilliseconds()]).toEqual([12, 345]);
  });

  it('moves a time inside a gap forward by the gap', () => {
    // Berlin, 2027-03-28: clocks jump from 02:00 to 03:00, so 02:30 means 03:30 CEST.
    expect(fromWallClock(new Date(2027, 2, 28, 2, 30), 'Europe/Berlin').toISOString()).toBe('2027-03-28T01:30:00.000Z');
  });

  it('takes the first of a repeated time', () => {
    // Berlin, 2027-10-31: clocks go back from 03:00 to 02:00; 02:30 is first 00:30Z, then 01:30Z.
    expect(fromWallClock(new Date(2027, 9, 31, 2, 30), 'Europe/Berlin').toISOString()).toBe('2027-10-31T00:30:00.000Z');
  });

  it('keeps seconds and milliseconds', () => {
    expect(fromWallClock(new Date(2026, 11, 14, 9, 0, 12, 345), 'Europe/Berlin').toISOString()).toBe(
      '2026-12-14T08:00:12.345Z',
    );
  });

  it('works for the first and last years', () => {
    const early = new Date('0002-01-01T00:00:00Z');
    expect(fromWallClock(wallClock(early, 'UTC'), 'UTC').toISOString()).toBe(early.toISOString());
    const late = new Date('9998-12-31T12:00:00Z');
    expect(fromWallClock(wallClock(late, 'Asia/Tokyo'), 'Asia/Tokyo').toISOString()).toBe(late.toISOString());
  });
});

describe('isZone and displayZone', () => {
  it('knows the IANA zones the platform knows', () => {
    expect(['Europe/Berlin', 'UTC', 'Asia/Kolkata'].map(isZone)).toEqual([true, true, true]);
    expect(['Mars/Olympus_Mons', '', 'local'].map(isZone)).toEqual([false, false, false]);
  });

  it('shows the workspace’s zone unless the attribute names another, or `local` for the browser’s', () => {
    const browser = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(displayZone(null, 'Europe/Berlin')).toBe('Europe/Berlin');
    expect(displayZone('Asia/Kolkata', 'Europe/Berlin')).toBe('Asia/Kolkata');
    expect(displayZone('local', 'Europe/Berlin')).toBe(browser);
    expect(displayZone(' Local ', 'Europe/Berlin')).toBe(browser);
    expect(displayZone('Mars/Olympus_Mons', 'Europe/Berlin')).toBe('Europe/Berlin');
    expect(displayZone('', 'Europe/Berlin')).toBe('Europe/Berlin');
  });
});

describe('naiveMs and instantOf from the package (M7 part H2 plan, decision 13)', () => {
  it('are exported, and turn a wall clock in a zone into its instant and back', async () => {
    const core = await import('../src');
    const naive = Date.UTC(2026, 2, 29, 2, 30); // 02:30 on 2026-03-29: Berlin skips it, New York doesn't
    const instant = core.instantOf(naive, 'America/New_York');
    expect(new Date(instant).toISOString()).toBe('2026-03-29T06:30:00.000Z');
    expect(core.naiveMs(instant, 'America/New_York')).toBe(naive);
  });
});
