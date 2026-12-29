/**
 * Who is away on days an allocation goes over 100 %, and when. Leave counts in the server's check like any other use of
 * a person's day (8 h of vacation and 4 h allocated are 12 of 8), and its warning doesn't say which is which. The plan's
 * utilization by day does: a day someone is away all of is `away` there. So over such days a page says that, by the
 * person's name, and "over 100 %" stays for the days they are there.
 */
import { type ApiClient, dateFormat, type Translator, type Warning } from '@open-scheduler/core';
import { dayIn, dayStart } from '../../admin/zoned';
import { unwrap } from '../../api/problems';
import { useApi } from '../../api/use-api';
import { useClients } from '../../session/session';
import type { PlanningData, PlanRow } from './data';
import type { CheckLine } from './parts';
import { addDays, daysBetween, earlier, later } from './weeks';

const OVER = 'booking.over_capacity';
/** The core reads at most this many days at a time. */
const MAX_DAYS = 400;

export interface Away {
  /** Who is away on days that go over 100 %; days off between two days away don't end them. */
  people: readonly { name: string; ranges: readonly { first: string; last: string }[] }[];
  /** The warnings about days their person is away on, all of them: nothing else is to say of those. */
  only: ReadonlySet<Warning>;
}

const NOBODY: Away = { people: [], only: new Set() };

/** The days a warning is about, both included, in the plan's zone; null when it isn't about days of a person. */
function spanOf(warning: Warning, zone: string): { person: string; first: string; last: string } | null {
  const { resource_id: person, start, end } = warning.params;
  if (warning.code !== OVER || typeof person !== 'string' || typeof start !== 'string' || typeof end !== 'string') {
    return null;
  }
  return { person, first: dayIn(start, zone), last: dayIn(new Date(Date.parse(end) - 1).toISOString(), zone) };
}

async function readAway(
  library: ApiClient,
  data: PlanningData,
  warnings: readonly Warning[],
  people: readonly PlanRow[],
  signal: AbortSignal,
): Promise<Away> {
  const spans = warnings.flatMap((warning) => {
    const span = spanOf(warning, data.zone);
    return span ? [{ warning, ...span }] : [];
  });
  const [one, ...others] = spans;
  // Before the people are read there is nobody to name: it's asked once they are.
  if (!one || people.length === 0) return NOBODY;
  const first = others.reduce((day, span) => earlier(day, span.first), one.first);
  const after = addDays(
    others.reduce((day, span) => later(day, span.last), one.last),
    1,
  );
  if (daysBetween(first, after) > MAX_DAYS) return NOBODY;
  const found = await unwrap(
    library.GET('/v1/workspaces/{workspace_id}/utilization', {
      params: {
        path: { workspace_id: data.workspace },
        query: {
          from: dayStart(first, data.zone),
          to: dayStart(after, data.zone),
          step: 'day',
          week_start: data.weekStart,
        },
      },
      signal,
    }),
  );
  const days = found.buckets.map((bucket) => dayIn(bucket.start, data.zone));
  const away: { name: string; ranges: { first: string; last: string }[] }[] = [];
  const only = new Set<Warning>();
  for (const person of new Set(spans.map((span) => span.person))) {
    // The warning has the person's id alone.
    const name = people.find((row) => row.id === person)?.name;
    const values = found.resources.find((resource) => resource.resource_id === person)?.values;
    if (!name || !values) continue;
    const states = days.flatMap((day, index) => {
      const state = values[index]?.state;
      return state === undefined || state === 'off' ? [] : [{ day, away: state === 'away' }];
    });
    const theirs = spans.filter((span) => span.person === person);
    const ranges: { first: string; last: string }[] = [];
    let open: { first: string; last: string } | null = null;
    for (const { day, away } of states) {
      if (!away || !theirs.some((span) => span.first <= day && day <= span.last)) open = null;
      else if (open) open.last = day;
      else {
        open = { first: day, last: day };
        ranges.push(open);
      }
    }
    if (ranges.length === 0) continue;
    away.push({ name, ranges });
    for (const { warning, first, last } of theirs) {
      const its = states.filter(({ day }) => first <= day && day <= last);
      if (its.length > 0 && its.every((state) => state.away)) only.add(warning);
    }
  }
  return { people: away, only };
}

/**
 * Who of `people` is away on the days of `warnings` (the same array each time, until there are others): nobody until it
 * is read, nor when it can't be. The warnings then still say what the server found.
 */
export function useAway(data: PlanningData, warnings: readonly Warning[], people: readonly PlanRow[]): Away {
  const { library } = useClients();
  const read = useApi(
    async (signal) => ({ of: warnings, away: await readAway(library, data, warnings, people, signal) }),
    [library, data, warnings, people],
  );
  return read.data?.of === warnings ? read.data.away : NOBODY;
}

/** "Alice is away on planned days: Mar 16 – 17, 2027.", a sentence for each person. */
export function awayTexts(away: Away, t: Translator['t'], tag: string): string[] {
  const format = dateFormat(tag, { dateStyle: 'medium', timeZone: 'UTC' });
  const at = (day: string) => new Date(`${day}T00:00:00Z`);
  const list = new Intl.ListFormat(tag, { type: 'conjunction' });
  return away.people.map(({ name, ranges }) =>
    t('app.planning.shared.awayOn', {
      name,
      days: list.format(ranges.map(({ first, last }) => format.formatRange(at(first), at(last)))),
    }),
  );
}

/** The warnings of a dry run as a form's lines, then who is away. */
export function warningLines(warnings: readonly Warning[], away: Away, t: Translator['t'], tag: string): CheckLine[] {
  const texts = warnings.filter((warning) => !away.only.has(warning)).map((warning) => t(warning.code, warning.params));
  return [...texts, ...awayTexts(away, t, tag)].map((text) => ({ text, tone: 'warning' }));
}
