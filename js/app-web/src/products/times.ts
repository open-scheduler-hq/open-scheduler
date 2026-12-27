/**
 * A product's times (M10 spec §6.3): picked and shown as a day and a time in the product's own zone, never the
 * browser's; the server gets instants.
 *
 * - `instantOf`: a local day and time in a zone, as a UTC instant. A time the clock change skips is read as the next
 *   time that exists (Berlin's 02:30 on its spring change: 03:00); a time that happens twice, as the first.
 * - `localOf`: the way back, an instant's day and time in a zone, to the minute.
 * - `movedAlong`: a day and time moved as far as another one was, by the clock: 11:00 stays 11:00 the day after, also
 *   where the clocks change in between.
 */
import { naiveMs, instantOf as zonedInstant } from '@open-scheduler/core';

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** `day` (`YYYY-MM-DD`) and `time` (`HH:mm`) as a naive instant (its fields read with the UTC getters). */
function naiveOf(day: string, time: string): number {
  const date = DAY.exec(day);
  const clock = TIME.exec(time);
  if (!date || !clock) throw new Error(`not a day and a time: ${day} ${time}`);
  const [year, month, dayOfMonth] = date.slice(1).map(Number) as [number, number, number];
  const [hour, minute] = clock.slice(1).map(Number) as [number, number];
  const naive = Date.UTC(year, month - 1, dayOfMonth, hour, minute);
  if (new Date(naive).toISOString().slice(0, 10) !== day) throw new Error(`not a day: ${day}`);
  return naive;
}

/** The offset in force at `utc` in `zone`, in milliseconds. */
const offsetAt = (utc: number, zone: string): number => naiveMs(utc, zone) - utc;

/** The instant (ISO, UTC) of `time` on `day` in `zone`. */
export function instantOf(day: string, time: string, zone: string): string {
  const naive = naiveOf(day, time);
  const found = zonedInstant(naive, zone);
  const gap = naiveMs(found, zone) - naive;
  if (gap <= 0) return new Date(found).toISOString();
  // Skipped: the clock jumps at an instant in (found - gap, found]; the first with the later offset is when it
  // starts again, the next time that exists.
  const after = offsetAt(found, zone);
  let low = found - gap;
  let high = found;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (offsetAt(middle, zone) === after) high = middle;
    else low = middle;
  }
  return new Date(high).toISOString();
}

/** `instant`'s day (`YYYY-MM-DD`) and time (`HH:mm`) in `zone`. */
export function localOf(instant: string, zone: string): { day: string; time: string } {
  const at = Date.parse(instant);
  if (Number.isNaN(at)) throw new Error(`not an instant: ${instant}`);
  const shown = new Date(naiveMs(at, zone)).toISOString();
  return { day: shown.slice(0, 10), time: shown.slice(11, 16) };
}

interface Local {
  day: string;
  time: string;
}

/** `at`, moved by what lies between `from` and `to` on the clock. All three are whole days and times. */
export function movedAlong(at: Local, from: Local, to: Local): Local {
  const moved = naiveOf(at.day, at.time) + naiveOf(to.day, to.time) - naiveOf(from.day, from.time);
  const shown = new Date(moved).toISOString();
  return { day: shown.slice(0, 10), time: shown.slice(11, 16) };
}
