/**
 * A project's page (`?project=<id>`, M10 spec §7.2), for everyone: its client, status, days and budget; the budget's
 * used and left from its balance, which counts the whole project; who's on it, with their allocations; and the hours
 * planned on it by week (decision 9's planned hours, counted as the budget counts them: leave isn't taken off), only
 * the weeks with hours listed. Those show a range of at most 400 days, the reads' widest: the project's own days when they fit, else the 400 days
 * from twelve weeks before this week, kept within its days; the page says which. Planners edit and archive it here.
 */
import type { Booking, Problem } from '@open-scheduler/core';
import { useId, useRef, useState } from 'react';
import { AdminList, useFocusLater } from '../../admin/list';
import { formatDay } from '../../admin/numbers';
import { allDayOf, dayIn, dayStart, todayIn } from '../../admin/zoned';
import { problemOf, unwrap } from '../../api/problems';
import { useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { readAll } from '../../reads/pages';
import { useClients } from '../../session/session';
import { Loaded } from '../../ui/loaded';
import { type PlanningData, type PlanningProject, type PlanRow, usePlanPeople } from './data';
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

export function ProjectView(props: ProjectsViewProps & { id: string; waiting: boolean }) {
  const { t, tag } = useI18n();
  const said = useSaid();
  const [note, setNote] = useState<string | null | undefined>(undefined);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const focusLater = useFocusLater();
  const { data } = props;
  const project = data.projects.get(props.id);

  if (!project) {
    return (
      <>
        <AllProjects organization={props.organization} />
        <Loaded loading={props.waiting || props.reloading} problem={null} reload={props.reload}>
          <p>{t('app.planning.project.gone')}</p>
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

  return (
    <>
      <AllProjects organization={props.organization} />
      <h2 className="type-name">
        <span className="swatch" style={{ backgroundColor: project.color }} aria-hidden="true" />
        {project.name}
      </h2>
      <p className="list-note" role="status" tabIndex={-1} ref={statusLine}>
        {note === undefined ? said : note}
      </p>
      {project.archived && <p className="notice">{t('app.planning.project.archivedNote')}</p>}
      <dl className="described">
        <dt>{t('app.planning.shared.client')}</dt>
        <dd>{client?.name ?? t('app.planning.shared.noClient')}</dd>
        <dt>{t('app.planning.project.status')}</dt>
        <dd>{t(`app.planning.shared.status.${project.status}`)}</dd>
        <dt>{t('app.planning.project.dates')}</dt>
        <dd>{datesText(t, tag, project.start, project.end)}</dd>
        <dt>{t('app.planning.shared.budget')}</dt>
        <dd>
          {project.budget === null
            ? t('app.planning.shared.noBudget')
            : project.budget.hours === null
              ? t('app.planning.projects.budgetElsewhere')
              : t('app.planning.shared.hours', { hours: project.budget.hours })}
        </dd>
      </dl>
      {project.budget && <BudgetUse quota={project.budget.quotaId} hours={project.budget.hours} />}
      <ProjectHours workspace={props.workspace} data={data} project={project} />
      {data.can.plan && <EditProject data={data} project={project} onChanged={changed} onNote={told} />}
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
  const sentence = () => {
    if (!found) return '';
    const used = found.used;
    if (found.allowance === null && found.granted === 0) return t('app.planning.project.budgetUsed', { used });
    const total = used + found.remaining;
    return found.remaining < 0
      ? t('app.planning.project.budgetOver', { used, total, over: -found.remaining })
      : t('app.planning.project.budgetUse', { used, total, left: found.remaining });
  };
  return (
    <Loaded loading={balance.loading && !found} problem={balance.problem} reload={balance.reload}>
      {found && <p>{sentence()}</p>}
    </Loaded>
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
function ProjectHours(props: { workspace: string; data: PlanningData; project: PlanningProject }) {
  const { t, tag } = useI18n();
  const { library, products } = useClients();
  const { data, project } = props;
  const weeksId = useId();
  const peopleId = useId();
  const range = projectRange(project, todayIn(data.zone), data.weekStart);
  const people = usePlanPeople(data);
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
      <p>
        {range.cut
          ? t('app.planning.project.rangeCut', {
              ...shown,
              span,
              start: project.start ? formatDay(project.start, tag) : '',
              end: project.end ? formatDay(project.end, tag) : '',
            })
          : t('app.planning.project.range', shown)}
        {range.cut && project.budget ? ` ${t('app.planning.project.budgetAll')}` : ''}
      </p>
      <p className="field-hint">{t('app.planning.project.counted')}</p>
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
            <h2 id={peopleId}>{t('app.planning.project.people')}</h2>
            <People found={read.data} rows={people.data} zone={data.zone} />
            <h2 id={weeksId}>{t('app.planning.project.weeks')}</h2>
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
  if (rows.length === 0) return <p>{t('app.planning.project.weeksNone', props.shown)}</p>;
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
      {rows.length < weeks.length && <p>{t('app.planning.project.weeksOthers', props.shown)}</p>}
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
function People(props: { found: Hours; rows: readonly PlanRow[]; zone: string }) {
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
      columns={[
        {
          key: 'name',
          label: t('app.planning.project.who'),
          cell: (person) => (
            <>
              {person.name}
              {person.role && (
                <>
                  {' '}
                  <span className="booking-status">{t('app.planning.shared.openRole')}</span>
                </>
              )}
            </>
          ),
        },
        {
          key: 'allocations',
          label: t('app.planning.project.allocations'),
          cell: (person) => (
            <ul className="planning-allocations">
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
                        <span className="booking-status">{t('app.planning.shared.status.tentative')}</span>
                      </>
                    )}
                  </li>
                ))}
            </ul>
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
    <section className="admin-section" aria-labelledby={id}>
      <h2 id={id}>{t('app.planning.project.edit')}</h2>
      <ProjectForm
        key={JSON.stringify(project)}
        data={props.data}
        project={project}
        onSaved={props.onChanged}
        onNote={props.onNote}
      />
      {refusal && (
        <p className="field-error" role="alert">
          {translator.formatProblem(refusal)}
        </p>
      )}
      {!project.archived && <p className="field-hint">{t('app.planning.project.archiveHint')}</p>}
      <p>
        <button type="button" className="button" disabled={busy} onClick={() => void archive(!project.archived)}>
          {t(project.archived ? 'app.planning.project.restore' : 'app.planning.project.archive')}
        </button>
      </p>
    </section>
  );
}
