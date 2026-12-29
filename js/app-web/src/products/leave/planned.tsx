/**
 * The days of a leave on which the person has something else already, in the request form: the server's
 * `booking.over_capacity`, which counts hours and doesn't say of what. Leave they have on those days is read, so that a
 * day of illness in a vacation isn't called a project; what is left is Resource planning's. A reader who isn't
 * shown a colleague's private leave (sick leave) reads neither word for what is left, whichever it is.
 */
import type { Schemas } from '@open-scheduler/core';
import { unwrap } from '../../api/problems';
import { useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { readAll } from '../../reads/pages';
import { useClients } from '../../session/session';
import { dayRange } from '../../ui/when';
import { daysOf } from './dates';

type Warning = Schemas['WarningOut'];

/** From one instant to another, in milliseconds. */
type Stretch = readonly [number, number];

/** `stretches` in order, those that touch as one. */
function joined(stretches: readonly Stretch[]): Stretch[] {
  const found: Stretch[] = [];
  for (const [from, to] of [...stretches].sort((a, b) => a[0] - b[0])) {
    const last = found.at(-1);
    if (last && from <= last[1]) found[found.length - 1] = [last[0], Math.max(last[1], to)];
    else found.push([from, to]);
  }
  return found;
}

/** What `a` and `b` have in common. */
const common = (a: readonly Stretch[], b: readonly Stretch[]): Stretch[] =>
  a.flatMap(([from, to]) =>
    b.flatMap(([start, end]): Stretch[] =>
      Math.max(from, start) < Math.min(to, end) ? [[Math.max(from, start), Math.min(to, end)]] : [],
    ),
  );

/** `a` without `b`. */
const without = (a: readonly Stretch[], b: readonly Stretch[]): Stretch[] =>
  b.reduce<Stretch[]>(
    (rest, [start, end]) =>
      rest.flatMap(([from, to]) =>
        (
          [
            [from, Math.min(to, start)],
            [Math.max(from, end), to],
          ] as const
        ).filter(([low, high]) => low < high),
      ),
    [...a],
  );

export const isPlanned = (warning: Warning) => warning.code === 'booking.over_capacity';

/**
 * What `warnings` (`isPlanned`) say, in Leave's words; none until it's known what the person has on those days, and who
 * they are. `name`: whose leave it is, null for the reader's own. `seesAll`: a colleague's private leave too.
 * `except`: the leave being changed.
 */
export function usePlanned(
  warnings: readonly Warning[],
  of: {
    workspace: string;
    zone: string;
    name: string | null | undefined;
    seesAll: boolean;
    except?: string | undefined;
  },
): string[] {
  const { t, tag } = useI18n();
  const { library } = useClients();
  const { workspace, zone, name, seesAll, except } = of;
  const person = warnings[0]?.params.resource_id;
  const spans = joined(
    warnings.map(({ params }) => [Date.parse(String(params.start)), Date.parse(String(params.end))] as const),
  );
  const asked = warnings.length > 0 ? JSON.stringify([person, spans, except]) : null;
  const read = useApi(
    async (signal) => {
      if (asked === null) return null;
      const items = await readAll((cursor) =>
        unwrap(
          library.GET('/v1/bookings', {
            params: {
              query: {
                workspace_id: workspace,
                resource_id: String(person),
                status: ['requested', 'confirmed'],
                from: new Date(spans[0]?.[0] ?? 0).toISOString(),
                to: new Date(spans.at(-1)?.[1] ?? 0).toISOString(),
                ...(cursor ? { cursor } : {}),
              },
            },
            signal,
          }),
        ),
      );
      const leave = items.filter((item) => item.id !== except);
      return { asked, leave: joined(leave.map((item) => [Date.parse(item.start), Date.parse(item.end)] as const)) };
    },
    [library, workspace, asked],
  );

  if (asked === null) return [];
  if (read.problem) return warnings.map((warning) => t(warning.code, warning.params));
  if (read.data?.asked !== asked || name === undefined) return [];
  const say = (key: 'project' | 'leave' | 'busy', stretches: readonly Stretch[]) => {
    if (stretches.length === 0) return [];
    const days = stretches.map(([from, to]) => {
      const { first, last } = daysOf(new Date(from).toISOString(), new Date(to).toISOString(), zone);
      return dayRange(first, last, tag);
    });
    const list = new Intl.ListFormat(tag, { type: 'conjunction' }).format(days);
    return [t(`app.leave.request.${key}${name === null ? '' : 'Of'}`, { days: list, name: name ?? '' })];
  };
  const { leave } = read.data;
  const rest = name === null || seesAll ? 'project' : 'busy';
  return [...say('leave', joined(common(spans, leave))), ...say(rest, without(spans, leave))];
}
