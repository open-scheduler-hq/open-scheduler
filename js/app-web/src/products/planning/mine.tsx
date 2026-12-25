/**
 * My schedule (M10 spec §7.2): this week and next for the signed-in person, their person in the plan: each day of the
 * plan's zone with each project they're allocated to and its hours that day, and the day's whole when there are more;
 * a day without working time in their calendar (a weekend, a holiday) is off, and one they're away all of (leave) says
 * so. The hours are the engine's, as the Schedule's strip counts them (M5 spec §13.2): an amount's share of the
 * person's capacity times the day's working hours, so 6 of 8 is 3 h on a 4-hour Friday. A day the strip shows over
 * 100 % says so in words: "10 h of 8: over". The days come from the plan's utilization by day; an account that is
 * nobody in People is told so.
 */
import Box from '@mui/material/Box';
import MuiLink from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import { type Booking, type UtilizationValue, utilizationLevel } from '@open-scheduler/core';
import { useId } from 'react';
import { Link } from 'react-router';
import { dayIn, dayStart, todayIn } from '../../admin/zoned';
import { unwrap } from '../../api/problems';
import { useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { canWritePeople, useDirectory } from '../../people/directory';
import { readAll } from '../../reads/pages';
import { Rows, StatusChip } from '../../reads/rows';
import { useClients } from '../../session/session';
import { Coloured } from '../../ui/coloured';
import { Empty } from '../../ui/empty';
import { Loaded } from '../../ui/loaded';
import { Notice } from '../../ui/notice';
import { Page, Readable } from '../../ui/page';
import { Tag } from '../../ui/tag';
import type { BuiltinPageProps } from '../builtin';
import { type PlanningData, usePlanning } from './data';
import { Plain } from './parts';
import { addDays, weekStartOf } from './weeks';

/** Hours as the pages write them: to the hundredth. */
const hundredths = (hours: number) => Math.round(hours * 100) / 100;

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
  const plan = usePlanning(props.organization, props.workspace);
  return (
    <Page wide title={props.title}>
      <Loaded loading={plan.loading && !plan.data} problem={plan.problem} reload={plan.reload}>
        {plan.data &&
          (plan.data.ownPerson === null ? (
            <NotInPeople organization={props.organization} />
          ) : (
            <Readable>
              <Weeks workspace={props.workspace} data={plan.data} own={plan.data.ownPerson} />
            </Readable>
          ))}
      </Loaded>
    </Page>
  );
}

function NotInPeople(props: { organization: string }) {
  const { t } = useI18n();
  const mayLink = canWritePeople(useDirectory());
  return (
    <Notice kind="info">
      {t('app.planning.mine.notInPeople')}
      {mayLink && (
        <>
          {' '}
          <MuiLink component={Link} to={`/o/${encodeURIComponent(props.organization)}/people`}>
            {t('app.planning.mine.openPeople')}
          </MuiLink>
        </>
      )}
    </Notice>
  );
}

interface Schedule {
  allocations: Booking[];
  /** Each day's utilization, by day, as the Schedule's strip reads it; a day not in it counts as working. */
  days: ReadonlyMap<string, UtilizationValue>;
  /** The person's hours a day: an amount is a share of them. */
  capacity: number | null;
}

function Weeks(props: { workspace: string; data: PlanningData; own: string }) {
  const { t } = useI18n();
  const { library } = useClients();
  const { data, own } = props;
  const today = todayIn(data.zone);
  const first = weekStartOf(today, data.weekStart);
  const read = useApi(
    async (signal): Promise<Schedule> => {
      const from = dayStart(first, data.zone);
      const to = dayStart(addDays(first, 14), data.zone);
      const [allocations, days] = await Promise.all([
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
        ),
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
      return { allocations, days: values, capacity: mine?.capacity ?? null };
    },
    [library, props.workspace, own, first, data],
  );
  return (
    <Loaded loading={read.loading && !read.data} problem={read.problem} reload={read.reload}>
      {read.data && (
        <>
          <Week
            title={t('app.planning.mine.thisWeek')}
            first={first}
            today={today}
            data={data}
            own={own}
            found={read.data}
          />
          <Week
            title={t('app.planning.mine.nextWeek')}
            first={addDays(first, 7)}
            today={today}
            data={data}
            own={own}
            found={read.data}
          />
        </>
      )}
    </Loaded>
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
  const named = new Intl.DateTimeFormat(tag, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const days = Array.from({ length: 7 }, (_, index) => {
    const day = addDays(props.first, index);
    const start = Date.parse(dayStart(day, data.zone));
    const end = Date.parse(dayStart(addDays(day, 1), data.zone));
    const value = found.days.get(day);
    const planned = found.allocations
      .filter((booking) => Date.parse(booking.start) < end && Date.parse(booking.end) > start)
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
    <Box component="section" aria-labelledby={id} sx={{ mb: 4 }}>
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
                    {named.format(new Date(`${day}T00:00:00Z`))}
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
    </Box>
  );
}
