/**
 * Time zones for the timeline (M2 spec §2.3, §10.2).
 *
 * Bryntum Community has no time zones: it lays out Dates in the browser's own zone. So a time goes to it as a Date
 * whose local fields show the display zone's wall clock (`wallClock`), and comes back with `fromWallClock`.
 *
 * Inside this module a wall clock is a "naive" number: the milliseconds `Date.UTC` gives for its fields. No DST gap or
 * repeat can disturb it, which the browser's own Dates can't promise.
 */

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

const formats = new Map<string, Intl.DateTimeFormat>();

function format(zone: string): Intl.DateTimeFormat {
  let found = formats.get(zone);
  if (found === undefined) {
    found = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formats.set(zone, found);
  }
  return found;
}

/** `Date.UTC` for every year (it reads the years 0–99 as 1900–1999). */
function utcFields(year: number, month: number, day: number, hour: number, minute: number, second: number, ms: number) {
  const date = new Date(0);
  date.setUTCFullYear(year, month, day);
  date.setUTCHours(hour, minute, second, ms);
  return date.getTime();
}

/** The wall clock of the instant `utc` (milliseconds) in `zone`, as a naive number. */
export function naiveMs(utc: number, zone: string): number {
  const fields: Record<string, number> = {};
  for (const part of format(zone).formatToParts(new Date(utc))) {
    if (part.type !== 'literal') fields[part.type] = Number(part.value);
  }
  const ms = ((utc % 1000) + 1000) % 1000;
  const hour = fields.hour === 24 ? 0 : (fields.hour ?? 0); // engines that ignore hourCycle say 24 for midnight
  return utcFields(
    fields.year ?? 1970,
    (fields.month ?? 1) - 1,
    fields.day ?? 1,
    hour,
    fields.minute ?? 0,
    fields.second ?? 0,
    ms,
  );
}

/**
 * The instant (milliseconds) whose wall clock in `zone` is `naive`. Of a repeated time, the first; a time inside a gap
 * moves forward by the gap (spec §2.3): both what Python's `zoneinfo` does with `fold=0`.
 */
export function instantOf(naive: number, zone: string): number {
  const before = naiveMs(naive - DAY_MS, zone) - (naive - DAY_MS); // the offset in force a day before
  const after = naiveMs(naive + DAY_MS, zone) - (naive + DAY_MS); // and a day after
  const fits = [naive - before, naive - after].filter((utc) => naiveMs(utc, zone) === naive);
  return fits.length > 0 ? Math.min(...fits) : naive - before;
}

/**
 * The instant `at` (milliseconds) moved as far as `from` is from `to` by the clock in `zone`: 11:00 stays 11:00 days
 * later, also where the clocks change in between.
 */
export function movedByClock(at: number, from: number, to: number, zone: string): number {
  return from === to ? at : instantOf(naiveMs(at, zone) + naiveMs(to, zone) - naiveMs(from, zone), zone);
}

/** A Date whose local fields show the wall clock of `utc` in `zone`, for Bryntum. */
export function wallClock(utc: Date, zone: string): Date {
  const naive = new Date(naiveMs(utc.getTime(), zone));
  const local = new Date(0);
  local.setFullYear(naive.getUTCFullYear(), naive.getUTCMonth(), naive.getUTCDate());
  local.setHours(naive.getUTCHours(), naive.getUTCMinutes(), naive.getUTCSeconds(), naive.getUTCMilliseconds());
  return local;
}

/** The instant whose wall clock in `zone` the local fields of `local` show: `wallClock`'s inverse. */
export function fromWallClock(local: Date, zone: string): Date {
  const naive = utcFields(
    local.getFullYear(),
    local.getMonth(),
    local.getDate(),
    local.getHours(),
    local.getMinutes(),
    local.getSeconds(),
    local.getMilliseconds(),
  );
  return new Date(instantOf(naive, zone));
}

/** Whether the platform knows `zone`, an IANA name such as `Europe/Berlin`. */
export function isZone(zone: string): boolean {
  if (zone.trim() === '') return false;
  try {
    format(zone);
    return true;
  } catch {
    return false;
  }
}

/** The browser's zone. */
export function browserZone(): string {
  return new Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/**
 * The zone a timeline shows (spec §10.2): the `time-zone` attribute's, `local` for the browser's, and otherwise (no
 * attribute, or one the platform doesn't know) the workspace's.
 */
export function displayZone(attribute: string | null | undefined, workspaceZone: string): string {
  const wanted = attribute?.trim() ?? '';
  if (wanted.toLowerCase() === 'local') return browserZone();
  return isZone(wanted) ? wanted : workspaceZone;
}
