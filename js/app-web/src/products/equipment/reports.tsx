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
import FileDownloadOutlined from '@mui/icons-material/FileDownloadOutlined';
import Button from '@mui/material/Button';
import MuiLink from '@mui/material/Link';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import type { Schemas } from '@open-scheduler/core';
import { csvQuery, saveDownload } from '@open-scheduler/elements/plugins';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { AdminList, type Column } from '../../admin/list';
import { dayIn, dayStart, nextDay } from '../../admin/zoned';
import { unwrap } from '../../api/problems';
import { useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { useWorkspaceToday } from '../../pages/workspace-today';
import { guardCell, writeCsv } from '../../people/csv';
import { boundsOf, type PeriodChoice, periodOf, ReportPeriodFields, useChosenPeriod } from '../../reads/period';
import { useResourceLink } from '../../reads/resource-link';
import { usePageQuery, withChosen } from '../../routing/dialog-address';
import { useClients } from '../../session/session';
import { SelectField } from '../../ui/field';
import { Filters } from '../../ui/filters';
import { Loaded } from '../../ui/loaded';
import { Page } from '../../ui/page';
import { dayRange } from '../../ui/when';
import type { BuiltinPageProps } from '../builtin';
import { InEquipmentZone } from './book';
import { type EquipmentCategory, type EquipmentData, useEquipment } from './data';
import { type EquipmentItem, type EquipmentTree, useEquipmentTree } from './tree';

type UtilizationOut = Schemas['UtilizationOut'];
type UtilizationValue = Schemas['UtilizationValueOut'];
type Span = Schemas['UtilizationBucketOut'];

/** The periods offered, beside any two days; the page starts with the first. */
const CHOICES: readonly PeriodChoice[] = [
  'lastMonth',
  'thisMonth',
  'thisQuarter',
  'thisYear',
  'lastQuarter',
  'lastYear',
];

/** What the page shows of its period: it has the focus when the button that brought it is gone. */
const Results = styled('div')({ outline: 'none' });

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

/** Whether an item of `category` (each one's for '') is in use for some of `span`, so that a report of it has a line. */
function anyInUse(utilization: UtilizationOut, tree: EquipmentTree, category: string, span: Span, zone: string) {
  return utilization.resources.some(({ resource_id }) => {
    const item = tree.items.get(resource_id);
    return item && (category === '' || item.categoryId === category) && placeOf(span, lifeOf(item, zone)) !== 'out';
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
    <Page wide title={props.title}>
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
  const today = useWorkspaceToday(data.zone);
  const address = usePageQuery();
  const [query, write] = address;
  const chosen = useChosenPeriod({ address, choices: CHOICES, days: periodOf, today, zone: data.zone });
  const category = data.allCategories.find((item) => item.id === query.get('category'))?.id ?? '';
  const tree = useEquipmentTree(workspace, data);

  const { period, bounds } = chosen;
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
  // A new catalogue has nothing in last month, which the page starts with: this month has it.
  const month = today && boundsOf(periodOf('thisMonth', today), data.zone);
  const inThisMonth =
    month && 'from' in month && current && tree.data
      ? anyInUse(current.found, tree.data, category, { start: month.from, end: month.to }, data.zone)
      : false;
  const results = useRef<HTMLDivElement>(null);
  // The button goes: the focus is the results', once they are named after the month they show.
  const [toThisMonth, setToThisMonth] = useState(false);
  useEffect(() => {
    if (!toThisMonth || chosen.choice !== 'thisMonth') return;
    setToThisMonth(false);
    results.current?.focus();
  }, [toThisMonth, chosen.choice]);
  const showThisMonth = () => {
    chosen.choose('thisMonth');
    setToThisMonth(true);
  };
  // Days picked one by one have no name but themselves.
  const name =
    chosen.choice === 'custom' && period && from && to
      ? dayRange(period.first, period.last, tag)
      : t(`app.equipment.reports.${chosen.choice}`);
  const linkTo = useResourceLink(props.organization);
  const collator = new Intl.Collator(tag);
  const categories = [...data.allCategories].sort((a, b) => collator.compare(a.name, b.name));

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
          <MuiLink component={Link} {...linkTo(line.item.id)}>
            {line.item.name}
          </MuiLink>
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
      <Filters>
        <ReportPeriodFields chosen={chosen} words="app.equipment.reports" />
        <SelectField
          name="category"
          label={t('app.equipment.reports.category')}
          options={[
            { value: '', label: t('app.equipment.reports.everyCategory') },
            ...categories.map((item) => ({ value: item.id, label: item.name })),
          ]}
          value={category}
          onChange={(value) => write((now) => withChosen(now, { category: value }))}
        />
        <Button startIcon={<FileDownloadOutlined />} disabled={loading || shown.length === 0} onClick={download}>
          {t('app.equipment.reports.export')}
        </Button>
      </Filters>
      {from && to && (
        <Results ref={results} role="group" tabIndex={-1} aria-label={name}>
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
              start={inThisMonth && <Button onClick={showThisMonth}>{t('app.equipment.reports.showThisMonth')}</Button>}
            />
            {shown.length > 0 && (
              <Typography variant="body2" sx={{ mt: 1.5, color: 'text.secondary' }}>
                {t('app.equipment.reports.hint')}
              </Typography>
            )}
          </Loaded>
        </Results>
      )}
    </>
  );
}
