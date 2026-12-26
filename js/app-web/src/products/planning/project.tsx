/**
 * A project's page (`?project=<id>`, M10 spec §7.2), for everyone: its client, status, days and budget; the budget's
 * used and left from its balance, which counts the whole project; who's on it, with their allocations; and the hours
 * planned on it by week (decision 9's planned hours, counted as the budget counts them: leave isn't taken off), only
 * the weeks with hours listed. Those show a range of at most 400 days, the reads' widest: the project's own days when
 * they fit, else the 400 days from twelve weeks before this week, kept within its days; the page says which. Planners
 * plan someone on it, edit and archive it here.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Divider from '@mui/material/Divider';
import LinearProgress from '@mui/material/LinearProgress';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import type { Booking, Problem } from '@open-scheduler/core';
import { useId, useRef, useState } from 'react';
import { AdminList, useFocusLater } from '../../admin/list';
import { formatDay } from '../../admin/numbers';
import { StatusLine } from '../../admin/status-line';
import { allDayOf, dayIn, dayStart, todayIn } from '../../admin/zoned';
import { problemOf, unwrap } from '../../api/problems';
import { type ApiState, useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { readAll } from '../../reads/pages';
import { useClients } from '../../session/session';
import { AddButton } from '../../ui/add-button';
import { Coloured } from '../../ui/coloured';
import { Empty } from '../../ui/empty';
import { Loaded } from '../../ui/loaded';
import { Notice } from '../../ui/notice';
import { Tag } from '../../ui/tag';
import { AllocateDialog, takesAllocations } from './allocate';
import { type PlanningData, type PlanningProject, type PlanRow, usePlanPeople } from './data';
import { Plain, ProjectState } from './parts';
import { AllProjects, datesText, ProjectForm, type ProjectsViewProps, useSaid } from './project-form';
import { addDays, daysBetween, earlier, later, weekStartOf } from './weeks';

/** The widest range the hours and allocations are read for, in days. */
export const MAX_DAYS = 400;
/** Without days of its own, a project shows from this many weeks before this week … */
const WEEKS_BACK = 12;
/** … to this many after it. */
const WEEKS_AHEAD = 26;

/** The range a project's page shows: from `from` up to `to` (not in it); `cut` when its own days are longer. */
export function projectRange(
  project: Pick<PlanningProject, 'start' | 'end'>,
  today: string,
  weekStart: number,
): { from: string; to: string; cut: boolean } {
  const week = weekStartOf(today, weekStart);
  const back = addDays(week, -WEEKS_BACK * 7);
  const after = project.end ? addDays(project.end, 1) : null;
  const from = project.start ?? earlier(back, after ? addDays(after, -WEEKS_AHEAD * 7) : back);
  const to = after ?? addDays(later(from, week), WEEKS_AHEAD * 7);
  if (daysBetween(from, to) <= MAX_DAYS) return { from, to, cut: false };
  const first = earlier(later(back, from), addDays(to, -MAX_DAYS));
  return { from: first, to: addDays(first, MAX_DAYS), cut: true };
}

/** What the project is: each fact's name over it, side by side while they fit. */
const Facts = styled('dl')(({ theme }) => ({
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(min(9rem, 100%), 1fr))',
  gap: '14px 20px',
  margin: 0,
  '& dt': { ...theme.typography.body2, fontWeight: 400, color: (theme.vars ?? theme).palette.text.secondary },
  '& dd': { margin: 0, fontWeight: 550, overflowWrap: 'anywhere' },
}));

export function ProjectView(props: ProjectsViewProps & { id: string; waiting: boolean }) {
  const { t, tag } = useI18n();
  const said = useSaid();
  const [note, setNote] = useState<string | null | undefined>(undefined);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const focusLater = useFocusLater();
  const { data } = props;
  const people = usePlanPeople(data);
  const [allocating, setAllocating] = useState(false);
  const project = data.projects.get(props.id);

  if (!project) {
    return (
      <>
        <AllProjects organization={props.organization} />
        <Loaded loading={props.waiting || props.reloading} problem={null} reload={props.reload}>
          <Empty title={t('app.planning.project.gone')} />
        </Loaded>
      </>
    );
  }

  const told = (text: string) => {
    setNote(text);
    focusLater(() => statusLine.current?.focus());
  };
  const changed = (text: string) => {
    told(text);
    props.reload();
  };
  const client = project.clientId === null ? undefined : data.clients.get(project.clientId);
  const allocate = data.can.plan && takesAllocations(project) ? () => setAllocating(true) : undefined;
  const allocated = (booking: Booking) => {
    const name = people.data?.find((row) => row.id === booking.resources[0]?.resource_id)?.name ?? '';
    setAllocating(false);
    changed(
      t('app.planning.schedule.saved', { name, project: data.projects.get(booking.booking_type_id)?.name ?? '' }),
    );
  };

  return (
    <>
      <AllProjects organization={props.organization} />
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.5, mb: 1.5 }}>
        <Typography variant="h5" component="h2" sx={{ flex: '1 1 16rem', minWidth: 0 }}>
          <Coloured color={project.color}>{project.name}</Coloured>
        </Typography>
        {allocate && <AddButton onClick={allocate}>{t('app.planning.allocate.title')}</AddButton>}
      </Box>
      <StatusLine ref={statusLine}>{note === undefined ? said : note}</StatusLine>
      {project.archived && (
        <Box sx={{ mb: 1.5 }}>
          <Notice kind="info">{t('app.planning.project.archivedNote')}</Notice>
        </Box>
      )}
      <Card sx={{ p: 2, mb: 4 }}>
        <Facts>
          <div>
            <dt>{t('app.planning.shared.client')}</dt>
            <dd>{client?.name ?? t('app.planning.shared.noClient')}</dd>
          </div>
          <div>
            <dt>{t('app.planning.project.status')}</dt>
            <dd>
              <ProjectState status={project.status} />
            </dd>
          </div>
          <div>
            <dt>{t('app.planning.project.dates')}</dt>
            <dd>{datesText(t, tag, project.start, project.end)}</dd>
          </div>
          <div>
            <dt>{t('app.planning.shared.budget')}</dt>
            <dd>
              {project.budget === null
                ? t('app.planning.shared.noBudget')
                : project.budget.hours === null
                  ? t('app.planning.projects.budgetElsewhere')
                  : t('app.planning.shared.hours', { hours: project.budget.hours })}
            </dd>
          </div>
        </Facts>
        {project.budget && <BudgetUse quota={project.budget.quotaId} hours={project.budget.hours} />}
      </Card>
      <ProjectHours workspace={props.workspace} data={data} project={project} people={people} allocate={allocate} />
      {data.can.plan && <EditProject data={data} project={project} onChanged={changed} onNote={told} />}
      {allocating && people.data && (
        <AllocateDialog
          data={data}
          people={people.data}
          project={project.id}
          start=""
          end=""
          onSaved={allocated}
          onClose={() => setAllocating(false)}
        />
      )}
    </>
  );
}

/**
 * "150 h used of 200 h, 50 h left.", from the budget's balance: what the whole project uses. The balance's `used`
 * holds what still waits for a decision (`requested` is a part of it). A budget that sets no hours and was granted none
 * (one an admin made under Advanced) says only what is used.
 */
function BudgetUse(props: { quota: string; hours: number | null }) {
  const { t } = useI18n();
  const { library } = useClients();
  const balance = useApi(
    async (signal) =>
      (
        await unwrap(
          library.GET('/v1/quotas/{quota_id}/balances', { params: { path: { quota_id: props.quota } }, signal }),
        )
      ).items[0] ?? null,
    [library, props.quota, props.hours],
  );
  const found = balance.data;
  if (found === null) return null;
  const said = () => {
    if (!found) return null;
    const used = found.used;
    if (found.allowance === null && found.granted === 0) {
      return { text: t('app.planning.project.budgetUsed', { used }), share: null };
    }
    const total = used + found.remaining;
    const text =
      found.remaining < 0
        ? t('app.planning.project.budgetOver', { used, total, over: -found.remaining })
        : t('app.planning.project.budgetUse', { used, total, left: found.remaining });
    return { text, share: total > 0 ? used / total : used > 0 ? 2 : 0 };
  };
  const use = said();
  return (
    <Box sx={{ mt: 2 }}>
      <Loaded loading={balance.loading && !found} problem={balance.problem} reload={balance.reload}>
        {use && (
          <>
            {/* The sentence says it: the bar is only seen. */}
            {use.share !== null && (
              <LinearProgress
                aria-hidden="true"
                variant="determinate"
                value={Math.min(use.share, 1) * 100}
                color={use.share > 1 ? 'error' : 'primary'}
                sx={{ mb: 1 }}
              />
            )}
            <Typography>{use.text}</Typography>
          </>
        )}
      </Loaded>
    </Box>
  );
}

interface Hours {
  buckets: { start: string; end: string }[];
  hours: number[];
  tentative: number[];
  people: { resource_id: string; hours: number[]; tentative: number[] }[];
  allocations: Booking[];
}

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

/** Who's on it, and its planned hours by week, over the range it shows. */
function ProjectHours(props: {
  workspace: string;
  data: PlanningData;
  project: PlanningProject;
  people: ApiState<PlanRow[]>;
  /** Plans someone on it; undefined where nobody can be. */
  allocate?: (() => void) | undefined;
}) {
  const { t, tag } = useI18n();
  const { library, products } = useClients();
  const { data, project, people } = props;
  const range = projectRange(project, todayIn(data.zone), data.weekStart);
  const read = useApi(
    async (signal): Promise<Hours> => {
      const [planned, allocations] = await Promise.all([
        unwrap(
          products.GET('/v1/plugins/products/planning/hours', {
            params: { query: { from: range.from, to: range.to, step: 'week', project: project.id } },
            signal,
          }),
        ),
        readAll((cursor) =>
          unwrap(
            library.GET('/v1/bookings', {
              params: {
                query: {
                  workspace_id: props.workspace,
                  from: dayStart(range.from, data.zone),
                  to: dayStart(range.to, data.zone),
                  status: ['requested', 'confirmed'],
                  limit: 1000,
                  ...(cursor ? { cursor } : {}),
                },
              },
              signal,
            }),
          ),
        ),
      ]);
      const own = planned.projects.find((each) => each.project_id === project.id);
      return {
        buckets: planned.buckets,
        hours: own?.hours ?? planned.buckets.map(() => 0),
        tentative: own?.tentative ?? planned.buckets.map(() => 0),
        people: planned.people,
        allocations: allocations.filter((booking) => booking.booking_type_id === project.id),
      };
    },
    [library, products, props.workspace, project.id, range.from, range.to, data],
  );

  const shown = {
    from: formatDay(range.from, tag),
    to: formatDay(addDays(range.to, -1), tag),
  };
  const span = project.start && project.end ? 'both' : project.start ? 'start' : 'end';
  return (
    <>
      <Typography sx={{ color: 'text.secondary' }}>
        {range.cut
          ? t('app.planning.project.rangeCut', {
              ...shown,
              span,
              start: project.start ? formatDay(project.start, tag) : '',
              end: project.end ? formatDay(project.end, tag) : '',
            })
          : t('app.planning.project.range', shown)}
        {range.cut && project.budget ? ` ${t('app.planning.project.budgetAll')}` : ''}
      </Typography>
      <Typography sx={{ mb: 2.5, color: 'text.secondary' }}>{t('app.planning.project.counted')}</Typography>
      <Loaded
        loading={(read.loading && !read.data) || (people.loading && !people.data)}
        problem={read.problem ?? people.problem}
        reload={() => {
          read.reload();
          people.reload();
        }}
      >
        {read.data && people.data && (
          <>
            <Typography variant="h2" sx={{ mb: 1.5 }}>
              {t('app.planning.project.people')}
            </Typography>
            <People found={read.data} rows={people.data} zone={data.zone} allocate={props.allocate} />
            <Typography variant="h2" sx={{ mt: 4, mb: 1.5 }}>
              {t('app.planning.project.weeks')}
            </Typography>
            <Weeks found={read.data} caption={t('app.planning.project.weeks')} shown={shown} />
          </>
        )}
      </Loaded>
    </>
  );
}

/**
 * The weeks with hours planned, then one line for the others: a project without days shows 38 weeks, mostly empty,
 * and on a phone each row is a card. `shown`: the range's first and last days, written out.
 */
function Weeks(props: { found: Hours; caption: string; shown: { from: string; to: string } }) {
  const { t, tag } = useI18n();
  const { found } = props;
  // No running total: it would start at the range shown, beside the balance's used of the whole project.
  const weeks = found.buckets.map((bucket, index) => ({
    start: bucket.start,
    hours: found.hours[index] ?? 0,
    tentative: found.tentative[index] ?? 0,
  }));
  const rows = weeks.filter((week) => week.hours > 0 || week.tentative > 0);
  if (rows.length === 0) return <Empty title={t('app.planning.project.weeksNone', props.shown)} />;
  const hoursText = (hours: number) => t('app.planning.shared.hours', { hours });
  return (
    <>
      <AdminList
        rows={rows}
        rowKey={(row) => row.start}
        caption={props.caption}
        empty=""
        columns={[
          { key: 'week', label: t('app.planning.project.week'), cell: (row) => formatDay(row.start, tag) },
          { key: 'planned', label: t('app.planning.project.planned'), cell: (row) => hoursText(row.hours) },
          { key: 'tentative', label: t('app.planning.project.tentative'), cell: (row) => hoursText(row.tentative) },
        ]}
      />
      {rows.length < weeks.length && (
        <Typography sx={{ mt: 1.5, color: 'text.secondary' }}>
          {t('app.planning.project.weeksOthers', props.shown)}
        </Typography>
      )}
    </>
  );
}

interface Person {
  id: string;
  name: string;
  role: boolean;
  allocations: { id: string; first: string; last: string; hours: number | null; tentative: boolean }[];
  hours: number;
  tentative: number;
}

/** Who's on it: each person, then each open role, with their allocations to it and their hours in the range. */
function People(props: { found: Hours; rows: readonly PlanRow[]; zone: string; allocate?: (() => void) | undefined }) {
  const { t, tag } = useI18n();
  const { found, zone } = props;
  const rows = new Map(props.rows.map((row) => [row.id, row]));
  const people = new Map<string, Person>();
  const personOf = (id: string): Person => {
    let person = people.get(id);
    if (!person) {
      const row = rows.get(id);
      person = {
        id,
        name: row?.name ?? t('app.names.unknown'),
        role: row?.kind === 'role',
        allocations: [],
        hours: 0,
        tentative: 0,
      };
      people.set(id, person);
    }
    return person;
  };
  for (const each of found.people) {
    const person = personOf(each.resource_id);
    person.hours = sum(each.hours);
    person.tentative = sum(each.tentative);
  }
  for (const booking of found.allocations) {
    const days = allDayOf(booking.start, booking.end, zone) ?? {
      first: dayIn(booking.start, zone),
      last: dayIn(new Date(Date.parse(booking.end) - 1).toISOString(), zone),
    };
    for (const resource of booking.resources) {
      personOf(resource.resource_id).allocations.push({
        id: booking.id,
        ...days,
        hours: resource.amount ?? rows.get(resource.resource_id)?.capacity ?? null,
        tentative: booking.tentative === true,
      });
    }
  }
  const listed = [...people.values()].sort(
    (a, b) => Number(a.role) - Number(b.role) || a.name.localeCompare(b.name, tag),
  );
  const daysText = (first: string, last: string) =>
    first === last
      ? formatDay(first, tag)
      : t('app.planning.projects.datesBoth', { start: formatDay(first, tag), end: formatDay(last, tag) });

  return (
    <AdminList
      rows={listed}
      rowKey={(person) => person.id}
      caption={t('app.planning.project.people')}
      empty={t('app.planning.project.peopleEmpty')}
      start={props.allocate && <Button onClick={props.allocate}>{t('app.planning.allocate.title')}</Button>}
      columns={[
        {
          key: 'name',
          label: t('app.planning.project.who'),
          cell: (person) => (
            <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1 }}>
              {person.name}
              {person.role && (
                <>
                  {' '}
                  <Tag>{t('app.planning.shared.openRole')}</Tag>
                </>
              )}
            </Box>
          ),
        },
        {
          key: 'allocations',
          label: t('app.planning.project.allocations'),
          cell: (person) => (
            <Plain>
              {[...person.allocations]
                .sort((a, b) => a.first.localeCompare(b.first))
                .map((allocation) => (
                  <li key={allocation.id}>
                    {allocation.hours === null
                      ? daysText(allocation.first, allocation.last)
                      : t('app.planning.project.allocation', {
                          days: daysText(allocation.first, allocation.last),
                          hours: allocation.hours,
                        })}
                    {allocation.tentative && (
                      <>
                        {' '}
                        <Tag tone="warning">{t('app.planning.shared.status.tentative')}</Tag>
                      </>
                    )}
                  </li>
                ))}
            </Plain>
          ),
        },
        {
          key: 'planned',
          label: t('app.planning.project.planned'),
          cell: (person) =>
            person.tentative > 0
              ? t('app.planning.projects.plannedTentative', { hours: person.hours, tentative: person.tentative })
              : t('app.planning.shared.hours', { hours: person.hours }),
        },
      ]}
    />
  );
}

/** A planner's: the form, and archiving or restoring it. */
function EditProject(props: {
  data: PlanningData;
  project: PlanningProject;
  onChanged(note: string): void;
  onNote(note: string): void;
}) {
  const { t, translator } = useI18n();
  const { products } = useClients();
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<Problem | null>(null);
  const { project } = props;

  const archive = async (archived: boolean) => {
    setBusy(true);
    setRefusal(null);
    try {
      await unwrap(
        products.PATCH('/v1/plugins/products/planning/projects/{booking_type_id}', {
          params: { path: { booking_type_id: project.id } },
          body: { archived },
        }),
      );
      props.onChanged(t(archived ? 'app.planning.project.archivedDone' : 'app.planning.project.restored'));
    } catch (error) {
      const found = problemOf(error);
      if (!found.handled) setRefusal(found.problem);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Box component="section" aria-labelledby={id} sx={{ mt: 4 }}>
      <Typography variant="h2" id={id} sx={{ mb: 2 }}>
        {t('app.planning.project.edit')}
      </Typography>
      <ProjectForm
        key={JSON.stringify(project)}
        data={props.data}
        project={project}
        onSaved={props.onChanged}
        onNote={props.onNote}
      />
      <Divider sx={{ my: 3, maxWidth: '28rem' }} />
      {refusal && (
        <Box sx={{ mb: 1.5 }}>
          <Notice kind="error">{translator.formatProblem(refusal)}</Notice>
        </Box>
      )}
      {!project.archived && (
        <Typography sx={{ mb: 1.5, color: 'text.secondary' }}>{t('app.planning.project.archiveHint')}</Typography>
      )}
      <Button disabled={busy} onClick={() => void archive(!project.archived)}>
        {t(project.archived ? 'app.planning.project.restore' : 'app.planning.project.archive')}
      </Button>
    </Box>
  );
}
