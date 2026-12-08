/**
 * The organization's data in the admin area (`/o/<id>/admin/data`; part H1 plan, Task 10, decision 13): three CSV
 * exports through the `library` client, each saved under the server's file name, each asked in the UI's language
 * (`csvQuery`: German with semicolons). Bookings: a workspace, its days as that workspace's midnights, the statuses
 * checked (none: every status). Resources: every workspace's or one's. Balances: a workspace's quota on a day. A refusal
 * shows at its form. When the server's `csv` plugin is off, the page says so and shows no form.
 */
import { attachmentName, csvQuery, saveDownload } from '@open-scheduler/elements/plugins';
import { useState } from 'react';
import { useParams } from 'react-router';
import { unwrap } from '../api/problems';
import type { WorkspaceOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { usePlugins } from '../plugins/load';
import { useClients } from '../session/session';
import { Field, FieldGroup, SelectField } from '../ui/field';
import { Form } from '../ui/form';
import { Loaded } from '../ui/loaded';
import { Page } from '../ui/page';
import { readCatalog } from './catalog';
import { formProblem, useRereadOnForbidden } from './refusal';
import { dayStart, nextDay, todayIn } from './zoned';

const STATUSES = ['requested', 'confirmed', 'declined', 'cancelled'] as const;

/** `date`'s local day as `YYYY-MM-DD`. */
function dayOf(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The start of `day` (`YYYY-MM-DD`, or the day after with `plus`) in `zone`, as an instant (never the browser's zone). */
function midnight(day: string, zone: string, plus = 0): string {
  return dayStart(plus ? nextDay(day) : day, zone);
}

/** A `GET` that answers a CSV file: saved under the server's name. */
async function download(
  call: Promise<{ data?: Blob; error?: unknown; response: Response }>,
  fallback: string,
): Promise<void> {
  let response: Response | null = null;
  const blob = await unwrap(
    call.then((result) => {
      response = result.response;
      return result;
    }),
  );
  const named = attachmentName((response as Response | null)?.headers.get('content-disposition') ?? null);
  saveDownload(blob, named ?? fallback);
}

function text(data: FormData, name: string): string {
  return String(data.get(name) ?? '').trim();
}

/** The exports' workspaces to choose from, or `workspace`, fixed (a workspace's own data: no choice shown). */
interface ExportProps {
  workspaces: readonly WorkspaceOut[];
  workspace?: WorkspaceOut;
}

export function BookingsExport(props: ExportProps) {
  const { t, language } = useI18n();
  const { library } = useClients();
  // This month: the fixed workspace's, else the browser's (the workspace is chosen after the days are shown).
  const today = props.workspace ? todayIn(props.workspace.time_zone) : dayOf(new Date());
  const first = `${today.slice(0, 8)}01`;
  const last = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0)).toISOString().slice(0, 10);

  const submit = async (data: FormData) => {
    const workspace = props.workspace ?? props.workspaces.find((item) => item.id === text(data, 'workspace_id'));
    const from = text(data, 'from');
    const to = text(data, 'to');
    const missing = [
      ...(workspace ? [] : [{ path: ['workspace_id'], code: 'app.data.chooseWorkspace' }]),
      ...(from ? [] : [{ path: ['from'], code: 'app.data.chooseDay' }]),
      ...(to ? [] : [{ path: ['to'], code: 'app.data.chooseDay' }]),
    ];
    if (missing.length > 0 || !workspace) throw formProblem(missing);
    const status = data.getAll('status').map(String) as (typeof STATUSES)[number][];
    await download(
      library.GET('/v1/plugins/csv/bookings', {
        params: {
          query: {
            workspace_id: workspace.id,
            from: midnight(from, workspace.time_zone),
            to: midnight(to, workspace.time_zone, 1),
            ...(status.length > 0 ? { status } : {}),
            ...csvQuery(language),
          },
        },
        parseAs: 'blob',
      }),
      'bookings.csv',
    );
  };

  return (
    <section className="admin-section" aria-labelledby="data-bookings-heading">
      <h2 id="data-bookings-heading">{t('app.data.bookings')}</h2>
      <p>{t('app.data.bookingsHint')}</p>
      <Form label={t('app.data.bookings')} onSubmit={submit} submit={t('app.data.downloadBookings')}>
        {!props.workspace && (
          <SelectField
            name="workspace_id"
            label={t('app.data.workspace')}
            options={props.workspaces.map((item) => ({ value: item.id, label: item.name }))}
          />
        )}
        <Field name="from" label={t('app.data.firstDay')} type="date" required defaultValue={first} />
        <Field name="to" label={t('app.data.lastDay')} type="date" required defaultValue={last} />
        <FieldGroup name="status" legend={t('app.data.statuses')} hint={t('app.data.statusesHint')}>
          {STATUSES.map((status) => (
            <label key={status} className="choice">
              <input type="checkbox" name="status" value={status} /> {t(`app.status.${status}`)}
            </label>
          ))}
        </FieldGroup>
      </Form>
    </section>
  );
}

export function ResourcesExport(props: ExportProps) {
  const { t, language } = useI18n();
  const { library } = useClients();
  const [one, setOne] = useState(false);

  const submit = async (data: FormData) => {
    const workspaceId = props.workspace?.id ?? (one ? text(data, 'workspace_id') : '');
    if (one && !workspaceId) throw formProblem([{ path: ['workspace_id'], code: 'app.data.chooseWorkspace' }]);
    await download(
      library.GET('/v1/plugins/csv/resources', {
        params: { query: { ...(workspaceId ? { workspace_id: workspaceId } : {}), ...csvQuery(language) } },
        parseAs: 'blob',
      }),
      'resources.csv',
    );
  };

  return (
    <section className="admin-section" aria-labelledby="data-resources-heading">
      <h2 id="data-resources-heading">{t('app.data.resources')}</h2>
      <Form label={t('app.data.resources')} onSubmit={submit} submit={t('app.data.downloadResources')}>
        {props.workspace ? (
          <p className="field-hint">{t('app.data.thisWorkspace', { name: props.workspace.name })}</p>
        ) : (
          <fieldset className="field field-group">
            <legend>{t('app.data.whichResources')}</legend>
            {(['every', 'one'] as const).map((choice) => (
              <label key={choice} className="choice">
                <input
                  type="radio"
                  name="resources_scope"
                  value={choice}
                  checked={one === (choice === 'one')}
                  onChange={() => setOne(choice === 'one')}
                />{' '}
                {t(`app.data.resourcesScope.${choice}`)}
              </label>
            ))}
          </fieldset>
        )}
        {one && !props.workspace && (
          <SelectField
            name="workspace_id"
            label={t('app.data.workspace')}
            options={props.workspaces.map((item) => ({ value: item.id, label: item.name }))}
          />
        )}
      </Form>
    </section>
  );
}

export function BalancesExport(props: ExportProps) {
  const { t, language } = useI18n();
  const { library } = useClients();
  const [chosen, setChosen] = useState(props.workspaces[0]?.id ?? '');
  const workspaceId = props.workspace?.id ?? chosen;
  const zone = (props.workspace ?? props.workspaces.find((item) => item.id === workspaceId))?.time_zone;
  // The quotas with the workspace they were read for: a list read for another one is never offered (review I2).
  const quotas = useApi(
    async (signal) => ({
      workspaceId,
      items: workspaceId
        ? (
            await unwrap(
              library.GET('/v1/quotas', { params: { query: { workspace_id: workspaceId, limit: 200 } }, signal }),
            )
          ).items
        : [],
    }),
    [library, workspaceId],
  );
  const current = quotas.data?.workspaceId === workspaceId ? quotas.data.items : undefined;

  const submit = async (data: FormData) => {
    const quotaId = text(data, 'quota_id');
    if (!quotaId) throw formProblem([{ path: ['quota_id'], code: 'app.data.chooseQuota' }]);
    const date = text(data, 'date');
    await download(
      library.GET('/v1/plugins/csv/balances', {
        params: { query: { quota_id: quotaId, ...(date ? { date } : {}), ...csvQuery(language) } },
        parseAs: 'blob',
      }),
      'balances.csv',
    );
  };

  return (
    <section className="admin-section" aria-labelledby="data-balances-heading">
      <h2 id="data-balances-heading">{t('app.data.balances')}</h2>
      <Form
        label={t('app.data.balances')}
        onSubmit={submit}
        submit={t('app.data.downloadBalances')}
        disabled={current === undefined || current.length === 0}
      >
        {!props.workspace && (
          <SelectField
            name="balances_workspace"
            label={t('app.data.workspace')}
            options={props.workspaces.map((item) => ({ value: item.id, label: item.name }))}
            value={workspaceId}
            onChange={(event) => setChosen(event.currentTarget.value)}
          />
        )}
        <Loaded
          loading={current === undefined && quotas.problem === null}
          problem={quotas.problem}
          reload={quotas.reload}
        >
          {current?.length === 0 ? (
            <p className="field-hint">{t('app.data.noQuotas')}</p>
          ) : (
            <SelectField
              key={workspaceId}
              name="quota_id"
              label={t('app.data.quota')}
              options={(current ?? []).map((quota) => ({ value: quota.id, label: quota.name }))}
            />
          )}
        </Loaded>
        <Field
          key={zone ?? ''}
          name="date"
          label={t('app.data.on')}
          type="date"
          defaultValue={zone ? todayIn(zone) : dayOf(new Date())}
        />
      </Form>
    </section>
  );
}

export function DataPage() {
  const { t } = useI18n();
  const { library } = useClients();
  const { org = '' } = useParams();
  const plugins = usePlugins(org);
  const catalog = useApi((signal) => readCatalog(library, signal, { workspaces: true }), [library]);
  useRereadOnForbidden(catalog.problem);
  const off = plugins.server !== null && !plugins.server.names.has('csv');
  const workspaces = catalog.data?.workspaces ?? [];

  return (
    <Page title={t('app.admin.data')}>
      <p>{t('app.data.intro')}</p>
      {plugins.failed && !plugins.server ? (
        <div className="notice problem">
          <p role="alert">{t('app.plugins.failed')}</p>
          <button type="button" className="button" onClick={plugins.retry}>
            {t('app.retry')}
          </button>
        </div>
      ) : off ? (
        <p className="notice">{t('app.data.csvOff')}</p>
      ) : (
        <Loaded
          loading={!plugins.server || (catalog.loading && !catalog.data)}
          problem={catalog.problem}
          reload={catalog.reload}
        >
          {catalog.data?.cut && <p className="notice">{t('app.admin.catalogCut')}</p>}
          <BookingsExport workspaces={workspaces} />
          <ResourcesExport workspaces={workspaces} />
          <BalancesExport workspaces={workspaces} />
        </Loaded>
      )}
    </Page>
  );
}
