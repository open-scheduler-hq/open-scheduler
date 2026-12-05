/**
 * Which of the calendar's entries are all-day (M5 spec §11.2, Decision 5): a `day` type's bookings, and a `half_day`
 * type's that start and end at midnight, whole days. An entry whose type the calendar doesn't know (`undefined`: another
 * workspace's booking, a private or busy block) is all-day when it spans whole days too. Only while the calendar shows
 * the workspace's zone, whose days they are made of: in another zone they're timed, at that zone's times. `start` and
 * `end` are wall-clock times in the zone the calendar shows, as its stores hold them.
 */
export function isAllDay(granularity: string | undefined, start: Date, end: Date, workspaceZone: boolean): boolean {
  if (!workspaceZone) return false;
  if (granularity === 'day') return true;
  const wholeDays = atMidnight(start) && atMidnight(end);
  return (granularity === 'half_day' || granularity === undefined) && wholeDays;
}

function atMidnight(time: Date): boolean {
  return time.getHours() === 0 && time.getMinutes() === 0 && time.getSeconds() === 0 && time.getMilliseconds() === 0;
}
