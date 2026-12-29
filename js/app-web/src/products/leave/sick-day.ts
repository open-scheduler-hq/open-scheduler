/** The day "Report sick" opens the form on. */
import type { ApiClient } from '@open-scheduler/core';
import { dayIn, dayStart } from '../../admin/zoned';
import { unwrap } from '../../api/problems';

/** How far ahead a working day is looked for. */
const AHEAD_MS = 31 * 86_400_000;

/** How long the form waits for the working days. */
const PATIENCE_MS = 3_000;

/**
 * `today`, or the next day `person` works when they don't work today, by their schedule and public holidays: leave on
 * a day off counts for nothing. Days are those of `zone`. `today` too for someone without a calendar, who works every
 * day, and where their calendar can't be read or takes longer than three seconds: the form says then what the days
 * come to.
 */
export async function firstSickDay(library: ApiClient, person: string, today: string, zone: string): Promise<string> {
  const reads = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve(today), PATIENCE_MS);
  });
  try {
    return await Promise.race([firstWorkingDay(library, person, today, zone, reads.signal), late]);
  } finally {
    clearTimeout(timer);
    reads.abort();
  }
}

async function firstWorkingDay(
  library: ApiClient,
  person: string,
  today: string,
  zone: string,
  signal: AbortSignal,
): Promise<string> {
  try {
    const resource = await unwrap(
      library.GET('/v1/resources/{resource_id}', { params: { path: { resource_id: person } }, signal }),
    );
    const calendar =
      resource.calendar_id ??
      (
        await unwrap(
          library.GET('/v1/resource-types/{resource_type_id}', {
            params: { path: { resource_type_id: resource.resource_type_id } },
            signal,
          }),
        )
      ).calendar_id;
    if (!calendar) return today;
    const from = dayStart(today, zone);
    const to = new Date(Date.parse(from) + AHEAD_MS).toISOString();
    const { working } = await unwrap(
      library.GET('/v1/calendars/{calendar_id}/working-time', {
        params: { path: { calendar_id: calendar }, query: { from, to } },
        signal,
      }),
    );
    const [first] = working;
    return first ? dayIn(first.start, zone) : today;
  } catch {
    return today;
  }
}
