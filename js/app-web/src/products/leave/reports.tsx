/**
 * Leave's Reports (M10 spec §5.3, §3.10): a leave year, a row per person and allowance, as a table and a CSV file.
 *
 * A balance's `remaining` counts what is valid on the day it's asked for, so this year is asked for as of today, last
 * year as of its last day and next year as of its first. What isn't in it (expired, or valid only later) has a column
 * of its own when there is any: allowance + carried over + adjusted − taken − planned − requested is always what
 * remains plus that. Leave that counts against no allowance has no row; nor has an allowance of a leave type's own in a
 * leave year that was over before HR made it.
 */
import FileDownloadOutlined from '@mui/icons-material/FileDownloadOutlined';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import MuiLink from '@mui/material/Link';
import type { Schemas } from '@open-scheduler/core';
import { csvQuery, saveDownload } from '@open-scheduler/elements/plugins';
import { Link } from 'react-router';
import { AdminList, type Column } from '../../admin/list';
import { formatAmount } from '../../admin/numbers';
import type { ProductsClient } from '../../api/clients';
import { unwrap } from '../../api/problems';
import type { QuotaOut } from '../../api/types';
import { useApi } from '../../api/use-api';
import { useI18n } from '../../i18n/provider';
import { dateIn, useWorkspaceToday } from '../../pages/workspace-today';
import { guardCell, writeCsv } from '../../people/csv';
import { canWritePeople, useDirectory } from '../../people/directory';
import { readAll } from '../../reads/pages';
import { usePageQuery, withChosen } from '../../routing/dialog-address';
import { useClients } from '../../session/session';
import { CONTROL_TOUCH, TOUCH } from '../../theme/theme';
import { AddButton } from '../../ui/add-button';
import { Empty } from '../../ui/empty';
import { SelectField } from '../../ui/field';
import { Filters } from '../../ui/filters';
import { Hint } from '../../ui/hint';
import { Loaded } from '../../ui/loaded';
import { Page } from '../../ui/page';
import { type LeaveData, type LeavePerson, readPeople, useLeave, VACATION_DAYS } from './data';
import { leaveYear } from './dates';
import type { BuiltinPageProps } from './pages';

type BalanceOut = Schemas['BalanceOut'];

export interface ReportRow {
  personId: string;
  person: string;
  email: string;
  team: string | null;
  quotaId: string;
  quota: string;
  allowance: number | null;
  /** The allowance of a whole year in full-time work, when the person's is a part of it. */
  full: number | null;
  carriedOver: number;
  adjusted: number;
  taken: number;
  planned: number;
  requested: number;
  /** What the year has or had that can't be used on the day asked for: expired, or valid only later. */
  unusable: number;
  remaining: number;
}

/** Without what adding binary fractions leaves behind (0.30000000000000004); amounts have four decimals. */
const exact = (value: number) => Math.round(value * 10_000) / 10_000 || 0;

export function reportRow(person: LeavePerson, quota: QuotaOut, balance: BalanceOut, email: string): ReportRow {
  const { allowance, allowance_full: full = null, granted, deducted, used, requested, remaining } = balance;
  const carriedOver = balance.carried_over ?? 0;
  const planned = balance.used_future ?? 0;
  return {
    personId: person.id,
    person: person.name,
    email,
    team: person.team,
    quotaId: quota.id,
    quota: quota.name,
    allowance,
    full: full !== null && full !== allowance ? full : null,
    carriedOver,
    adjusted: exact(granted - carriedOver - deducted),
    taken: balance.used_past ?? exact(used - requested - planned),
    planned,
    requested,
    unusable: exact((allowance ?? 0) + granted - deducted - used - remaining),
    remaining,
  };
}

/** The file a spreadsheet in `language` opens: German ones split on `;` and have a decimal comma. */
export function reportCsv(rows: readonly ReportRow[], language: string, t: (code: string) => string): string {
  const semicolon = csvQuery(language).delimiter === 'semicolon';
  const number = (value: number | null) =>
    value === null ? '' : semicolon ? String(value).replace('.', ',') : String(value);
  const several = new Set(rows.map((row) => row.quotaId)).size > 1;
  const columns: [string, (row: ReportRow) => string][] = [
    ['person', (row) => guardCell(row.person)],
    ['email', (row) => guardCell(row.email)],
    ['team', (row) => guardCell(row.team ?? '')],
    ...(several ? [['quota', (row: ReportRow) => guardCell(row.quota)] as [string, (row: ReportRow) => string]] : []),
    ['allowance', (row) => number(row.allowance)],
    ['full', (row) => number(row.full)],
    ['carriedOver', (row) => number(row.carriedOver)],
    ['adjusted', (row) => number(row.adjusted)],
    ['taken', (row) => number(row.taken)],
    ['planned', (row) => number(row.planned)],
    ['requested', (row) => number(row.requested)],
    ...(rows.some((row) => row.unusable !== 0)
      ? [['unusable', (row: ReportRow) => number(row.unusable)] as [string, (row: ReportRow) => string]]
      : []),
    ['remaining', (row) => number(row.remaining)],
  ];
  return writeCsv(
    columns.map(([key]) => t(`app.leave.reports.${key}`)),
    rows.map((row) => columns.map(([, value]) => value(row))),
    semicolon ? ';' : ',',
  );
}

/** Everyone's email by their id; none where People can't be read: the report is there without them. */
async function readEmails(products: ProductsClient, signal: AbortSignal): Promise<Map<string, string>> {
  try {
    const people = await readAll((cursor) =>
      unwrap(
        products.GET('/v1/plugins/products/people', {
          params: { query: { limit: 200, include_former: true, ...(cursor ? { cursor } : {}) } },
          signal,
        }),
      ),
    );
    return new Map(
      people.flatMap(({ id, fields }) => (typeof fields.email === 'string' ? [[id, fields.email] as const] : [])),
    );
  } catch (error) {
    if (signal.aborted) throw error;
    return new Map();
  }
}

export function ReportsPage(props: BuiltinPageProps) {
  const { t } = useI18n();
  const leave = useLeave(props.workspace);
  return (
    <Page wide title={props.title}>
      <Loaded loading={leave.loading && !leave.data} problem={leave.problem} reload={leave.reload}>
        {leave.data &&
          (leave.data.quotas.length === 0 ? (
            <Empty title={t('app.leave.reports.noAllowances')} />
          ) : (
            <Report {...props} data={leave.data} />
          ))}
      </Loaded>
    </Page>
  );
}

/**
 * Whether the allowance had begun in the leave year that ended on `last`: the vacation's always, one made later only
 * when something was counted against it or given. It was made on a day in the company's `zone`, as `last` is one.
 */
const begun = (quota: QuotaOut, last: string, balance: BalanceOut, zone: string) =>
  quota.external_id === VACATION_DAYS ||
  dateIn(zone, new Date(quota.created_at)) <= last ||
  balance.used > 0 ||
  balance.granted > 0 ||
  balance.deducted > 0;

/** The leave years offered, by where they are from today's: `?year=last`. */
const YEARS = { last: -1, this: 0, next: 1 } as const;
const isYear = (value: string | null): value is keyof typeof YEARS => value !== null && Object.hasOwn(YEARS, value);
const NO_TEAM = 'none';

function Report(props: BuiltinPageProps & { data: LeaveData }) {
  const { t, tag } = useI18n();
  const { library, products } = useClients();
  const { data, workspace } = props;
  const [query, write] = usePageQuery();
  const asked = query.get('year');
  const chosen = isYear(asked) ? asked : 'this';
  const offset = YEARS[chosen];
  const today = useWorkspaceToday(data.zone);
  const people = useApi(
    async (signal) => {
      const [listed, emails] = await Promise.all([
        readPeople(library, workspace, signal),
        readEmails(products, signal),
      ]);
      return { listed, emails };
    },
    [library, products, workspace],
  );
  const balances = useApi(
    async (signal) => {
      if (!today) return null;
      const found = await Promise.all(
        data.quotas.map(async (quota) => {
          const year = leaveYear(today, quota.year_start_month, offset);
          const date = offset === 0 ? {} : { date: offset < 0 ? year.last : year.first };
          const items = await readAll((cursor) =>
            unwrap(
              library.GET('/v1/quotas/{quota_id}/balances', {
                params: {
                  path: { quota_id: quota.id },
                  query: { ...date, limit: 1000, ...(cursor ? { cursor } : {}) },
                },
                signal,
              }),
            ),
          );
          return { quota, year, of: new Map(items.map((item) => [item.subject, item])) };
        }),
      );
      return { offset, found };
    },
    [library, data, today, offset],
  );

  const month = data.quotas[0]?.year_start_month ?? 1;
  const yearName = (first: string, last: string) => {
    if (month === 1) return first.slice(0, 4);
    const format = new Intl.DateTimeFormat(tag, { month: 'short', year: 'numeric', timeZone: 'UTC' });
    return `${format.format(new Date(first))} – ${format.format(new Date(last))}`;
  };
  const teams = new Map(
    (people.data?.listed ?? []).flatMap((person) =>
      person.teamNode ? [[person.teamNode, person.team ?? ''] as const] : [],
    ),
  );
  const askedTeam = query.get('team') ?? '';
  const team = askedTeam === NO_TEAM || teams.has(askedTeam) ? askedTeam : '';
  const rows = (people.data?.listed ?? [])
    .filter((person) => team === '' || (person.teamNode ?? NO_TEAM) === team)
    .flatMap((person) =>
      (balances.data?.found ?? []).flatMap(({ quota, year, of }) => {
        const balance = of.get(person.id);
        // Who left before the year began had no leave in it.
        if (!balance || (person.activeUntil !== null && person.activeUntil < year.first)) return [];
        if (!begun(quota, year.last, balance, props.data.zone)) return [];
        return [reportRow(person, quota, balance, people.data?.emails.get(person.id) ?? '')];
      }),
    );
  const amount = (value: number) => formatAmount(value, tag);
  const plain = (key: 'carriedOver' | 'adjusted' | 'taken' | 'planned' | 'requested' | 'unusable' | 'remaining') => ({
    key,
    label: t(`app.leave.reports.${key}`),
    cell: (row: ReportRow) => amount(row[key]),
  });
  const unusable = rows.some((row) => row.unusable !== 0);
  const columns: Column<ReportRow>[] = [
    {
      key: 'person',
      label: t('app.leave.reports.person'),
      cell: (row) => (
        <MuiLink
          component={Link}
          to={`/o/${encodeURIComponent(props.organization)}/people/${encodeURIComponent(row.personId)}`}
          sx={{ fontWeight: 550, [TOUCH]: { display: 'inline-flex', alignItems: 'center', minHeight: CONTROL_TOUCH } }}
        >
          {row.person}
        </MuiLink>
      ),
    },
    { key: 'team', label: t('app.leave.reports.team'), cell: (row) => row.team ?? '' },
    ...(data.quotas.length > 1
      ? [{ key: 'quota', label: t('app.leave.reports.quota'), cell: (row: ReportRow) => row.quota }]
      : []),
    {
      key: 'allowance',
      label: t('app.leave.reports.allowance'),
      cell: (row) => {
        if (row.allowance === null) return '–';
        const own = amount(row.allowance);
        return row.full === null ? own : t('app.leave.reports.proRated', { amount: own, full: amount(row.full) });
      },
    },
    ...(['carriedOver', 'adjusted', 'taken', 'planned', 'requested'] as const).map(plain),
    ...(unusable ? [plain('unusable')] : []),
    plain('remaining'),
  ];
  const download = () => {
    const first = today ? leaveYear(today, month, offset).first : '';
    // The mark tells Excel the file is UTF-8.
    const blob = new Blob(['﻿', reportCsv(rows, tag, t)], { type: 'text/csv;charset=utf-8' });
    saveDownload(blob, `leave-${first}.csv`);
  };
  // The numbers of another year never stand under this one's name.
  const loading = !people.data || balances.data?.offset !== offset;
  // Where the leave plan has nobody at all, the next step is in People.
  const nobody = people.data?.listed.length === 0;
  const mayAdd = canWritePeople(useDirectory());

  return (
    <>
      <Filters>
        <SelectField
          name="year"
          label={t('app.leave.reports.year')}
          value={chosen}
          onChange={(value) => write((now) => withChosen(now, { year: value === 'this' ? '' : value }))}
          options={
            today
              ? Object.entries(YEARS).map(([value, from]) => {
                  const { first, last } = leaveYear(today, month, from);
                  return { value, label: yearName(first, last) };
                })
              : []
          }
        />
        <SelectField
          name="team"
          label={t('app.leave.reports.filterTeam')}
          value={team}
          onChange={(value) => write((now) => withChosen(now, { team: value }))}
          options={[
            { value: '', label: t('app.leave.reports.everyTeam') },
            ...[...teams]
              .sort(([, a], [, b]) => a.localeCompare(b))
              .map(([node, name]) => ({ value: node, label: name })),
            { value: NO_TEAM, label: t('app.leave.reports.noTeam') },
          ]}
        />
        <Button startIcon={<FileDownloadOutlined />} disabled={loading || rows.length === 0} onClick={download}>
          {t('app.leave.reports.export')}
        </Button>
      </Filters>
      <Box sx={{ mt: 2 }}>
        <Loaded
          loading={loading}
          problem={people.problem ?? balances.problem}
          reload={() => {
            if (people.problem) people.reload();
            if (balances.problem) balances.reload();
          }}
        >
          <AdminList
            rows={rows}
            columns={columns}
            rowKey={(row) => `${row.personId} ${row.quotaId}`}
            caption={t('app.leave.reports.caption')}
            empty={t('app.leave.reports.empty')}
            start={
              nobody && mayAdd ? (
                <AddButton to={`/o/${encodeURIComponent(props.organization)}/people/new`}>
                  {t('app.people.add')}
                </AddButton>
              ) : undefined
            }
          />
          {unusable && <Hint>{t('app.leave.reports.unusableHint')}</Hint>}
        </Loaded>
      </Box>
    </>
  );
}
