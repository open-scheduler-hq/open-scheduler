/**
 * A workspace's quotas (`…/workspaces/<id>/quotas`): the list with each quota's booking types, unit, whose it is,
 * period and allowance, deleted from its row after a question. A new one (`…/new`) opens over the list. One's own page
 * (`…/<quota>`) says what it is set to and shows its balances, grants and allowances; "Edit" opens the same form over
 * it: name, booking types (at least one), unit and whose (fixed once it exists), the groups of a quota per group (at
 * least one), period, the year's first month (for a year or a quarter), allowance, what happens when exceeded and a
 * description. A booking type the quota names that's gone is noted there, kept through a rename and dropped when the
 * list changes. Without `admin` in the workspace's actions nothing can be changed.
 */
import Button from '@mui/material/Button';
import type { ApiClient, Problem } from '@open-scheduler/core';
import { useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import type { BookingTypeOut, QuotaIn, QuotaOut, QuotaPatch, ResourceTypeOut } from '../api/types';
import { type ApiState, useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useRouteDialog } from '../routing/dialog-address';
import { useClients } from '../session/session';
import { AddButton, useHolds } from '../ui/add-button';
import { BackLink } from '../ui/back-link';
import { ConfirmButton } from '../ui/confirm-button';
import { Field, FieldGroup, SelectField, TextAreaField } from '../ui/field';
import { useFocusRow } from '../ui/focus-row';
import { FormColumns, FormPart } from '../ui/form-columns';
import { FormDialog } from '../ui/form-dialog';
import { Loaded } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { readBookingTypes } from './booking-types';
import { readCatalog } from './catalog';
import { ChoiceLine, ChoiceList } from './choices';
import { GoneNote } from './gone-ids';
import { GroupsField, groupsOf, sameGroups } from './groups-field';
import { useAdminAccess } from './layout';
import { AdminList, CutNotice, focusAfterRow, Lead, RowRefusal, rowIn, useFocusLater } from './list';
import { everyPage, PAGE } from './names';
import { formatAmount } from './numbers';
import { dialogTitle, together } from './over-list';
import { Part } from './part';
import { Balances } from './quota-balances';
import { QuotaFacts } from './quota-facts';
import { Allowances, CarryOverNow, Grants, Recompute } from './quota-grants';
import { QuotaSettings, settingsBody, yearly } from './quota-settings';
import { readSubjects } from './quota-subjects';
import { formProblem } from './refusal';
import { StatusLine } from './status-line';
import { useWorkspaceAdmin, WorkspaceSection } from './workspace-layout';

const UNITS = ['days', 'hours', 'working_hours', 'bookings'] as const;
const PERS = ['resource', 'user', 'group', 'workspace'] as const;
const PERIODS = ['year', 'quarter', 'month', 'week', 'day', 'none'] as const;
const EXCEEDS = ['reject', 'warn'] as const;
const FORBIDDEN = 'app.quotas.forbidden';

function one<T extends string>(data: FormData, name: string, choices: readonly T[], fallback: T): T {
  const value = String(data.get(name) ?? '');
  return (choices as readonly string[]).includes(value) ? (value as T) : fallback;
}

/** One per group whose groups are all gone: nobody is in any it covers. */
export function limitsNobody(quota: QuotaOut): boolean {
  return quota.per === 'group' && (quota.group_ids ?? []).length === 0;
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
 * A quota per group names its groups alike: at least one when it is made or they change.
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
  const per = stored?.per ?? one(data, 'per', PERS, 'user');
  const groups = per === 'group' ? groupsOf(data, 'group_ids') : [];
  const groupsChanged = per === 'group' && !(stored && sameGroups(groups, stored.group_ids ?? []));
  if (groupsChanged && groups.length === 0) problems.push({ path: ['group_ids'], code: 'app.quotas.groupsNone' });
  if (problems.length > 0) throw formProblem(problems);

  const unit = stored?.unit ?? one(data, 'unit', UNITS, 'days');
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
      ...(per === 'group' ? { group_ids: groups } : {}),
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
  if (groupsChanged) changes.group_ids = groups;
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
    <FormColumns>
      <FormPart>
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
        <div hidden={per !== 'group'}>
          <GroupsField
            name="group_ids"
            hint={t('app.quotas.groupsHint')}
            groups={quota?.group_ids ?? []}
            disabled={disabled}
            shown={per === 'group'}
          />
        </div>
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
        <TextAreaField
          name="description"
          label={t('app.quotas.description')}
          rows={3}
          defaultValue={quota?.description ?? ''}
          disabled={disabled}
        />
      </FormPart>
      <FormPart>
        <QuotaSettings quota={quota} unit={unit} per={per} resourceTypes={props.resourceTypes} disabled={disabled} />
      </FormPart>
    </FormColumns>
  );
}

/**
 * The organization's resource types, for the pro-rating's date fields; none (only a field as saved shows) when they
 * can't be read, e.g. for a workspace's admin the catalog refuses.
 */
function useResourceTypes(): ApiState<readonly ResourceTypeOut[]> {
  const { library } = useClients();
  return useApi(
    (signal) =>
      readCatalog(library, signal, { resourceTypes: true }).then(
        (read) => read.resourceTypes,
        () => [],
      ),
    [library],
  );
}

/** A quota's form; `quota`: null for a new one. */
function QuotaDialog(props: {
  quota: QuotaOut | null;
  types: readonly BookingTypeOut[];
  /** What the form waits for. */
  reading: ApiState<unknown>;
  /** Sends what the form says: a new quota, or what changed of `quota`. */
  onSave(body: QuotaIn | QuotaPatch): Promise<void>;
  onClose(): void;
}) {
  const { t } = useI18n();
  const { workspace, admin } = useWorkspaceAdmin();
  const { quota, types } = props;
  const resourceTypes = useResourceTypes();
  const known = new Set(types.map((type) => type.id));
  return (
    <FormDialog
      title={dialogTitle(t, quota?.id ?? null, quota?.name, {
        new: 'app.quotas.new',
        list: 'app.workspaceAdmin.quotas',
      })}
      maxWidth="md"
      submit={t(quota ? 'app.save' : 'app.quotas.create')}
      disabled={!admin}
      notes={{ forbidden: t(FORBIDDEN) }}
      reading={together(props.reading, resourceTypes)}
      onSubmit={(data) => props.onSave(quotaBody(data, quota, workspace.id, known))}
      onClose={props.onClose}
    >
      {!admin && <Notice kind="info">{t('app.adminWorkspaces.onlyAdmins')}</Notice>}
      <QuotaFields quota={quota} types={types} resourceTypes={resourceTypes.data ?? []} disabled={!admin} />
    </FormDialog>
  );
}

/** `…/quotas` and `…/quotas/new`: the list; `…/quotas/<id>`: that quota's own page. */
export function QuotasPage() {
  const { quota = 'new' } = useParams();
  return quota === 'new' ? <QuotaList /> : <QuotaPage key={quota} id={quota} />;
}

function QuotaList() {
  const { t, tag, translator } = useI18n();
  const { library } = useClients();
  const { workspace, admin, base } = useWorkspaceAdmin();
  const read = useApi(
    async (signal) => {
      const [quotas, types] = await Promise.all([
        readQuotas(library, signal, workspace.id),
        readBookingTypes(library, signal, workspace.id),
      ]);
      return { quotas, types: types.items };
    },
    [library, workspace.id],
  );
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const [refusal, setRefusal] = useState<{ id: string; problem: Problem } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const listArea = useRef<HTMLDivElement>(null);
  const later = useFocusLater();
  const focusRow = useFocusRow(read.data, statusLine);
  const dialog = useRouteDialog('quota');

  const create = async (body: QuotaIn | QuotaPatch) => {
    const made = await unwrap(library.POST('/v1/quotas', { body: body as QuotaIn }));
    setRefusal(null);
    setNote(t('app.admin.added', { name: made.name }));
    read.reload();
    focusRow(made.id);
  };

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

  const names = new Map((read.data?.types ?? []).map((type) => [type.id, type.name]));
  const quotas = read.data?.quotas.items.filter((quota) => !removed.has(quota.id));
  const holds = useHolds(quotas);
  const start = admin ? <AddButton {...dialog.link('new')}>{t('app.quotas.new')}</AddButton> : undefined;
  return (
    <WorkspaceSection label="app.workspaceAdmin.quotas" actions={holds && start}>
      <StatusLine ref={statusLine}>{note}</StatusLine>
      <Lead>
        {!admin && <Notice kind="info">{t('app.adminWorkspaces.onlyAdmins')}</Notice>}
        <CutNotice cut={read.data?.quotas.cut} problem={read.problem} />
      </Lead>
      <Loaded loading={read.loading} problem={read.problem} reload={read.reload} kept={read.data !== undefined}>
        <div ref={listArea}>
          <AdminList<QuotaOut>
            caption={t('app.workspaceAdmin.quotas')}
            empty={t('app.quotas.none')}
            start={start}
            rows={quotas ?? []}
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
                      const name = names.get(id);
                      return name === undefined ? [] : [name];
                    })
                    .join(', '),
              },
              { key: 'unit', label: t('app.quotas.unit'), cell: (quota) => t(`app.quotas.unit.${quota.unit}`) },
              {
                key: 'per',
                label: t('app.quotas.per'),
                cell: (quota) => t(limitsNobody(quota) ? 'app.quotas.noGroups' : `app.quotas.per.${quota.per}`),
              },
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
      {dialog.value && (
        <QuotaDialog
          quota={null}
          types={read.data?.types ?? []}
          reading={read}
          onSave={create}
          onClose={dialog.close}
        />
      )}
    </WorkspaceSection>
  );
}

/** Why some numbers don't show: a private type counts, or did so on some days; null for a quota that tells of none. */
function privateNoteOf(quota: QuotaOut, types: readonly BookingTypeOut[]): string | null {
  const dated = new Set((quota.counted_days ?? []).map((days) => days.booking_type_id));
  const counted = types.filter(
    (type) => type.privacy === 'private' && (quota.booking_type_ids.includes(type.id) || dated.has(type.id)),
  );
  if (counted.length === 0) return null;
  const note = counted.every((type) => dated.has(type.id)) ? 'app.quotas.privateSomeNote' : 'app.quotas.privateNote';
  return quota.per === 'group' ? `${note}Groups` : note;
}

function QuotaPage(props: { id: string }) {
  const { t } = useI18n();
  const clients = useClients();
  const { library } = clients;
  const { workspace, admin, base } = useWorkspaceAdmin();
  const { scope } = useAdminAccess();
  const { id } = props;
  const read = useApi(
    (signal) => unwrap(library.GET('/v1/quotas/{quota_id}', { params: { path: { quota_id: id } }, signal })),
    [library, id],
  );
  const types = useApi((signal) => readBookingTypes(library, signal, workspace.id), [library, workspace.id]);
  const resourceTypes = useResourceTypes();
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState<QuotaOut | null>(null);
  const [gone, setGone] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const quota = saved ?? read.data;
  const changed = () => setVersion((value) => value + 1);
  const subjects = useApi(
    (signal) => (quota ? readSubjects(clients, signal, quota, workspace.id, scope.tenant, t) : Promise.resolve(null)),
    [clients, quota?.id, quota?.per, quota?.group_ids?.join('\n'), workspace.id, scope.tenant],
  );
  const all = <BackLink to={`${base}/quotas`}>{t('app.quotas.all')}</BackLink>;

  if (gone || read.problem?.status === 404 || (quota && quota.workspace_id !== workspace.id)) {
    return (
      <WorkspaceSection label="app.workspaceAdmin.quotas">
        {all}
        <p>{t('app.quotas.gone')}</p>
      </WorkspaceSection>
    );
  }

  const save = async (body: QuotaIn | QuotaPatch) => {
    if (Object.keys(body).length === 0) return setNote(t('app.admin.unchanged'));
    try {
      setSaved(await unwrap(library.PATCH('/v1/quotas/{quota_id}', { params: { path: { quota_id: id } }, body })));
    } catch (error) {
      if (problemOf(error).problem.status !== 404) throw error;
      return setGone(true);
    }
    setNote(t('app.admin.saved'));
    changed(); // its allowance or its groups may be others now
  };

  const privateNote = quota ? privateNoteOf(quota, types.data?.items ?? []) : null;
  const section = quota?.name ?? t('app.workspaceAdmin.quotas');
  return (
    <Page
      title={section}
      documentTitle={t('app.workspaceAdmin.tab', { section, workspace: workspace.name })}
      actions={
        admin &&
        quota &&
        types.data && (
          <Button
            onClick={() => {
              setNote(null);
              setEditing(true);
            }}
          >
            {t('app.quotas.edit')}
          </Button>
        )
      }
    >
      {all}
      <StatusLine>{note}</StatusLine>
      {(!admin || privateNote || (quota && limitsNobody(quota))) && (
        <Lead>
          {!admin && <Notice kind="info">{t('app.adminWorkspaces.onlyAdmins')}</Notice>}
          {quota && limitsNobody(quota) && <Notice kind="warning">{t('app.quotas.limitsNobody')}</Notice>}
          {privateNote && <Notice kind="info">{t(privateNote)}</Notice>}
        </Lead>
      )}
      <Loaded
        loading={(read.loading && !quota) || (types.loading && !types.data) || !resourceTypes.data}
        problem={read.problem ?? types.problem}
        reload={() => {
          read.reload();
          types.reload();
        }}
      >
        {quota && types.data && (
          <>
            <QuotaFacts
              quota={quota}
              types={types.data.items}
              resourceTypes={resourceTypes.data ?? []}
              subjects={subjects.data ?? null}
            />
            <Part title={t('app.quotas.balances')}>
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
                <Grants
                  quota={quota}
                  subjects={subjects.data}
                  privateType={privateNote !== null}
                  disabled={!admin}
                  onChanged={changed}
                />
                <Allowances
                  quota={quota}
                  subjects={subjects.data}
                  privateType={privateNote !== null}
                  disabled={!admin}
                  onChanged={changed}
                />
                {quota.carry_over && (
                  <Part title={t('app.carryOver.title')}>
                    <CarryOverNow quota={quota} disabled={!admin} onChanged={changed} />
                  </Part>
                )}
                <Part title={t('app.recompute.title')}>
                  <Recompute quota={quota} subjects={subjects.data} disabled={!admin} onChanged={changed} />
                </Part>
              </>
            )}
          </>
        )}
      </Loaded>
      {editing && quota && (
        <QuotaDialog
          quota={quota}
          types={types.data?.items ?? []}
          reading={types}
          onSave={save}
          onClose={() => setEditing(false)}
        />
      )}
    </Page>
  );
}
