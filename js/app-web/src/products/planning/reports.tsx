/**
 * Reports (M10 spec §7.2), for planners: utilization per person, team and job role over a period, as a table and a
 * heatmap, and planned hours per project and per client; a CSV file of each.
 *
 * Utilization is the core's (M5 spec §13) over whole days of the plan's zone, by week for a quarter at most and by
 * month beyond. Only people count: an open role is work to staff, nobody's time. A person's period, and a team's or job
 * role's in each bucket and over the period, is the booked over the available of its people while they work, as the
 * core adds up the Schedule's group rows (`groupUtilization`): approved leave and public holidays aren't working time.
 * Planned hours are the plugin's (`GET /planning/hours`), counted as a project's budget counts them: the working days
 * of each person's calendar at the allocation's hours a day, leave not taken off.
 */
import {
  dateFormat,
  groupUtilization,
  type Utilization,
  type UtilizationValue,
  utilizationLevel,
  utilizationPercent,
} from '@open-scheduler/core';
import { csvQuery, saveDownload } from '@open-scheduler/elements/plugins';
import { useId, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { AdminList, type Column } from '../../admin/list';
import { nextDay } from '../../admin/zoned';
import { unwrap } from '../../api/problems';
import type { components } from '../../api/products-schema';
import { useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { useWorkspaceToday } from '../../pages/workspace-today';
import { guardCell, writeCsv } from '../../people/csv';
import { useClients } from '../../session/session';
import { DayField } from '../../ui/day-field';
import { Loaded } from '../../ui/loaded';
import { Page } from '../../ui/page';
import { productBase } from '../addresses';
import type { BuiltinPageProps } from '../builtin';
import { boundsOf, MAX_DAYS, type Period, periodOf } from '../equipment/reports';
import {
  type PlanningClient,
  type PlanningData,
  type PlanningProject,
  type PlanRow,
  usePlanning,
  usePlanPeople,
} from './data';
import { Heatmap } from './heatmap';
import { PLANNING } from './words';

type HoursOut = components['schemas']['open_scheduler_products__planning__hours__HoursOut'];
/** A bucket's length, the same in both reads: a week or a month of the plan's zone. */
export type Step = HoursOut['step'];

/** The periods offered; `custom` is from one day to another. */
const CHOICES = ['thisMonth', 'lastMonth', 'thisQuarter', 'lastQuarter', 'thisYear'] as const;
export type PlanningChoice = (typeof CHOICES)[number];
const CUSTOM = 'custom';
type Choice = PlanningChoice | typeof CUSTOM;

/** What utilization is shown per. */
const GROUPINGS = ['people', 'teams', 'jobRoles'] as const;
export type Grouping = (typeof GROUPINGS)[number];

const DAY_MS = 86_400_000;
/** A quarter at most reads by week: 13 weeks and a day or two (92 days, July to September). */
const WEEKS_UP_TO_DAYS = 92;

const firstOf = (year: number, month: number) => new Date(Date.UTC(year, month - 1, 1)).toISOString().slice(0, 10);

/**
 * The days of `choice` when it is `today`. This month, quarter and year are whole, since a plan looks ahead: each is
 * the last one as of the next one's first day. Last month and quarter are Equipment's.
 */
export function planningPeriod(choice: PlanningChoice, today: string): Period {
  if (choice === 'lastMonth' || choice === 'lastQuarter') return periodOf(choice, today);
  const [year = 0, month = 1] = today.split('-').map(Number);
  const quarter = month - ((month - 1) % 3);
  if (choice === 'thisMonth') return periodOf('lastMonth', firstOf(year, month + 1));
  if (choice === 'thisQuarter') return periodOf('lastQuarter', firstOf(year, quarter + 3));
  return periodOf('lastYear', firstOf(year + 1, 1));
}

/** A period's buckets: weeks for a quarter at most, months beyond. */
export function stepOf(period: Period): Step {
  const days = (Date.parse(period.last) - Date.parse(period.first)) / DAY_MS + 1;
  return days <= WEEKS_UP_TO_DAYS ? 'week' : 'month';
}

// --- Utilization ----------------------------------------------------------------------------------------------------

export interface UtilizationLine {
  /** Unique among the lines: the person's id, or the group's name. */
  key: string;
  /** The person's name, or the team's or job role's; null for the group of those without one. */
  name: string | null;
  /** A person's team and job role; null on a group's line. */
  team: string | null;
  jobRole: string | null;
  /** The people it adds up: 1 on a person's line. */
  people: number;
  /** One a bucket. */
  values: UtilizationValue[];
  /** The period's. */
  total: UtilizationValue;
  /** The buckets over 100 %. */
  over: number;
}

const OFF: UtilizationValue = { state: 'off', present: 0, available: 0, booked: 0, ratio: null };

/** Every bucket of `members` added up as one: Σ booked ÷ Σ available over the buckets each works. */
function periodValue(members: readonly (readonly UtilizationValue[])[]): UtilizationValue {
  return groupUtilization(members.flatMap((values) => values.map((value) => [value])))[0] ?? OFF;
}

const overOf = (values: readonly UtilizationValue[]) =>
  values.filter((value) => utilizationLevel(value) === 'over').length;

/**
 * The lines of `utilization` over the period starting on `first`, per `grouping`: people by name, or groups by name
 * with those of none last. Only people count; one who left before `first` with nothing planned in the period is left
 * out.
 */
export function utilizationLines(
  utilization: Utilization,
  rows: readonly PlanRow[],
  grouping: Grouping,
  first: string,
  tag: string,
): UtilizationLine[] {
  const collator = new Intl.Collator(tag);
  const people = new Map(rows.flatMap((row) => (row.kind === 'person' ? [[row.id, row] as const] : [])));
  const counted = utilization.resources.flatMap((resource) => {
    const person = people.get(resource.resource_id);
    if (!person) return [];
    const total = periodValue([resource.values]);
    if (person.activeUntil !== null && person.activeUntil < first && total.booked === 0) return [];
    return [{ person, values: resource.values, total }];
  });
  let lines: UtilizationLine[];
  if (grouping === 'people') {
    lines = counted.map(({ person, values, total }) => ({
      key: person.id,
      name: person.name,
      team: person.team,
      jobRole: person.jobRole,
      people: 1,
      values: [...values],
      total,
      over: overOf(values),
    }));
  } else {
    const groups = new Map<string | null, (typeof counted)[number][]>();
    for (const one of counted) {
      const name = grouping === 'teams' ? one.person.team : one.person.jobRole;
      const members = groups.get(name);
      if (members) members.push(one);
      else groups.set(name, [one]);
    }
    lines = [...groups].map(([name, members]) => {
      const values = groupUtilization(members.map((member) => member.values));
      return {
        key: name === null ? 'none' : `group ${name}`,
        name,
        team: null,
        jobRole: null,
        people: members.length,
        values,
        total: periodValue(members.map((member) => member.values)),
        over: overOf(values),
      };
    });
  }
  return lines.sort((a, b) => {
    if (a.name === null || b.name === null) return a.name === b.name ? 0 : a.name === null ? 1 : -1;
    return collator.compare(a.name, b.name) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  });
}

type Translate = (code: string, params?: Record<string, unknown>) => string;

/** Without what adding binary fractions leaves behind; hours have two decimals. */
const exact = (value: number) => Math.round(value * 100) / 100 || 0;
const tenths = (ratio: number) => Math.round(ratio * 1000) / 10 || 0;

/** A spreadsheet in `language`: German ones split on `;` and have a decimal comma. */
function sheetOf(language: string) {
  const semicolon = csvQuery(language).delimiter === 'semicolon';
  return {
    delimiter: semicolon ? (';' as const) : (',' as const),
    number: (value: number) => (semicolon ? String(value).replace('.', ',') : String(value)),
  };
}

/** A bucket's heading in a file: its first day for a week, its month for a month. */
const bucketHeader = (day: string, step: Step) => (step === 'week' ? day : day.slice(0, 7));

/** The file of `lines`: each line's period and buckets in percent; away in words, off empty. */
export function utilizationCsv(
  lines: readonly UtilizationLine[],
  days: readonly string[],
  step: Step,
  grouping: Grouping,
  language: string,
  t: Translate,
): string {
  const sheet = sheetOf(language);
  const said = (code: string) => t(`app.planning.reports.${code}`);
  const share = (value: UtilizationValue | undefined) =>
    !value || value.ratio === null ? (value?.state === 'away' ? said('away') : '') : sheet.number(tenths(value.ratio));
  const people = grouping === 'people';
  const named = people ? ['person', 'team', 'jobRole'] : [grouping === 'teams' ? 'team' : 'jobRole', 'people'];
  return writeCsv(
    [
      ...named.map(said),
      said('utilizationPercent'),
      said('tentativePercent'),
      ...days.map((day) => bucketHeader(day, step)),
    ],
    lines.map((line) => [
      ...(people
        ? [guardCell(line.name ?? ''), guardCell(line.team ?? ''), guardCell(line.jobRole ?? '')]
        : [guardCell(line.name ?? said(grouping === 'teams' ? 'noTeam' : 'noJobRole')), String(line.people)]),
      share(line.total),
      line.total.booked > 0 ? sheet.number(tenths((line.total.tentative ?? 0) / line.total.booked)) : '',
      ...days.map((_, index) => share(line.values[index])),
    ]),
    sheet.delimiter,
  );
}

// --- Planned hours --------------------------------------------------------------------------------------------------

export interface ProjectLine {
  project: PlanningProject;
  client: PlanningClient | null;
  /** One a bucket: every allocation, and the tentative ones' part. */
  hours: number[];
  tentative: number[];
  total: number;
  tentativeTotal: number;
}

export interface ClientLine {
  /** Null: the projects of no client. */
  client: PlanningClient | null;
  projects: number;
  hours: number[];
  tentative: number[];
  total: number;
  tentativeTotal: number;
}

const sum = (values: readonly number[]) => exact(values.reduce((total, value) => total + Number(value), 0));

/** Each bucket's sum over `lists`. */
const addUp = (lists: readonly (readonly number[])[], length: number) =>
  Array.from({ length }, (_, index) => sum(lists.map((list) => list[index] ?? 0)));

/** The projects' lines in the server's order (by name): an archived one only with hours in the period. */
export function projectLines(hours: HoursOut, data: PlanningData): ProjectLine[] {
  return hours.projects.flatMap((found) => {
    const project = data.projects.get(found.project_id);
    if (!project) return [];
    const total = sum(found.hours);
    if (project.archived && total === 0) return [];
    return [
      {
        project,
        client: project.clientId === null ? null : (data.clients.get(project.clientId) ?? null),
        hours: found.hours.map(Number),
        tentative: found.tentative.map(Number),
        total,
        tentativeTotal: sum(found.tentative),
      },
    ];
  });
}

/** Each client's projects added up, in the server's order (by name), then those of none when there are any. */
export function clientLines(lines: readonly ProjectLine[], data: PlanningData): ClientLine[] {
  const length = Math.max(0, ...lines.map((line) => line.hours.length));
  const of = (client: PlanningClient | null, members: readonly ProjectLine[]): ClientLine => {
    const hours = addUp(
      members.map((member) => member.hours),
      length,
    );
    const tentative = addUp(
      members.map((member) => member.tentative),
      length,
    );
    return { client, projects: members.length, hours, tentative, total: sum(hours), tentativeTotal: sum(tentative) };
  };
  const found = [...data.clients.values()].map((client) =>
    of(
      client,
      lines.filter((line) => line.client?.id === client.id),
    ),
  );
  const none = lines.filter((line) => line.client === null);
  return none.length > 0 ? [...found, of(null, none)] : found;
}

/** A project's status as its lines say it: "Active", "Done, archived". */
function statusOf(project: PlanningProject, t: Translate): string {
  const status = t(`app.planning.shared.status.${project.status}`);
  return project.archived ? t('app.planning.reports.archivedStatus', { status }) : status;
}

/** The file of the projects' lines: their totals, then each bucket's hours. */
export function projectsCsv(
  lines: readonly ProjectLine[],
  days: readonly string[],
  step: Step,
  language: string,
  t: Translate,
): string {
  const sheet = sheetOf(language);
  const said = (code: string) => t(`app.planning.reports.${code}`);
  return writeCsv(
    [
      ...['project', 'client', 'status', 'budgetHours', 'plannedHours', 'tentativeHours'].map(said),
      ...days.map((day) => bucketHeader(day, step)),
    ],
    lines.map((line) => [
      guardCell(line.project.name),
      guardCell(line.client?.name ?? ''),
      statusOf(line.project, t),
      line.project.budget?.hours != null ? sheet.number(line.project.budget.hours) : '',
      sheet.number(line.total),
      sheet.number(line.tentativeTotal),
      ...line.hours.map((value) => sheet.number(exact(value))),
    ]),
    sheet.delimiter,
  );
}

/** The file of the clients' lines: their totals, then each bucket's hours. */
export function clientsCsv(
  lines: readonly ClientLine[],
  days: readonly string[],
  step: Step,
  language: string,
  t: Translate,
): string {
  const sheet = sheetOf(language);
  const said = (code: string) => t(`app.planning.reports.${code}`);
  return writeCsv(
    [
      ...['client', 'projects', 'plannedHours', 'tentativeHours'].map(said),
      ...days.map((day) => bucketHeader(day, step)),
    ],
    lines.map((line) => [
      guardCell(line.client?.name ?? t('app.planning.shared.noClient')),
      String(line.projects),
      sheet.number(line.total),
      sheet.number(line.tentativeTotal),
      ...line.hours.map((value) => sheet.number(exact(value))),
    ]),
    sheet.delimiter,
  );
}

// --- The page -------------------------------------------------------------------------------------------------------

export function ReportsPage(props: BuiltinPageProps) {
  const { t } = useI18n();
  const plan = usePlanning(props.organization, props.workspace);
  const { data } = plan;
  return (
    <Page title={props.title}>
      <Loaded loading={plan.loading && !data} problem={data ? null : plan.problem} reload={plan.reload}>
        {data &&
          (data.can.reports ? (
            <Report organization={props.organization} data={data} />
          ) : (
            <p>{t('app.planning.reports.notYours')}</p>
          ))}
      </Loaded>
    </Page>
  );
}

/** The file `text` under `name`; the mark tells Excel it is UTF-8. */
const download = (text: string, name: string) =>
  saveDownload(new Blob(['﻿', text], { type: 'text/csv;charset=utf-8' }), name);

function Report(props: { organization: string; data: PlanningData }) {
  const { t, tag } = useI18n();
  const { library, products } = useClients();
  const { data } = props;
  const id = useId();
  const today = useWorkspaceToday(data.zone);
  const [choice, setChoice] = useState<Choice>('thisMonth');
  const [custom, setCustom] = useState<Period>({ first: '', last: '' });
  const [grouping, setGrouping] = useState<Grouping>('people');
  const people = usePlanPeople(data);

  const period = choice === CUSTOM ? custom : today ? planningPeriod(choice, today) : null;
  const bounds = period ? boundsOf(period, data.zone) : null;
  const read =
    period && bounds && 'from' in bounds
      ? { from: bounds.from, to: bounds.to, first: period.first, after: nextDay(period.last), step: stepOf(period) }
      : null;
  const key = read ? `${read.first} ${read.after} ${read.step}` : null;
  const utilization = useApi(
    async (signal) => {
      if (!read) return null;
      const found = await unwrap(
        library.GET('/v1/workspaces/{workspace_id}/utilization', {
          params: {
            path: { workspace_id: data.workspace },
            query: { from: read.from, to: read.to, step: read.step, week_start: data.weekStart },
          },
          signal,
        }),
      );
      return { key, found };
    },
    [library, data.workspace, data.weekStart, data.zone, key],
  );
  const hours = useApi(
    async (signal) => {
      if (!read) return null;
      const found = await unwrap(
        products.GET('/v1/plugins/products/planning/hours', {
          params: { query: { from: read.first, to: read.after, step: read.step } },
          signal,
        }),
      );
      return { key, found };
    },
    [products, data.workspace, key],
  );
  // The numbers of another period never stand under this one's name.
  const used = utilization.data && utilization.data.key === key ? utilization.data.found : null;
  const planned = hours.data && hours.data.key === key ? hours.data.found : null;
  const first = period?.first ?? '';
  const lines = useMemo(
    () => (used && people.data ? utilizationLines(used, people.data, grouping, first, tag) : []),
    [used, people.data, grouping, first, tag],
  );
  const projects = useMemo(() => (planned ? projectLines(planned, data) : []), [planned, data]);
  const clients = useMemo(() => clientLines(projects, data), [projects, data]);

  const choose = (value: Choice) => {
    // Other dates start at the period chosen before.
    if (value === CUSTOM && period) setCustom(period);
    setChoice(value);
  };
  const span =
    choice !== CUSTOM && period
      ? dateFormat(tag, { dateStyle: 'medium', timeZone: 'UTC' }).formatRange(
          new Date(`${period.first}T00:00:00Z`),
          new Date(`${period.last}T00:00:00Z`),
        )
      : null;
  const refusal = (field: 'first' | 'last') =>
    bounds && 'field' in bounds && bounds.field === field
      ? t(`app.planning.reports.${bounds.code}`, { days: MAX_DAYS })
      : undefined;
  const named = (file: string) => `planning-${file}-${period?.first}-${period?.last}.csv`;

  return (
    <>
      <div className="people-filters">
        <div className="field">
          <label htmlFor={`${id}-period`}>{t('app.planning.reports.period')}</label>
          <select
            id={`${id}-period`}
            value={choice}
            aria-describedby={span ? `${id}-span` : undefined}
            onChange={(event) => choose(event.target.value as Choice)}
          >
            {CHOICES.map((item) => (
              <option key={item} value={item}>
                {t(`app.planning.reports.${item}`)}
              </option>
            ))}
            <option value={CUSTOM}>{t('app.planning.reports.custom')}</option>
          </select>
          {span && (
            <p id={`${id}-span`} className="field-hint">
              {span}
            </p>
          )}
        </div>
        {choice === CUSTOM && (
          <>
            <DayField
              name="first"
              label={t('app.planning.reports.first')}
              value={custom.first}
              error={refusal('first')}
              onChange={(value) => setCustom((was) => ({ ...was, first: value }))}
            />
            <DayField
              name="last"
              label={t('app.planning.reports.last')}
              value={custom.last}
              error={refusal('last')}
              onChange={(value) => setCustom((was) => ({ ...was, last: value }))}
            />
          </>
        )}
        <div className="field">
          <label htmlFor={`${id}-grouping`}>{t('app.planning.reports.per')}</label>
          <select
            id={`${id}-grouping`}
            value={grouping}
            onChange={(event) => setGrouping(event.target.value as Grouping)}
          >
            {GROUPINGS.map((item) => (
              <option key={item} value={item}>
                {t(`app.planning.reports.grouping.${item}`)}
              </option>
            ))}
          </select>
        </div>
      </div>
      {read && (
        <>
          <section aria-labelledby={`${id}-utilization`} className="planning-report">
            <h2 id={`${id}-utilization`}>{t('app.planning.reports.utilization')}</h2>
            <p className="field-hint">{t('app.planning.reports.utilizationHint')}</p>
            <Loaded
              loading={!used || !people.data}
              problem={utilization.problem ?? people.problem}
              reload={() => {
                if (utilization.problem) utilization.reload();
                if (people.problem) people.reload();
              }}
            >
              {used && (
                <UtilizationReport
                  lines={lines}
                  utilization={used}
                  grouping={grouping}
                  step={read.step}
                  onDownload={(text) => download(text, named('utilization'))}
                />
              )}
            </Loaded>
          </section>
          <section aria-labelledby={`${id}-hours`} className="planning-report">
            <h2 id={`${id}-hours`}>{t('app.planning.reports.hours')}</h2>
            <p className="field-hint">{t('app.planning.reports.hoursHint')}</p>
            <Loaded loading={!planned} problem={hours.problem} reload={hours.reload}>
              {planned && (
                <HoursReport
                  organization={props.organization}
                  projects={projects}
                  clients={clients}
                  hours={planned}
                  onDownload={(text, file) => download(text, named(file))}
                />
              )}
            </Loaded>
          </section>
        </>
      )}
    </>
  );
}

function UtilizationReport(props: {
  lines: readonly UtilizationLine[];
  utilization: Utilization;
  grouping: Grouping;
  step: Step;
  onDownload(text: string): void;
}) {
  const { t, tag } = useI18n();
  const { lines, grouping, step } = props;
  const days = props.utilization.buckets.map((bucket) => bucket.start.slice(0, 10));
  const format = dateFormat(
    tag,
    step === 'week'
      ? { month: 'short', day: 'numeric', timeZone: 'UTC' }
      : { month: 'short', year: 'numeric', timeZone: 'UTC' },
  );
  const columns = days.map((day) => ({ key: day, label: format.format(new Date(`${day}T00:00:00Z`)) }));
  const people = grouping === 'people';
  const said = (code: string, params?: Record<string, unknown>) => t(`app.planning.reports.${code}`, params);
  const none = said(grouping === 'teams' ? 'noTeam' : 'noJobRole');
  const nameOf = (line: UtilizationLine) => line.name ?? none;
  const share = (value: UtilizationValue) =>
    value.ratio !== null ? utilizationPercent(tag, value.ratio) : value.state === 'away' ? said('away') : '–';
  const count = new Intl.NumberFormat(tag);
  const corner = said(people ? 'person' : grouping === 'teams' ? 'team' : 'jobRole');
  const tableColumns: Column<UtilizationLine>[] = [
    { key: 'name', label: corner, cell: nameOf },
    ...(people
      ? [
          { key: 'team', label: said('team'), cell: (line: UtilizationLine) => line.team ?? '–' },
          { key: 'jobRole', label: said('jobRole'), cell: (line: UtilizationLine) => line.jobRole ?? '–' },
        ]
      : [{ key: 'people', label: said('people'), cell: (line: UtilizationLine) => count.format(line.people) }]),
    { key: 'share', label: said('share'), cell: (line) => share(line.total) },
    {
      key: 'tentative',
      label: said('tentativeShare'),
      cell: (line) =>
        line.total.booked > 0 ? utilizationPercent(tag, (line.total.tentative ?? 0) / line.total.booked) : '–',
    },
    {
      key: 'over',
      label: said('overColumn'),
      cell: (line) => said('overIn', { step, over: line.over, count: line.values.length }),
    },
  ];
  const caption = said('heatmap', { step });
  return (
    <>
      <p>
        <button
          type="button"
          className="button"
          disabled={lines.length === 0}
          onClick={() => props.onDownload(utilizationCsv(lines, days, step, grouping, tag, t))}
        >
          {said('utilizationCsv')}
        </button>
      </p>
      <AdminList
        rows={lines}
        columns={tableColumns}
        rowKey={(line) => line.key}
        caption={said('utilizationCaption', { grouping })}
        empty={said('noPeople')}
      />
      {lines.length > 0 && (
        <>
          <h3>{caption}</h3>
          <Heatmap
            caption={caption}
            corner={corner}
            columns={columns}
            rows={lines.map((line) => ({ key: line.key, name: nameOf(line), values: line.values }))}
          />
          <p className="field-hint">{said('heatmapHint')}</p>
        </>
      )}
    </>
  );
}

function HoursReport(props: {
  organization: string;
  projects: readonly ProjectLine[];
  clients: readonly ClientLine[];
  hours: HoursOut;
  onDownload(text: string, file: string): void;
}) {
  const { t, tag } = useI18n();
  const { projects, clients, hours } = props;
  const days = hours.buckets.map((bucket) => bucket.start);
  const said = (code: string, params?: Record<string, unknown>) => t(`app.planning.reports.${code}`, params);
  const inHours = (value: number) => t('app.planning.shared.hours', { hours: value });
  const count = new Intl.NumberFormat(tag);
  const base = productBase(props.organization, PLANNING);
  const projectColumns: Column<ProjectLine>[] = [
    {
      key: 'project',
      label: said('project'),
      cell: (line) => (
        <Link to={`${base}/projects?${new URLSearchParams({ project: line.project.id })}`}>{line.project.name}</Link>
      ),
    },
    { key: 'client', label: said('client'), cell: (line) => line.client?.name ?? t('app.planning.shared.noClient') },
    { key: 'status', label: said('status'), cell: (line) => statusOf(line.project, t) },
    {
      key: 'budget',
      label: said('budget'),
      cell: (line) =>
        line.project.budget === null
          ? t('app.planning.shared.noBudget')
          : line.project.budget.hours === null
            ? '–'
            : inHours(line.project.budget.hours),
    },
    { key: 'planned', label: said('planned'), cell: (line) => inHours(line.total) },
    { key: 'tentative', label: said('tentativeShare'), cell: (line) => inHours(line.tentativeTotal) },
  ];
  const clientColumns: Column<ClientLine>[] = [
    { key: 'client', label: said('client'), cell: (line) => line.client?.name ?? t('app.planning.shared.noClient') },
    { key: 'projects', label: said('projects'), cell: (line) => count.format(line.projects) },
    { key: 'planned', label: said('planned'), cell: (line) => inHours(line.total) },
    { key: 'tentative', label: said('tentativeShare'), cell: (line) => inHours(line.tentativeTotal) },
  ];
  return (
    <>
      <h3>{said('perProject')}</h3>
      <p>
        <button
          type="button"
          className="button"
          disabled={projects.length === 0}
          onClick={() => props.onDownload(projectsCsv(projects, days, hours.step, tag, t), 'projects')}
        >
          {said('projectsCsv')}
        </button>
      </p>
      <AdminList
        rows={projects}
        columns={projectColumns}
        rowKey={(line) => line.project.id}
        caption={said('projectsCaption')}
        empty={said('noProjects')}
      />
      <h3>{said('perClient')}</h3>
      <p>
        <button
          type="button"
          className="button"
          disabled={clients.length === 0}
          onClick={() => props.onDownload(clientsCsv(clients, days, hours.step, tag, t), 'clients')}
        >
          {said('clientsCsv')}
        </button>
      </p>
      <AdminList
        rows={clients}
        columns={clientColumns}
        rowKey={(line) => line.client?.id ?? 'none'}
        caption={said('clientsCaption')}
        empty={said('noClients')}
      />
    </>
  );
}
