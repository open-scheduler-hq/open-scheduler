/**
 * A workspace's quotas (`…/workspaces/<id>/quotas`): the list with each quota's
 * booking types, unit, whose it is, period and allowance, deleted from its row after a question; a new one (`…/new`)
 * and one's own page (`…/<quota>`) share a form: name, booking types (at least one), unit and whose (fixed once it
 * exists), period, the year's first month (for a year or a quarter), allowance, what happens when exceeded and a
 * description. A booking type the quota names that's gone is noted, kept through a rename and dropped when the list
 * changes. The quota's page then shows its balances. Without `admin` in the workspace's actions everything is off.
 */
import Button from '@mui/material/Button';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import type { ApiClient, Problem } from '@open-scheduler/core';
import { type ReactNode, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import type { BookingTypeOut, QuotaIn, QuotaOut, QuotaPatch, ResourceTypeOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { Actions } from '../ui/actions';
import { ConfirmButton } from '../ui/confirm-button';
import { Field, FieldGroup, SelectField, TextAreaField } from '../ui/field';
import { Form } from '../ui/form';
import { Loaded } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { readBookingTypes } from './booking-types';
import { readCatalog } from './catalog';
import { ChoiceLine, ChoiceList } from './choices';
import { GoneNote } from './gone-ids';
import { useAdminAccess } from './layout';
import { AdminList, focusAfterRow, Lead, RowRefusal, rowIn, useFocusLater } from './list';
import { everyPage, PAGE } from './names';
import { formatAmount } from './numbers';
import { Balances } from './quota-balances';
import { Allowances, CarryOverNow, Grants, Recompute } from './quota-grants';
import { QuotaSettings, settingsBody } from './quota-settings';
import { readSubjects } from './quota-subjects';
import { formProblem } from './refusal';
import { StatusLine } from './status-line';
import { useWorkspaceAdmin, WorkspaceSection } from './workspace-layout';

const UNITS = ['days', 'hours', 'working_hours', 'bookings'] as const;
const PERS = ['resource', 'user', 'workspace'] as const;
const PERIODS = ['year', 'quarter', 'month', 'week', 'day', 'none'] as const;
const EXCEEDS = ['reject', 'warn'] as const;
const FORBIDDEN = 'app.quotas.forbidden';

/** Whether a period starts its year in a chosen month. */
function yearly(period: string): boolean {
  return period === 'year' || period === 'quarter';
}

function one<T extends string>(data: FormData, name: string, choices: readonly T[], fallback: T): T {
  const value = String(data.get(name) ?? '');
  return (choices as readonly string[]).includes(value) ? (value as T) : fallback;
}

/** Every page of the workspace's quotas. */
export async function readQuotas(
  library: ApiClient,
  signal: AbortSignal,
  workspaceId: string,
): Promise<{ items: QuotaOut[]; cut: boolean }> {
  return everyPage((cursor) =>
    unwrap(
      library.GET('/v1/quotas', {
        params: { query: { workspace_id: workspaceId, limit: PAGE, ...(cursor ? { cursor } : {}) } },
        signal,
      }),
    ),
  );
}

/**
 * The `QuotaIn` of a new quota (`stored` null), or the `QuotaPatch` of what changed against `stored`: unit and whose
 * never once it exists; the booking types only when the checked ones differ from the stored ones that still exist
 * (`known`), so a gone type is dropped then and kept through any other change; none checked is refused at the field.
 */
export function quotaBody(
  data: FormData,
  stored: QuotaOut | null,
  workspaceId: string,
  known: ReadonlySet<string>,
): QuotaIn | QuotaPatch {
  const text = (name: string) => String(data.get(name) ?? '').trim();
  const ids = data.getAll('booking_type_ids').map(String);
  const allowanceText = text('allowance');
  const allowance = allowanceText === '' ? null : Number(allowanceText);
  const problems: { path: string[]; code: string }[] = [];
  if (allowance !== null && (!Number.isFinite(allowance) || allowance < 0)) {
    problems.push({ path: ['allowance'], code: 'app.quotas.allowanceInvalid' });
  }
  const kept = stored ? stored.booking_type_ids.filter((id) => known.has(id)) : [];
  const typesChanged = !stored || ids.length !== kept.length || ids.some((id) => !kept.includes(id));
  if (typesChanged && ids.length === 0) problems.push({ path: ['booking_type_ids'], code: 'app.quotas.typesNone' });
  if (problems.length > 0) throw formProblem(problems);

  const unit = stored?.unit ?? one(data, 'unit', UNITS, 'days');
  const per = stored?.per ?? one(data, 'per', PERS, 'user');
  const settings = settingsBody(data, stored, unit, per);
  const period = one(data, 'period', PERIODS, stored?.period ?? 'year');
  const yearStart = Number(text('year_start_month') || '1');
  const onExceed = one(data, 'on_exceed', EXCEEDS, 'reject');
  const description = text('description') || null;
  if (!stored) {
    return {
      workspace_id: workspaceId,
      name: text('name'),
      booking_type_ids: ids,
      unit,
      per,
      period,
      ...(yearly(period) ? { year_start_month: yearStart } : {}),
      allowance,
      on_exceed: onExceed,
      ...settings,
      description,
    };
  }
  const changes: QuotaPatch = {};
  if (text('name') !== stored.name) changes.name = text('name');
  if (typesChanged) changes.booking_type_ids = ids;
  if (period !== stored.period) changes.period = period;
  if (yearly(period) && yearStart !== stored.year_start_month) changes.year_start_month = yearStart;
  if (allowance !== stored.allowance) changes.allowance = allowance;
  if (onExceed !== stored.on_exceed) changes.on_exceed = onExceed;
  if (description !== stored.description) changes.description = description;
  return { ...changes, ...settings };
}

function QuotaFields(props: {
  quota: QuotaOut | null;
  types: readonly BookingTypeOut[];
  resourceTypes: readonly ResourceTypeOut[];
  disabled: boolean;
}) {
  const { t, tag } = useI18n();
  const { quota, disabled } = props;
  const [period, setPeriod] = useState<string>(quota?.period ?? 'year');
  const [unit, setUnit] = useState<string>(quota?.unit ?? 'days');
  const [per, setPer] = useState<string>(quota?.per ?? 'user');
  const known = new Set(props.types.map((type) => type.id));
  const gone = (quota?.booking_type_ids ?? []).filter((id) => !known.has(id)).length;
  const fixed = quota ? t('app.quotas.fixed') : undefined;
  const months = new Intl.DateTimeFormat(tag, { month: 'long', timeZone: 'UTC' });
  return (
    <>
      <Field name="name" label={t('app.quotas.name')} required defaultValue={quota?.name ?? ''} disabled={disabled} />
      <FieldGroup name="booking_type_ids" legend={t('app.quotas.bookingTypes')}>
        <ChoiceList>
          {props.types.map((type) => (
            <ChoiceLine
              key={type.id}
              kind="checkbox"
              name="booking_type_ids"
              value={type.id}
              label={type.name}
              defaultChecked={quota?.booking_type_ids.includes(type.id) ?? false}
              disabled={disabled}
            />
          ))}
        </ChoiceList>
        <GoneNote count={gone} />
      </FieldGroup>
      <SelectField
        name="unit"
        label={t('app.quotas.unit')}
        hint={fixed}
        options={UNITS.map((value) => ({ value, label: t(`app.quotas.unit.${value}`) }))}
        defaultValue={quota?.unit ?? 'days'}
        disabled={disabled || quota !== null}
        onChange={setUnit}
      />
      <SelectField
        name="per"
        label={t('app.quotas.per')}
        hint={fixed}
        options={PERS.map((value) => ({ value, label: t(`app.quotas.per.${value}`) }))}
        defaultValue={quota?.per ?? 'user'}
        disabled={disabled || quota !== null}
        onChange={setPer}
      />
      <SelectField
        name="period"
        label={t('app.quotas.period')}
        options={PERIODS.map((value) => ({ value, label: t(`app.quotas.period.${value}`) }))}
        defaultValue={quota?.period ?? 'year'}
        disabled={disabled}
        onChange={setPeriod}
      />
      <div hidden={!yearly(period)}>
        <SelectField
          name="year_start_month"
          label={t('app.quotas.yearStart')}
          options={Array.from({ length: 12 }, (_, index) => ({
            value: String(index + 1),
            label: months.format(new Date(Date.UTC(2026, index, 1))),
          }))}
          defaultValue={String(quota?.year_start_month ?? 1)}
          disabled={disabled}
        />
      </div>
      <Field
        name="allowance"
        label={t('app.quotas.allowance')}
        hint={t('app.quotas.allowanceHint')}
        type="number"
        min="0"
        step="any"
        inputMode="decimal"
        defaultValue={quota?.allowance ?? ''}
        disabled={disabled}
      />
      <SelectField
        name="on_exceed"
        label={t('app.quotas.onExceed')}
        options={EXCEEDS.map((value) => ({ value, label: t(`app.quotas.onExceed.${value}`) }))}
        defaultValue={quota?.on_exceed ?? 'reject'}
        disabled={disabled}
      />
      <QuotaSettings quota={quota} unit={unit} per={per} resourceTypes={props.resourceTypes} disabled={disabled} />
      <TextAreaField
        name="description"
        label={t('app.quotas.description')}
        rows={3}
        defaultValue={quota?.description ?? ''}
        disabled={disabled}
      />
    </>
  );
}

/**
 * The organization's resource types, for the pro-rating's date fields; none (only a field as saved shows) when they
 * can't be read, e.g. for a workspace's admin the catalog refuses.
 */
function useResourceTypes(): readonly ResourceTypeOut[] {
  const { library } = useClients();
  const read = useApi((signal) => readCatalog(library, signal, { resourceTypes: true }).catch(() => null), [library]);
  return read.data?.resourceTypes ?? [];
}

export function QuotasPage() {
  const { t, tag, translator } = useI18n();
  const { library } = useClients();
  const { workspace, admin, base } = useWorkspaceAdmin();
  const read = useApi(
    async (signal) => {
      const [quotas, types] = await Promise.all([
        readQuotas(library, signal, workspace.id),
        readBookingTypes(library, signal, workspace.id),
      ]);
      return { quotas, types: new Map(types.items.map((type) => [type.id, type.name])) };
    },
    [library, workspace.id],
  );
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const [refusal, setRefusal] = useState<{ id: string; problem: Problem } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const listArea = useRef<HTMLDivElement>(null);
  const later = useFocusLater();

  const remove = async (quota: QuotaOut) => {
    setRefusal(null);
    setNote(null);
    const moveOn = focusAfterRow(rowIn(listArea.current, quota.id), statusLine.current);
    try {
      await unwrap(library.DELETE('/v1/quotas/{quota_id}', { params: { path: { quota_id: quota.id } } }));
    } catch (error) {
      const found = problemOf(error);
      if (found.handled) return;
      if (found.problem.status !== 404) {
        setRefusal({ id: quota.id, problem: found.problem });
        return;
      }
    }
    setRemoved((before) => new Set([...before, quota.id]));
    setNote(t('app.quotas.deleted'));
    later(moveOn);
  };

  const names = read.data?.types;
  return (
    <WorkspaceSection label="app.workspaceAdmin.quotas">
      <StatusLine ref={statusLine}>{note}</StatusLine>
      <Lead>
        {admin ? (
          <Actions>
            <Button variant="contained" color="primary" component={Link} to={`${base}/quotas/new`}>
              {t('app.quotas.new')}
            </Button>
          </Actions>
        ) : (
          <Notice kind="info">{t('app.adminWorkspaces.onlyAdmins')}</Notice>
        )}
        {read.data?.quotas.cut && <Notice kind="warning">{t('app.admin.catalogCut')}</Notice>}
      </Lead>
      <Loaded loading={read.loading && !read.data} problem={read.problem} reload={read.reload}>
        <div ref={listArea}>
          <AdminList<QuotaOut>
            caption={t('app.workspaceAdmin.quotas')}
            empty={t('app.quotas.none')}
            rows={(read.data?.quotas.items ?? []).filter((quota) => !removed.has(quota.id))}
            rowKey={(quota) => quota.id}
            columns={[
              {
                key: 'name',
                label: t('app.quotas.name'),
                cell: (quota) => <Link to={`${base}/quotas/${quota.id}`}>{quota.name}</Link>,
              },
              {
                key: 'types',
                label: t('app.quotas.bookingTypes'),
                cell: (quota) =>
                  quota.booking_type_ids
                    .flatMap((id) => {
                      const name = names?.get(id);
                      return name === undefined ? [] : [name];
                    })
                    .join(', '),
              },
              { key: 'unit', label: t('app.quotas.unit'), cell: (quota) => t(`app.quotas.unit.${quota.unit}`) },
              { key: 'per', label: t('app.quotas.per'), cell: (quota) => t(`app.quotas.per.${quota.per}`) },
              {
                key: 'period',
                label: t('app.quotas.period'),
                cell: (quota) => t(`app.quotas.period.${quota.period}`),
              },
              {
                key: 'allowance',
                label: t('app.quotas.allowance'),
                cell: (quota) =>
                  quota.allowance === null ? t('app.quotas.onlyGrants') : formatAmount(quota.allowance, tag),
              },
            ]}
            actions={(quota) => (
              <>
                <ConfirmButton
                  label={t('app.delete')}
                  confirm={t('app.quotas.deleteConfirm')}
                  question={t('app.quotas.deleteQuestion')}
                  disabled={!admin}
                  onConfirm={() => void remove(quota)}
                />
                {refusal?.id === quota.id && <RowRefusal>{translator.formatProblem(refusal.problem)}</RowRefusal>}
              </>
            )}
          />
        </div>
      </Loaded>
    </WorkspaceSection>
  );
}

export function NewQuotaPage() {
  const { t } = useI18n();
  const { library } = useClients();
  const { workspace, admin, base } = useWorkspaceAdmin();
  const navigate = useNavigate();
  const types = useApi((signal) => readBookingTypes(library, signal, workspace.id), [library, workspace.id]);
  const resourceTypes = useResourceTypes();
  const known = new Set((types.data?.items ?? []).map((type) => type.id));

  const create = async (data: FormData) => {
    const quota = await unwrap(
      library.POST('/v1/quotas', { body: quotaBody(data, null, workspace.id, known) as QuotaIn }),
    );
    navigate(`${base}/quotas/${quota.id}`);
  };

  return (
    <WorkspaceSection label="app.quotas.new">
      <p>
        <Link to={`${base}/quotas`}>{t('app.quotas.all')}</Link>
      </p>
      {!admin && (
        <Lead>
          <Notice kind="info">{t('app.adminWorkspaces.onlyAdmins')}</Notice>
        </Lead>
      )}
      <Loaded loading={types.loading && !types.data} problem={types.problem} reload={types.reload}>
        <Form onSubmit={create} submit={t('app.quotas.create')} disabled={!admin} notes={{ forbidden: t(FORBIDDEN) }}>
          <QuotaFields quota={null} types={types.data?.items ?? []} resourceTypes={resourceTypes} disabled={!admin} />
        </Form>
      </Loaded>
    </WorkspaceSection>
  );
}

const Block = styled('section')({ marginTop: 32 });

/** A part of a quota's page under its form: its balances, its grants. */
function Part(props: { id: string; title: string; children: ReactNode }) {
  return (
    <Block aria-labelledby={props.id}>
      <Typography variant="h2" id={props.id} sx={{ mb: 1.5 }}>
        {props.title}
      </Typography>
      {props.children}
    </Block>
  );
}

export function QuotaPage() {
  const { t } = useI18n();
  const clients = useClients();
  const { library } = clients;
  const { workspace, admin, base } = useWorkspaceAdmin();
  const { scope } = useAdminAccess();
  const { quota: id = '' } = useParams();
  const read = useApi(
    (signal) => unwrap(library.GET('/v1/quotas/{quota_id}', { params: { path: { quota_id: id } }, signal })),
    [library, id],
  );
  const types = useApi((signal) => readBookingTypes(library, signal, workspace.id), [library, workspace.id]);
  const resourceTypes = useResourceTypes();
  const known = new Set((types.data?.items ?? []).map((type) => type.id));
  const [saved, setSaved] = useState<QuotaOut | null>(null);
  const [gone, setGone] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const later = useFocusLater();
  const quota = saved?.id === id ? saved : read.data;
  const changed = () => setVersion((value) => value + 1);
  const subjects = useApi(
    (signal) => (quota ? readSubjects(clients, signal, quota, workspace.id, scope.tenant, t) : Promise.resolve(null)),
    [clients, quota?.id, quota?.per, workspace.id, scope.tenant],
  );
  const all = (
    <p>
      <Link to={`${base}/quotas`}>{t('app.quotas.all')}</Link>
    </p>
  );

  if (gone || read.problem?.status === 404 || (quota && quota.workspace_id !== workspace.id)) {
    return (
      <WorkspaceSection label="app.workspaceAdmin.quotas">
        <p>{t('app.quotas.gone')}</p>
        {all}
      </WorkspaceSection>
    );
  }

  const save = async (data: FormData) => {
    if (!quota) return;
    setNote(null);
    const changes = quotaBody(data, quota, workspace.id, known) as QuotaPatch;
    if (Object.keys(changes).length === 0) {
      setNote(t('app.admin.unchanged'));
      return;
    }
    try {
      setSaved(
        await unwrap(
          library.PATCH('/v1/quotas/{quota_id}', { params: { path: { quota_id: quota.id } }, body: changes }),
        ),
      );
    } catch (error) {
      if (problemOf(error).problem.status === 404) {
        setGone(true);
        return;
      }
      throw error;
    }
    setNote(t('app.admin.saved'));
    later(() => statusLine.current?.focus());
  };

  const privateType = (types.data?.items ?? []).some(
    (type) => type.privacy === 'private' && (quota?.booking_type_ids.includes(type.id) ?? false),
  );
  const section = quota?.name ?? t('app.workspaceAdmin.quotas');
  return (
    <Page title={section} documentTitle={t('app.workspaceAdmin.tab', { section, workspace: workspace.name })}>
      {all}
      <StatusLine ref={statusLine}>{note}</StatusLine>
      {(!admin || privateType) && (
        <Lead>
          {!admin && <Notice kind="info">{t('app.adminWorkspaces.onlyAdmins')}</Notice>}
          {privateType && <Notice kind="info">{t('app.quotas.privateNote')}</Notice>}
        </Lead>
      )}
      <Loaded
        loading={(read.loading && !quota) || (types.loading && !types.data)}
        problem={read.problem ?? types.problem}
        reload={() => {
          read.reload();
          types.reload();
        }}
      >
        {quota && types.data && (
          <>
            <Form
              key={quota.updated_at + JSON.stringify(quota)}
              onSubmit={save}
              submit={t('app.save')}
              disabled={!admin}
              notes={{ forbidden: t(FORBIDDEN) }}
            >
              <QuotaFields quota={quota} types={types.data.items} resourceTypes={resourceTypes} disabled={!admin} />
            </Form>
            <Part id="quota-balances" title={t('app.quotas.balances')}>
              {subjects.problem ? (
                <Loaded loading={false} problem={subjects.problem} reload={subjects.reload}>
                  {null}
                </Loaded>
              ) : (
                <Balances quota={quota} zone={workspace.time_zone} subjects={subjects.data ?? null} version={version} />
              )}
            </Part>
            {subjects.data && (
              <>
                <Part id="quota-grants" title={t('app.grants.title')}>
                  <Grants
                    quota={quota}
                    subjects={subjects.data}
                    privateType={privateType}
                    disabled={!admin}
                    onChanged={changed}
                  />
                </Part>
                <Part id="quota-allowances" title={t('app.allowances.title')}>
                  <Allowances
                    quota={quota}
                    subjects={subjects.data}
                    privateType={privateType}
                    disabled={!admin}
                    onChanged={changed}
                  />
                </Part>
                {quota.carry_over && (
                  <Part id="quota-carry-over" title={t('app.carryOver.title')}>
                    <CarryOverNow quota={quota} disabled={!admin} onChanged={changed} />
                  </Part>
                )}
                <Part id="quota-recompute" title={t('app.recompute.title')}>
                  <Recompute quota={quota} subjects={subjects.data} disabled={!admin} onChanged={changed} />
                </Part>
              </>
            )}
          </>
        )}
      </Loaded>
    </Page>
  );
}
