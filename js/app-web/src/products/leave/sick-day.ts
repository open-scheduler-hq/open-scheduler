/** The day "Report sick" opens the form on. */
import type { ApiClient } from '@open-scheduler/core';
import { dayIn, dayStart } from '../../admin/zoned';
import { unwrap } from '../../api/problems';

/** How far ahead a working day is looked for. */
const AHEAD_MS = 31 * 86_400_000;

/**
 * `today`, or the next day `person` works when they don't work today, by their schedule and public holidays: leave on
 * a day off counts for nothing. Days are those of `zone`. `today` too for someone without a calendar, who works every
 * day, and where their calendar can't be read: the form says then what the days come to.
 */
export async function firstSickDay(library: ApiClient, person: string, today: string, zone: string): Promise<string> {
  try {
    const resource = await unwrap(
      library.GET('/v1/resources/{resource_id}', { params: { path: { resource_id: person } } }),
    );
    const calendar =
      resource.calendar_id ??
      (
        await unwrap(
          library.GET('/v1/resource-types/{resource_type_id}', {
            params: { path: { resource_type_id: resource.resource_type_id } },
          }),
        )
      ).calendar_id;
    if (!calendar) return today;
    const from = dayStart(today, zone);
    const to = new Date(Date.parse(from) + AHEAD_MS).toISOString();
    const { working } = await unwrap(
      library.GET('/v1/calendars/{calendar_id}/working-time', {
        params: { path: { calendar_id: calendar }, query: { from, to } },
      }),
    );
    const [first] = working;
    return first ? dayIn(first.start, zone) : today;
  } catch {
    return today;
  }
}
