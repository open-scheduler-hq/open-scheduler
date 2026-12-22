/**
 * Reports (M10 spec §6.3), for Equipment's admins: how much each item and each category was used over a period, as a
 * table and a CSV file.
 *
 * One read of the core's utilization by month (M5 spec §13) over whole days of Equipment's zone. In each month an item
 * is `working`, `away` (none of its open time in service: out of service) or `off` (closed all month). Only working
 * months count: open hours add up `present`, booked unit hours `booked` × capacity, and use is those over `available`
 * × capacity, so a five-unit item weighs five times a one-unit one in its category. Time out of service is never use
 * nor unused: the core leaves it out of `present` and `available`, and a month wholly out of service leaves the sums.
 *
 * An item counts from the day it was made until its last day (`active_until`, §3.15), in Equipment's zone: the core
 * counts every day open, so a month the item was made or retired in is read again by day (one read per such month, for
 * every item), and a month wholly outside those days is left out. A day outside them still counts where it was booked
 * then (the API books a retired item), so such a month is read by day too. An item whose days miss the period, with
 * nothing booked in it, isn't listed.
 */
import { dateFormat, type Schemas } from '@open-scheduler/core';
import { csvQuery, saveDownload } from '@open-scheduler/elements/plugins';
import { useId, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { AdminList, type Column } from '../../admin/list';
import { dayIn, dayStart, nextDay } from '../../admin/zoned';
import { unwrap } from '../../api/problems';
import { useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { useWorkspaceToday } from '../../pages/workspace-today';
import { guardCell, writeCsv } from '../../people/csv';
import { useClients } from '../../session/session';
import { Loaded } from '../../ui/loaded';
import { Page } from '../../ui/page';
import type { BuiltinPageProps } from '../builtin';
import { InEquipmentZone } from './book';
import { type EquipmentCategory, type EquipmentData, useEquipment } from './data';
import { type EquipmentItem, type EquipmentTree, useEquipmentTree } from './tree';

type UtilizationOut = Schemas['UtilizationOut'];
type UtilizationValue = Schemas['UtilizationValueOut'];
type Span = Schemas['UtilizationBucketOut'];

/** The periods offered; `custom` is from one day to another. */
const CHOICES = ['lastMonth', 'thisMonth', 'thisQuarter', 'thisYear', 'lastQuarter', 'lastYear'] as const;
export type PeriodChoice = (typeof CHOICES)[number];
const CUSTOM = 'custom';
type Choice = PeriodChoice | typeof CUSTOM;

/** The core reads at most this many days at a time. */
export const MAX_DAYS = 400;
const DAY_MS = 86_400_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A period of whole days, both included (`YYYY-MM-DD`). */
export interface Period {
  first: string;
  last: string;
}

/** `day` of `month` (1–12; 0 is the year before's December, a day 0 the month before's last) of `year`. */
const dayOf = (year: number, month: number, day: number) =>
  new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);

/** The days of `choice` when it is `today`: this month, quarter and year until today, the last ones whole. */
export function periodOf(choice: PeriodChoice, today: string): Period {
  const [year = 0, month = 1] = today.split('-').map(Number);
  const quarter = month - ((month - 1) % 3);
  switch (choice) {
    case 'lastMonth':
      return { first: dayOf(year, month - 1, 1), last: dayOf(year, month, 0) };
    case 'thisMonth':
      return { first: dayOf(year, month, 1), last: today };
    case 'thisQuarter':
      return { first: dayOf(year, quarter, 1), last: today };
    case 'thisYear':
      return { first: dayOf(year, 1, 1), last: today };
    case 'lastQuarter':
      return { first: dayOf(year, quarter - 3, 1), last: dayOf(year, quarter, 0) };
    case 'lastYear':
      return { first: dayOf(year - 1, 1, 1), last: dayOf(year - 1, 12, 31) };
  }
}

const isDay = (value: string) => DAY.test(value) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

export type Bounds = { from: string; to: string } | { field: 'first' | 'last'; code: string };

/** The instants a period reads, from its first day's start to the start of the day after its last, in `zone`. */
export function boundsOf(period: Period, zone: string): Bounds {
  if (!isDay(period.first)) return { field: 'first', code: 'dayNeeded' };
  if (!isDay(period.last)) return { field: 'last', code: 'dayNeeded' };
  if (period.last < period.first) return { field: 'last', code: 'lastBeforeFirst' };
  const from = dayStart(period.first, zone);
  const to = dayStart(nextDay(period.last), zone);
  // As the core counts it: a clock change inside makes 400 days an hour longer or shorter.
  if (Date.parse(to) - Date.parse(from) > MAX_DAYS * DAY_MS) return { field: 'last', code: 'tooLong' };
  return { from, to };
}

export interface ReportLine {
  /** Unique among the lines: the category's on its row, else the item's. */
  key: string;
  categoryId: string;
  category: string;
  /** Null on the category's row: all its items together. */
  item: { id: string; name: string } | null;
  /** The hours open and in service (Σ `present`); an item's each, a category's added up. */
  openHours: number;
  /** Units booked times hours (Σ `booked` × capacity). */
  bookedUnitHours: number;
  /** The booked unit hours over the unit hours open and in service; null without any. */
  use: number | null;
  /** Without an hour open and in service: `away` out of service (in some month), else `off` closed; null with one. */
  idle: 'away' | 'off' | null;
}

interface Sums {
  open: number;
  booked: number;
  available: number;
  working: boolean;
  away: boolean;
}

const noSums = (): Sums => ({ open: 0, booked: 0, available: 0, working: false, away: false });

/** `value`, of an item of `capacity` units, added to `sums`. */
function count(sums: Sums, value: UtilizationValue, capacity: number): void {
  if (value.state === 'away') sums.away = true;
  if (value.state !== 'working') return;
  sums.working = true;
  sums.open += Number(value.present);
  sums.booked += Number(value.booked) * capacity;
  sums.available += Number(value.available) * capacity;
}

function added(sums: readonly Sums[]): Sums {
  return sums.reduce(
    (total, one) => ({
      open: total.open + one.open,
      booked: total.booked + one.booked,
      available: total.available + one.available,
      working: total.working || one.working,
      away: total.away || one.away,
    }),
    noSums(),
  );
}

function measured(sums: Sums): Pick<ReportLine, 'openHours' | 'bookedUnitHours' | 'use' | 'idle'> {
  return {
    openHours: sums.open,
    bookedUnitHours: sums.booked,
    use: sums.working && sums.available > 0 ? sums.booked / sums.available : null,
    idle: sums.working ? null : sums.away ? 'away' : 'off',
  };
}

/** An item's days in use, as instants: from the start of the day it was made to the start of the day after its last. */
interface Life {
  from: number;
  /** Null: no last day. */
  to: number | null;
}

function lifeOf(item: EquipmentItem, zone: string): Life {
  return {
    from: Date.parse(dayStart(dayIn(item.createdAt, zone), zone)),
    to: item.activeUntil === null ? null : Date.parse(dayStart(nextDay(item.activeUntil), zone)),
  };
}

/** Where `span` lies against `life`: wholly in it, wholly out of it, or across its start or its end. */
function placeOf(span: Span, life: Life): 'in' | 'out' | 'across' {
  const start = Date.parse(span.start);
  const end = Date.parse(span.end);
  if (end <= life.from || (life.to !== null && start >= life.to)) return 'out';
  return start >= life.from && (life.to === null || end <= life.to) ? 'in' : 'across';
}

/** Whether `value`, outside an item's days in use, counts all the same: something was booked then. */
const bookedThen = (value: UtilizationValue) => Number(value.booked) > 0;

/**
 * The buckets of `utilization` (their indexes) to read again by day: those an item of `tree` was made or retired in,
 * and those wholly outside an item's days in use with something booked in them.
 */
function bucketsByDay(utilization: UtilizationOut, tree: EquipmentTree, zone: string): number[] {
  const wanted = new Set<number>();
  for (const resource of utilization.resources) {
    const item = tree.items.get(resource.resource_id);
    if (!item) continue;
    const life = lifeOf(item, zone);
    for (const [index, value] of resource.values.entries()) {
      const bucket = utilization.buckets[index];
      const place = bucket ? placeOf(bucket, life) : 'in';
      if (place === 'across' || (place === 'out' && bookedThen(value))) wanted.add(index);
    }
  }
  return [...wanted].sort((a, b) => a - b);
}

/** A month read by day: its days, and each resource's values for them, by the resource's id. */
export interface ByDay {
  buckets: readonly Span[];
  values: ReadonlyMap<string, readonly UtilizationValue[]>;
}

function byDayOf(utilization: UtilizationOut): ByDay {
  return {
    buckets: utilization.buckets,
    values: new Map(utilization.resources.map((resource) => [resource.resource_id, resource.values])),
  };
}

/** What a report is made of. */
export interface ReportRead {
  /** The core's utilization by month over the period. */
  utilization: UtilizationOut;
  /** Each bucket `bucketsByDay` names, by its index, read by day. */
  days: ReadonlyMap<number, ByDay>;
}

/** An item's sums: its months within its days in use, the days that count of the months read by day. */
function itemSums(read: ReportRead, resource: UtilizationOut['resources'][number], life: Life): Sums {
  const capacity = Number(resource.capacity);
  const sums = noSums();
  for (const [index, value] of resource.values.entries()) {
    const bucket = read.utilization.buckets[index];
    const place = bucket ? placeOf(bucket, life) : 'in';
    if (place === 'out' && !bookedThen(value)) continue;
    const days = place === 'in' ? undefined : read.days.get(index);
    const daily = days?.values.get(resource.resource_id);
    if (!days || !daily) {
      // Wholly in its days in use, or not read by day: as the month says.
      count(sums, value, capacity);
      continue;
    }
    for (const [at, day] of daily.entries()) {
      const span = days.buckets[at];
      if (span && (placeOf(span, life) !== 'out' || bookedThen(day))) count(sums, day, capacity);
    }
  }
  return sums;
}

/**
 * The report's lines from `read` over the period from `period.from` to `period.to` (instants), in `zone`: categories by
 * name, each one's row, then its items by name. The tree's accounts aren't items; an item whose days in use miss the
 * period, with nothing booked in it, is left out, and so is a category without items.
 */
export function reportLines(
  read: ReportRead,
  tree: EquipmentTree,
  categories: readonly EquipmentCategory[],
  period: { from: string; to: string },
  zone: string,
  tag: string,
): ReportLine[] {
  const collator = new Intl.Collator(tag);
  const found = new Map<string, { item: EquipmentItem; sums: Sums }[]>();
  for (const resource of read.utilization.resources) {
    const item = tree.items.get(resource.resource_id);
    if (!item) continue;
    const life = lifeOf(item, zone);
    const sums = itemSums(read, resource, life);
    if (placeOf({ start: period.from, end: period.to }, life) === 'out' && sums.booked === 0) continue;
    const list = found.get(item.categoryId);
    if (list) list.push({ item, sums });
    else found.set(item.categoryId, [{ item, sums }]);
  }
  const byName = (a: { name: string; id: string }, b: { name: string; id: string }) =>
    collator.compare(a.name, b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return [...categories].sort(byName).flatMap((category) => {
    const items = found.get(category.id);
    if (!items) return [];
    items.sort((a, b) => byName(a.item, b.item));
    return [
      {
        key: `category ${category.id}`,
        categoryId: category.id,
        category: category.name,
        item: null,
        ...measured(added(items.map(({ sums }) => sums))),
      },
      ...items.map(({ item, sums }) => ({
        key: `item ${item.id}`,
        categoryId: category.id,
        category: category.name,
        item: { id: item.id, name: item.name },
        ...measured(sums),
      })),
    ];
  });
}

const IDLE = { away: 'outOfService', off: 'closed' } as const;

/** The file a spreadsheet in `language` opens: German ones split on `;` and have a decimal comma. */
export function reportCsv(lines: readonly ReportLine[], language: string, t: (code: string) => string): string {
  const semicolon = csvQuery(language).delimiter === 'semicolon';
  const number = (value: number) => {
    const text = String(value || 0);
    return semicolon ? text.replace('.', ',') : text;
  };
  const hours = (value: number) => number(Math.round(value * 100) / 100);
  const said = (code: string) => t(`app.equipment.reports.${code}`);
  return writeCsv(
    ['category', 'item', 'openHours', 'bookedHours', 'usePercent'].map(said),
    lines.map((line) => [
      guardCell(line.category),
      guardCell(line.item ? line.item.name : said('allItems')),
      hours(line.openHours),
      hours(line.bookedUnitHours),
      line.use !== null ? number(Math.round(line.use * 1000) / 10) : line.idle ? said(IDLE[line.idle]) : '',
    ]),
    semicolon ? ';' : ',',
  );
}

export function ReportsPage(props: BuiltinPageProps) {
  const equipment = useEquipment(props.workspace);
  return (
    <Page title={props.title}>
      <Loaded loading={equipment.loading && !equipment.data} problem={equipment.problem} reload={equipment.reload}>
        {equipment.data && (
          <InEquipmentZone zone={equipment.data.zone}>
            <Report organization={props.organization} workspace={props.workspace} data={equipment.data} />
          </InEquipmentZone>
        )}
      </Loaded>
    </Page>
  );
}

function Report(props: { organization: string; workspace: string; data: EquipmentData }) {
  const { t, tag } = useI18n();
  const { library } = useClients();
  const { data, workspace } = props;
  const id = useId();
  const today = useWorkspaceToday(data.zone);
  const [choice, setChoice] = useState<Choice>('lastMonth');
  const [custom, setCustom] = useState<Period>({ first: '', last: '' });
  const [category, setCategory] = useState('');
  const tree = useEquipmentTree(workspace, data);

  const period = choice === CUSTOM ? custom : today ? periodOf(choice, today) : null;
  const bounds = period ? boundsOf(period, data.zone) : null;
  const from = bounds && 'from' in bounds ? bounds.from : null;
  const to = bounds && 'to' in bounds ? bounds.to : null;
  const read = useApi(
    async (signal) => {
      if (!from || !to) return null;
      const found = await unwrap(
        library.GET('/v1/workspaces/{workspace_id}/utilization', {
          params: { path: { workspace_id: workspace }, query: { from, to, step: 'month' } },
          signal,
        }),
      );
      return { from, to, found };
    },
    [library, workspace, from, to],
  );
  // The numbers of another period never stand under this one's name.
  const current = read.data && read.data.from === from && read.data.to === to ? read.data : null;
  // The months an item was made or retired in, read again by day.
  const split = useApi(
    async (signal) => {
      if (!current || !tree.data) return null;
      const days = await Promise.all(
        bucketsByDay(current.found, tree.data, data.zone).map(async (index) => {
          const bucket = current.found.buckets[index] as Span;
          const found = await unwrap(
            library.GET('/v1/workspaces/{workspace_id}/utilization', {
              params: { path: { workspace_id: workspace }, query: { from: bucket.start, to: bucket.end, step: 'day' } },
              signal,
            }),
          );
          return [index, byDayOf(found)] as const;
        }),
      );
      return { of: current, tree: tree.data, read: { utilization: current.found, days: new Map(days) } };
    },
    [library, workspace, current, tree.data, data.zone],
  );
  const ready = split.data && split.data.of === current && split.data.tree === tree.data ? split.data.read : null;
  const lines = useMemo(
    () =>
      ready && tree.data && current ? reportLines(ready, tree.data, data.allCategories, current, data.zone, tag) : [],
    [ready, tree.data, current, data.allCategories, data.zone, tag],
  );
  const shown = category === '' ? lines : lines.filter((line) => line.categoryId === category);
  const loading = !tree.data || !current || !ready;
  const collator = new Intl.Collator(tag);
  const categories = [...data.allCategories].sort((a, b) => collator.compare(a.name, b.name));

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
      ? t(`app.equipment.reports.${bounds.code}`, { days: MAX_DAYS })
      : null;
  const download = () => {
    // The mark tells Excel the file is UTF-8.
    const blob = new Blob(['﻿', reportCsv(shown, tag, t)], { type: 'text/csv;charset=utf-8' });
    saveDownload(blob, `equipment-${period?.first}-${period?.last}.csv`);
  };

  const hours = new Intl.NumberFormat(tag, { maximumFractionDigits: 2 });
  const percent = new Intl.NumberFormat(tag, { style: 'percent', maximumFractionDigits: 1 });
  const columns: Column<ReportLine>[] = [
    {
      key: 'category',
      label: t('app.equipment.reports.category'),
      cell: (line) => (line.item ? line.category : <strong>{line.category}</strong>),
    },
    {
      key: 'item',
      label: t('app.equipment.reports.item'),
      cell: (line) =>
        line.item ? (
          <Link to={`/o/${encodeURIComponent(props.organization)}/r/${encodeURIComponent(line.item.id)}`}>
            {line.item.name}
          </Link>
        ) : (
          <strong>{t('app.equipment.reports.allItems')}</strong>
        ),
    },
    {
      key: 'openHours',
      label: t('app.equipment.reports.openHours'),
      cell: (line) => hours.format(line.openHours),
    },
    {
      key: 'bookedHours',
      label: t('app.equipment.reports.bookedHours'),
      cell: (line) => hours.format(line.bookedUnitHours),
    },
    {
      key: 'use',
      label: t('app.equipment.reports.use'),
      cell: (line) =>
        line.use !== null ? percent.format(line.use) : line.idle ? t(`app.equipment.reports.${IDLE[line.idle]}`) : '–',
    },
  ];

  return (
    <>
      <div className="people-filters">
        <div className="field">
          <label htmlFor={`${id}-period`}>{t('app.equipment.reports.period')}</label>
          <select
            id={`${id}-period`}
            value={choice}
            aria-describedby={span ? `${id}-span` : undefined}
            onChange={(event) => choose(event.target.value as Choice)}
          >
            {CHOICES.map((item) => (
              <option key={item} value={item}>
                {t(`app.equipment.reports.${item}`)}
              </option>
            ))}
            <option value={CUSTOM}>{t('app.equipment.reports.custom')}</option>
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
              id={`${id}-first`}
              label={t('app.equipment.reports.first')}
              value={custom.first}
              refusal={refusal('first')}
              onChange={(value) => setCustom((was) => ({ ...was, first: value }))}
            />
            <DayField
              id={`${id}-last`}
              label={t('app.equipment.reports.last')}
              value={custom.last}
              refusal={refusal('last')}
              onChange={(value) => setCustom((was) => ({ ...was, last: value }))}
            />
          </>
        )}
        <div className="field">
          <label htmlFor={`${id}-category`}>{t('app.equipment.reports.category')}</label>
          <select id={`${id}-category`} value={category} onChange={(event) => setCategory(event.target.value)}>
            <option value="">{t('app.equipment.reports.everyCategory')}</option>
            {categories.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </div>
        <button type="button" className="button" disabled={loading || shown.length === 0} onClick={download}>
          {t('app.equipment.reports.export')}
        </button>
      </div>
      {from && to && (
        <Loaded
          loading={loading}
          problem={tree.problem ?? read.problem ?? split.problem}
          reload={() => {
            if (tree.problem) tree.reload();
            if (read.problem) read.reload();
            if (split.problem) split.reload();
          }}
        >
          <AdminList
            rows={shown}
            columns={columns}
            rowKey={(line) => line.key}
            caption={t('app.equipment.reports.caption')}
            empty={t('app.equipment.reports.empty')}
          />
          {shown.length > 0 && <p className="field-hint">{t('app.equipment.reports.hint')}</p>}
        </Loaded>
      )}
    </>
  );
}

/** A day of other dates, with what keeps it from being read said under it. */
export function DayField(props: {
  id: string;
  label: string;
  value: string;
  refusal: string | null;
  onChange(value: string): void;
}) {
  return (
    <div className="field">
      <label htmlFor={props.id}>{props.label}</label>
      <input
        id={props.id}
        type="date"
        value={props.value}
        aria-invalid={props.refusal ? true : undefined}
        aria-describedby={props.refusal ? `${props.id}-refusal` : undefined}
        onChange={(event) => props.onChange(event.target.value)}
      />
      {props.refusal && (
        <p id={`${props.id}-refusal`} className="field-error">
          {props.refusal}
        </p>
      )}
    </div>
  );
}
