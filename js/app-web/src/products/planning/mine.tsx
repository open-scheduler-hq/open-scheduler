/**
 * My schedule (M10 spec §7.2): this week and next for the signed-in person, their person in the plan: each day of the
 * plan's zone with each project they're allocated to and its hours that day, and the day's whole when there are more;
 * a day without working time in their calendar (a weekend, a holiday) is off, and one they're away all of (leave) says
 * so. The hours are the engine's, as the Schedule's strip counts them (M5 spec §13.2): an amount's share of the
 * person's capacity times the day's working hours, so 6 of 8 is 3 h on a 4-hour Friday. A day the strip shows over
 * 100 % says so in words: "10 h of 8 h: too much". The days come from the plan's utilization by day; an account that is
 * nobody in People is told so (people/not-in-people.tsx).
 *
 * "Earlier" and "Later" go on by two weeks. When the two shown hold nothing, a line says what comes next, up to a year
 * on. "Subscribe" makes a calendar feed of the same allocations.
 */

import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { type Booking, type UtilizationValue, utilizationLevel } from '@open-scheduler/core';
import { useId, useState } from 'react';
import { dayIn, dayStart, todayIn } from '../../admin/zoned';
import { unwrap } from '../../api/problems';
import { useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { NotInPeople } from '../../people/not-in-people';
import { readAll } from '../../reads/pages';
import { Rows, StatusChip } from '../../reads/rows';
import { useClients } from '../../session/session';
import { Actions } from '../../ui/actions';
import { Beside } from '../../ui/beside';
import { Coloured } from '../../ui/coloured';
import { Empty } from '../../ui/empty';
import { Loaded } from '../../ui/loaded';
import { Page } from '../../ui/page';
import { Tag } from '../../ui/tag';
import type { BuiltinPageProps } from '../builtin';
import { Subscribe } from '../parts/subscribe';
import { type PlanningData, usePlanning } from './data';
import { Plain } from './parts';
import { addDays, later, weekStartOf } from './weeks';

/** Hours as the pages write them: to the hundredth. */
const hundredths = (hours: number) => Math.round(hours * 100) / 100;

/** The days one page shows: two weeks. */
const PAGE = 14;
/** How far on what comes next is looked for: a year, in whole weeks. */
const AHEAD = 53 * 7;

/** How the page writes a day: "Monday, March 8". */
const dayFormat = (tag: string) =>
  new Intl.DateTimeFormat(tag, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
const asDate = (day: string) => new Date(`${day}T00:00:00Z`);

/**
 * An allocation's hours on a day, as the engine counts them: its amount's share of the person's capacity times the
 * day's working hours (`present`), all of them without an amount. A day the plan didn't answer for shows the amount as
 * it is (or the capacity); a day away, none.
 */
function hoursOn(
  amount: number | null | undefined,
  capacity: number | null,
  value: UtilizationValue | undefined,
): number | null {
  if (!value) return amount ?? capacity;
  if (value.state !== 'working') return null;
  if (amount === null || amount === undefined) return value.present;
  return capacity ? (amount / capacity) * value.present : amount;
}

export function MySchedulePage(props: BuiltinPageProps) {
  const { t } = useI18n();
  const plan = usePlanning(props.organization, props.workspace);
  return (
    <Page
      title={props.title}
      actions={
        // Nobody in People is planned for nothing: their feed would stay empty.
        plan.data?.ownPerson && (
          <Subscribe
            organization={props.organization}
            workspace={props.workspace}
            name={props.title}
            intro={t('app.planning.mine.feed')}
          />
        )
      }
    >
      <Loaded loading={plan.loading && !plan.data} problem={plan.problem} reload={plan.reload}>
        {plan.data &&
          (plan.data.ownPerson === null ? (
            <NotInPeople organization={props.organization} text={t('app.planning.mine.notInPeople')} />
          ) : (
            <Weeks workspace={props.workspace} data={plan.data} own={plan.data.ownPerson} />
          ))}
      </Loaded>
    </Page>
  );
}

interface Schedule {
  /** The first day shown. */
  first: string;
  allocations: Booking[];
  /** With nothing planned on the days shown: the allocation that comes next, and its first day after them. */
  next: { booking: Booking; day: string } | null;
  /** Each day's utilization, by day, as the Schedule's strip reads it; a day not in it counts as working. */
  days: ReadonlyMap<string, UtilizationValue>;
  /** The person's hours a day: an amount is a share of them. */
  capacity: number | null;
}

/** Whether any of the days shown that isn't a day off has an allocation. */
function isPlanned(found: Pick<Schedule, 'first' | 'allocations' | 'days'>, zone: string): boolean {
  return Array.from({ length: PAGE }, (_, index) => addDays(found.first, index)).some(
    (day) => found.days.get(day)?.state !== 'off' && allocationsOn(found.allocations, day, zone).length > 0,
  );
}

function allocationsOn(allocations: readonly Booking[], day: string, zone: string): Booking[] {
  const start = Date.parse(dayStart(day, zone));
  const end = Date.parse(dayStart(addDays(day, 1), zone));
  return allocations.filter((booking) => Date.parse(booking.start) < end && Date.parse(booking.end) > start);
}

function Weeks(props: { workspace: string; data: PlanningData; own: string }) {
  const { t, tag } = useI18n();
  const { library } = useClients();
  const { data, own } = props;
  const today = todayIn(data.zone);
  const thisWeek = weekStartOf(today, data.weekStart);
  /** How many pages after this week's, or before it. */
  const [page, setPage] = useState(0);
  const first = addDays(thisWeek, page * PAGE);
  const read = useApi(
    async (signal): Promise<Schedule> => {
      const from = dayStart(first, data.zone);
      const after = addDays(first, PAGE);
      const to = dayStart(after, data.zone);
      const planned = (from: string, to: string) =>
        readAll((cursor) =>
          unwrap(
            library.GET('/v1/bookings', {
              params: {
                query: {
                  workspace_id: props.workspace,
                  resource_id: own,
                  from,
                  to,
                  status: ['requested', 'confirmed'],
                  ...(cursor ? { cursor } : {}),
                },
              },
              signal,
            }),
          ),
        );
      const [allocations, days] = await Promise.all([
        planned(from, to),
        unwrap(
          library.GET('/v1/workspaces/{workspace_id}/utilization', {
            params: {
              path: { workspace_id: props.workspace },
              query: { from, to, step: 'day', week_start: data.weekStart },
            },
            signal,
          }),
        ),
      ]);
      const mine = days.resources.find((resource) => resource.resource_id === own);
      const values = new Map<string, UtilizationValue>();
      days.buckets.forEach((bucket, index) => {
        const value = mine?.values[index];
        if (value) values.set(dayIn(bucket.start, data.zone), value);
      });
      const found = { first, allocations, days: values, capacity: mine?.capacity ?? null };
      // On weeks that are over, what comes after them isn't next any more.
      if (after <= thisWeek || isPlanned(found, data.zone)) return { ...found, next: null };
      // The server lists them in the order they were made.
      const [booking] = (await planned(to, dayStart(addDays(after, AHEAD), data.zone))).sort(
        (a, b) => Date.parse(a.start) - Date.parse(b.start),
      );
      // One that reaches back over days off counts from the first day after the two weeks.
      const start = booking ? dayIn(booking.start, data.zone) : after;
      return { ...found, next: booking ? { booking, day: later(start, after) } : null };
    },
    [library, props.workspace, own, first, thisWeek, data],
  );
  const titleOf = (week: string) => {
    if (week === thisWeek) return t('app.planning.mine.thisWeek');
    if (week === addDays(thisWeek, 7)) return t('app.planning.mine.nextWeek');
    const year = week.slice(0, 4) === today.slice(0, 4) ? {} : ({ year: 'numeric' } as const);
    const named = new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'long', ...year, timeZone: 'UTC' });
    const day = named.format(asDate(week));
    return t('app.planning.mine.weekOf', { day });
  };
  // The weeks as they were read: while others are being read, these stay, under their own titles.
  const found = read.data;
  return (
    <>
      <Box sx={{ mb: 2.5 }}>
        <Actions>
          <Button onClick={() => setPage(0)}>{t('app.planning.mine.thisWeek')}</Button>
          <Button onClick={() => setPage(page - 1)}>{t('app.planning.mine.earlier')}</Button>
          <Button onClick={() => setPage(page + 1)}>{t('app.planning.mine.later')}</Button>
        </Actions>
      </Box>
      <Loaded loading={read.loading && !found} problem={read.problem} reload={read.reload}>
        {found && (
          <>
            {found.next && (
              <Typography sx={{ mb: 2.5 }}>
                {t('app.planning.mine.next', {
                  project: data.projects.get(found.next.booking.booking_type_id)?.name ?? t('app.names.unknown'),
                  day: dayFormat(tag).format(asDate(found.next.day)),
                })}
              </Typography>
            )}
            <Beside sx={{ rowGap: 4 }}>
              {[found.first, addDays(found.first, 7)].map((week) => (
                <Week key={week} title={titleOf(week)} first={week} today={today} data={data} own={own} found={found} />
              ))}
            </Beside>
          </>
        )}
      </Loaded>
    </>
  );
}

interface Planned {
  id: string;
  project: string;
  color: string | null;
  hours: number | null;
  tentative: boolean;
  requested: boolean;
}

function Week(props: {
  title: string;
  first: string;
  today: string;
  data: PlanningData;
  own: string;
  found: Schedule;
}) {
  const { t, tag } = useI18n();
  const id = useId();
  const { data, found } = props;
  const named = dayFormat(tag);
  const days = Array.from({ length: 7 }, (_, index) => {
    const day = addDays(props.first, index);
    const value = found.days.get(day);
    const planned = allocationsOn(found.allocations, day, data.zone)
      .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
      .map((booking): Planned => {
        const project = data.projects.get(booking.booking_type_id);
        return {
          id: booking.id,
          project: project?.name ?? t('app.names.unknown'),
          color: project?.color ?? null,
          hours: hoursOn(
            booking.resources.find((resource) => resource.resource_id === props.own)?.amount,
            found.capacity,
            value,
          ),
          tentative: booking.tentative === true,
          requested: booking.status === 'requested',
        };
      });
    return { day, state: value?.state ?? 'working', value, planned };
  });
  const any = days.some((day) => day.state !== 'off' && day.planned.length > 0);
  return (
    <section aria-labelledby={id}>
      <Typography variant="h2" id={id} sx={{ mb: 1.5 }}>
        {props.title}
      </Typography>
      {any ? (
        <Rows>
          {days.map(({ day, state, value, planned }) => {
            const total = planned.reduce((sum, each) => sum + (each.hours ?? 0), 0);
            // Over as the strip decides, in its hours and said in words: the line's colour only repeats it.
            const over = value !== undefined && utilizationLevel(value) === 'over';
            return (
              <li key={day} data-day={day} aria-current={day === props.today ? 'date' : undefined}>
                <Box
                  sx={{
                    flex: { xs: '1 1 100%', sm: '0 0 17rem' },
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    columnGap: 1,
                    // The days off stand back.
                    color: state === 'off' ? 'text.secondary' : 'text.primary',
                  }}
                >
                  <Typography variant="subtitle1" component="h3" sx={state === 'off' ? { fontWeight: 400 } : undefined}>
                    {named.format(asDate(day))}
                  </Typography>
                  {day === props.today && <Tag tone="primary">{t('app.planning.mine.today')}</Tag>}
                  {state === 'away' && <Tag>{t('app.planning.mine.away')}</Tag>}
                </Box>
                {state === 'off' ? (
                  <Typography sx={{ color: 'text.secondary' }}>{t('app.planning.mine.dayOff')}</Typography>
                ) : (
                  <Box sx={{ flex: '1 1 16rem', minWidth: 0, display: 'grid', gap: 0.5 }}>
                    {planned.length === 0 ? (
                      <Typography sx={{ color: 'text.secondary' }}>{t('app.planning.mine.free')}</Typography>
                    ) : (
                      <Plain>
                        {planned.map((each) => (
                          <Box
                            component="li"
                            key={each.id}
                            sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1 }}
                          >
                            <Coloured color={each.color}>{each.project}</Coloured>
                            {each.hours !== null && (
                              <Box component="span" sx={{ color: 'text.secondary' }}>
                                {t('app.planning.shared.hours', { hours: hundredths(each.hours) })}
                              </Box>
                            )}
                            {each.tentative && <Tag tone="warning">{t('app.planning.shared.status.tentative')}</Tag>}
                            {each.requested && <StatusChip status="requested" />}
                          </Box>
                        ))}
                      </Plain>
                    )}
                    {over && value ? (
                      <Typography className="planning-day-over" sx={{ color: 'error.main', fontWeight: 600 }}>
                        {t('app.planning.mine.over', {
                          hours: hundredths(value.booked),
                          working: hundredths(value.available),
                        })}
                      </Typography>
                    ) : (
                      planned.length > 1 &&
                      state === 'working' && (
                        <Typography>{t('app.planning.mine.total', { hours: hundredths(total) })}</Typography>
                      )
                    )}
                  </Box>
                )}
              </li>
            );
          })}
        </Rows>
      ) : (
        <Empty title={t('app.planning.mine.nothing')} />
      )}
    </section>
  );
}
