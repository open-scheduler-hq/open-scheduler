/**
 * Days and times in a workspace's zone (part H2 plan, Global Constraints): never the browser's zone or a `Date`'s
 * local fields. Core's `naiveMs` gives an instant's wall clock in a zone as naive milliseconds (read with the UTC
 * getters), `instantOf` the instant of such a wall clock (a skipped one moves forward).
 */
import { naiveMs } from '@open-scheduler/core';

/** Today in `zone`, as `YYYY-MM-DD`. */
export function todayIn(zone: string, now: number = Date.now()): string {
  return new Date(naiveMs(now, zone)).toISOString().slice(0, 10);
}
