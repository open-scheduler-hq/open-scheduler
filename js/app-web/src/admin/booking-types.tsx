/**
 * A workspace's booking types (`…/workspaces/<id>/booking-types`): the list with each
 * type's color, whether it needs approval, what it blocks and whether it's private, deleted from its row (a type
 * bookings still use is kept, and its row says why); a new one (`…/new`) and one's own page (`…/<type>`) share a
 * form: name, color, description, approval, capacity use, what it blocks (with what each choice means), conflicts,
 * granularity, privacy, the custom fields and the rules. A new type starts with the schema's defaults; saving one
 * sends only what changed and takes the server's answer as the new start. Without `admin` in the workspace's
 * actions everything is off.
 */
import type { ApiClient, FieldDef, Problem } from '@open-scheduler/core';
import { useId, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import type { BookingTypeIn, BookingTypeOut, BookingTypePatch } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { AddButton, useHolds } from '../ui/add-button';
import { BackLink } from '../ui/back-link';
import { Coloured } from '../ui/coloured';
import { ConfirmButton } from '../ui/confirm-button';
import { CheckboxField, Field, FieldGroup, SelectField, TextAreaField } from '../ui/field';
import { Form } from '../ui/form';
import { FormColumns, FormPart, LongForm } from '../ui/form-columns';
import { Loaded } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Page } from '../ui/page';
import { Tag } from '../ui/tag';
import { ApprovalStagesEditor, sameStages, stagesOf } from './approval-stages';
import { BudgetSection, deleteBudgets } from './budget';
import { ChoiceLine, ChoiceList } from './choices';
import { FieldDefsEditor, fieldDefsOf, sameFieldDefs, useFieldTypes } from './field-defs';
import { AdminList, CutNotice, focusAfterRow, Lead, RowRefusal, rowIn, useFocusLater } from './list';
import { everyPage, PAGE } from './names';
import { RulesEditor, rulesOf, rulesTouched, sameRules, useResourceFields, useRuleKinds } from './rules-editor';
import { StatusLine } from './status-line';
import { useWorkspaceAdmin, WorkspaceSection } from './workspace-layout';

const BLOCKS = ['everywhere', 'shared', 'workspace'] as const;
const GRANULARITIES = ['any', 'minute', 'half_day', 'day'] as const;
export const FORBIDDEN_PRIVATE = 'app.bookingTypes.forbidden';

type Blocks = (typeof BLOCKS)[number];
type Granularity = (typeof GRANULARITIES)[number];

function textOf(data: FormData, name: string): string {
  return String(data.get(name) ?? '').trim();
}

/** The form's values as `BookingTypeIn` holds them (without the workspace). */
interface Values {
  name: string;
  color: string;
  description: string | null;
  approval: 'none' | 'required';
  default_amount: number | null;
  blocks: Blocks;
  on_conflict: 'reject' | 'warn';
  granularity: Granularity;
  minute_step: number;
  privacy: 'public' | 'private';
  private_label: string;
  field_defs: FieldDef[];
  /** Who checks its bookings out and back in (M8 spec §5.1). */
  handover: Handover;
  /** Staffing (M8 spec §7): whether its bookings may be tentative, its category, whether it's archived. */
  tentative: boolean;
  category: string | null;
  archived: boolean;
}

const HANDOVERS = ['none', 'staff', 'self'] as const;
type Handover = (typeof HANDOVERS)[number];

function valuesOf(data: FormData, stored: BookingTypeOut | null): Values {
  const amount = textOf(data, 'default_amount');
  const one = <T extends string>(name: string, choices: readonly T[], fallback: T): T => {
    const value = textOf(data, name);
    return (choices as readonly string[]).includes(value) ? (value as T) : fallback;
  };
  return {
    name: textOf(data, 'name'),
    color: textOf(data, 'color').toLowerCase() || '#3b82f6',
    description: textOf(data, 'description') || null,
    approval: data.get('approval') ? 'required' : 'none',
    default_amount: amount === '' ? null : Number(amount),
    blocks: one('blocks', BLOCKS, 'shared'),
    on_conflict: one('on_conflict', ['reject', 'warn'] as const, 'reject'),
    granularity: one('granularity', GRANULARITIES, 'any'),
    minute_step: Number(textOf(data, 'minute_step') || '1'),
    privacy: one('privacy', ['public', 'private'] as const, 'public'),
    private_label: textOf(data, 'private_label'),
    field_defs: fieldDefsOf(data, 'field_defs', stored?.field_defs ?? []),
    handover: one('handover', HANDOVERS, 'none'),
    tentative: data.get('tentative') !== null,
    category: textOf(data, 'category') || null,
    archived: data.get('archived') !== null,
  };
}

/**
 * The `BookingTypeIn` of a new type (`stored` null), or the `BookingTypePatch` of what changed against `stored`: the
 * color compared without its case, `minute_step` only with whole minutes, `private_label` only when private, the
 * field definitions as `fieldDefsOf` reads them, the rules as `rulesOf` reads them and only when one changed (`known`:
 * the workspace's booking types, so an overlap rule's gone types are dropped then), the approval stages as `stagesOf`
 * reads them and only when they changed (a new type's only when it has some); unchanged keys are left out.
 */
export function bookingTypeBody(
  data: FormData,
  stored: BookingTypeOut | null,
  workspaceId: string,
  known: ReadonlySet<string> = new Set(),
): BookingTypeIn | BookingTypePatch {
  const values = valuesOf(data, stored);
  if (!stored) {
    const { minute_step, private_label, handover, tentative, category, archived, ...rest } = values;
    const rules = rulesOf(data, 'rules', [], null, known);
    const approval_stages = stagesOf(data, 'approval_stages', []);
    return {
      workspace_id: workspaceId,
      ...rest,
      ...(values.granularity === 'minute' ? { minute_step } : {}),
      ...(values.privacy === 'private' ? { private_label } : {}),
      ...(rules.length > 0 ? { rules } : {}),
      ...(approval_stages.length > 0 ? { approval_stages } : {}),
      ...(handover !== 'none' ? { handover } : {}),
      ...(tentative ? { tentative } : {}),
      ...(category !== null ? { category } : {}),
      ...(archived ? { archived } : {}),
    };
  }
  const changes: BookingTypePatch = {};
  if (values.name !== stored.name) changes.name = values.name;
  if (values.color !== stored.color.toLowerCase()) changes.color = values.color;
  if (values.description !== stored.description) changes.description = values.description;
  if (values.approval !== stored.approval) changes.approval = values.approval;
  if (values.default_amount !== stored.default_amount) changes.default_amount = values.default_amount;
  if (values.blocks !== stored.blocks) changes.blocks = values.blocks;
  if (values.on_conflict !== stored.on_conflict) changes.on_conflict = values.on_conflict;
  if (values.granularity !== stored.granularity) changes.granularity = values.granularity;
  if (values.granularity === 'minute' && values.minute_step !== stored.minute_step) {
    changes.minute_step = values.minute_step;
  }
  if (values.privacy !== stored.privacy) changes.privacy = values.privacy;
  if (values.privacy === 'private' && values.private_label !== stored.private_label) {
    changes.private_label = values.private_label;
  }
  if (!sameFieldDefs(values.field_defs, stored.field_defs)) changes.field_defs = values.field_defs;
  if (values.handover !== (stored.handover ?? 'none')) changes.handover = values.handover;
  if (values.tentative !== (stored.tentative ?? false)) changes.tentative = values.tentative;
  if (values.category !== (stored.category ?? null)) changes.category = values.category;
  if (values.archived !== (stored.archived ?? false)) changes.archived = values.archived;
  if (rulesTouched(data, 'rules', stored.rules.length)) {
    const rules = rulesOf(data, 'rules', stored.rules, stored.id, known);
    if (!sameRules(rules, stored.rules)) changes.rules = rules;
  }
  const stages = stagesOf(data, 'approval_stages', stored.approval_stages ?? []);
  if (!sameStages(stages, stored.approval_stages ?? [])) changes.approval_stages = stages;
  return changes;
}

/** Radios under a legend, each with what it means beneath its name. */
function Choices<T extends string>(props: {
  name: string;
  legend: string;
  choices: readonly { value: T; label: string; hint?: string }[];
  /** The one chosen at first. */
  value: T;
  disabled: boolean;
  onChange?(value: T): void;
}) {
  const [chosen, setChosen] = useState(props.value);
  return (
    <FieldGroup name={props.name} legend={props.legend}>
      <ChoiceList>
        {props.choices.map((choice) => (
          <ChoiceLine
            key={choice.value}
            kind="radio"
            name={props.name}
            value={choice.value}
            label={choice.label}
            hint={choice.hint}
            checked={choice.value === chosen}
            disabled={props.disabled}
            onChange={() => {
              setChosen(choice.value);
              props.onChange?.(choice.value);
            }}
          />
        ))}
      </ChoiceList>
    </FieldGroup>
  );
}

function TypeFields(props: {
  type: BookingTypeOut | null;
  disabled: boolean;
  /** The workspace's booking types (for "No overlap"). */
  types: readonly BookingTypeOut[];
}) {
  const { t } = useI18n();
  const fieldTypes = useFieldTypes();
  const ruleKinds = useRuleKinds();
  const resourceFields = useResourceFields();
  const { type, disabled } = props;
  const [granularity, setGranularity] = useState<string>(type?.granularity ?? 'any');
  const [privacy, setPrivacy] = useState<string>(type?.privacy ?? 'public');
  const categoriesId = useId();
  // The workspace's categories, offered as typed (M8 spec §7.2): one spelling each, sorted.
  const categories = [...new Set(props.types.map((item) => item.category).filter((value) => !!value))].sort((a, b) =>
    String(a).localeCompare(String(b)),
  );
  return (
    <FormColumns>
      <FormPart>
        <Field
          name="name"
          label={t('app.bookingTypes.name')}
          required
          autoComplete="off"
          defaultValue={type?.name}
          disabled={disabled}
        />
        <Field
          name="color"
          label={t('app.bookingTypes.color')}
          type="color"
          defaultValue={(type?.color ?? '#3b82f6').toLowerCase()}
          disabled={disabled}
        />
        <TextAreaField
          name="description"
          label={t('app.bookingTypes.description')}
          rows={2}
          defaultValue={type?.description ?? ''}
          disabled={disabled}
        />
        <CheckboxField
          name="approval"
          label={t('app.bookingTypes.approval')}
          hint={t('app.bookingTypes.approvalHint')}
          defaultChecked={type?.approval === 'required'}
          disabled={disabled}
        />
        <CheckboxField
          name="tentative"
          label={t('app.bookingTypes.tentative')}
          hint={t('app.bookingTypes.tentativeHint')}
          defaultChecked={type?.tentative === true}
          disabled={disabled}
        />
        <Field
          name="category"
          label={t('app.bookingTypes.category')}
          hint={t('app.bookingTypes.categoryHint')}
          autoComplete="off"
          maxLength={100}
          list={categoriesId}
          defaultValue={type?.category ?? ''}
          disabled={disabled}
        />
        <datalist id={categoriesId}>
          {categories.map((category) => (
            <option key={category} value={String(category)} />
          ))}
        </datalist>
        <CheckboxField
          name="archived"
          label={t('app.bookingTypes.archived')}
          hint={t('app.bookingTypes.archivedHint')}
          defaultChecked={type?.archived === true}
          disabled={disabled}
        />
      </FormPart>
      <FormPart>
        <Field
          name="default_amount"
          label={t('app.bookingTypes.amount')}
          hint={t('app.bookingTypes.amountHint')}
          type="number"
          min="0"
          step="any"
          defaultValue={type?.default_amount ?? ''}
          disabled={disabled}
        />
        <Choices
          name="blocks"
          legend={t('app.bookingTypes.blocks')}
          choices={BLOCKS.map((value) => ({
            value,
            label: t(`app.bookingTypes.blocks.${value}`),
            hint: t(`app.bookingTypes.blocksHint.${value}`),
          }))}
          value={type?.blocks ?? 'shared'}
          disabled={disabled}
        />
        <Choices
          name="on_conflict"
          legend={t('app.bookingTypes.onConflict')}
          choices={(['reject', 'warn'] as const).map((value) => ({
            value,
            label: t(`app.bookingTypes.conflict.${value}`),
          }))}
          value={type?.on_conflict ?? 'reject'}
          disabled={disabled}
        />
        <SelectField
          name="granularity"
          label={t('app.bookingTypes.granularity')}
          options={GRANULARITIES.map((value) => ({ value, label: t(`app.bookingTypes.granularity.${value}`) }))}
          value={granularity}
          onChange={setGranularity}
          disabled={disabled}
        />
        <div hidden={granularity !== 'minute'}>
          <Field
            name="minute_step"
            label={t('app.bookingTypes.minuteStep')}
            hint={t('app.bookingTypes.minuteStepHint')}
            type="number"
            min="1"
            max="1440"
            step="1"
            defaultValue={type?.minute_step ?? 1}
            disabled={disabled}
          />
        </div>
        <Choices
          name="privacy"
          legend={t('app.bookingTypes.privacy')}
          choices={(['public', 'private'] as const).map((value) => ({
            value,
            label: t(`app.bookingTypes.privacy.${value}`),
          }))}
          value={type?.privacy ?? 'public'}
          disabled={disabled}
          onChange={setPrivacy}
        />
        <div hidden={privacy !== 'private'}>
          <Field
            name="private_label"
            label={t('app.bookingTypes.privateLabel')}
            hint={t('app.bookingTypes.privateLabelHint')}
            autoComplete="off"
            defaultValue={type?.private_label ?? ''}
            disabled={disabled}
          />
        </div>
        <SelectField
          name="handover"
          label={t('app.bookingTypes.handover')}
          hint={t('app.bookingTypes.handoverHint')}
          options={HANDOVERS.map((value) => ({ value, label: t(`app.bookingTypes.handover.${value}`) }))}
          defaultValue={type?.handover ?? 'none'}
          disabled={disabled}
        />
      </FormPart>
      <FieldDefsEditor
        name="field_defs"
        legend={t('app.bookingTypes.fields')}
        defaultValue={type?.field_defs ?? []}
        types={fieldTypes.types}
        disabled={disabled}
      />
      <FormPart>
        <RulesEditor
          name="rules"
          defaultValue={type?.rules ?? []}
          self={type?.id ?? null}
          types={props.types.filter((item) => item.id !== type?.id)}
          ruleKinds={ruleKinds}
          resourceFields={resourceFields}
          disabled={disabled}
        />
        <ApprovalStagesEditor
          name="approval_stages"
          defaultValue={type?.approval_stages ?? []}
          resourceFields={resourceFields}
          privateType={privacy === 'private'}
          disabled={disabled}
        />
      </FormPart>
    </FormColumns>
  );
}

/** Every page of the workspace's booking types. */
export async function readBookingTypes(
  library: ApiClient,
  signal: AbortSignal,
  workspaceId: string,
): Promise<{ items: BookingTypeOut[]; cut: boolean }> {
  return everyPage((cursor) =>
    unwrap(
      library.GET('/v1/booking-types', {
        params: { query: { workspace_id: workspaceId, limit: PAGE, ...(cursor ? { cursor } : {}) } },
        signal,
      }),
    ),
  );
}

export function BookingTypesPage() {
  const { t, translator } = useI18n();
  const { library } = useClients();
  const { workspace, admin, base } = useWorkspaceAdmin();
  const read = useApi((signal) => readBookingTypes(library, signal, workspace.id), [library, workspace.id]);
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const [refusal, setRefusal] = useState<{ id: string; problem: Problem } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const listArea = useRef<HTMLDivElement>(null);
  const later = useFocusLater();
  const yesNo = (value: boolean) => t(value ? 'app.yes' : 'app.no');

  const remove = async (type: BookingTypeOut) => {
    setRefusal(null);
    setNote(null);
    const moveOn = focusAfterRow(rowIn(listArea.current, type.id), statusLine.current);
    try {
      await unwrap(
        library.DELETE('/v1/booking-types/{booking_type_id}', { params: { path: { booking_type_id: type.id } } }),
      );
    } catch (error) {
      const found = problemOf(error);
      if (found.handled) return;
      if (found.problem.status !== 404) {
        setRefusal({ id: type.id, problem: found.problem });
        return;
      }
    }
    const budgetsGone = await deleteBudgets(library, workspace.id, type.id);
    setRemoved((before) => new Set([...before, type.id]));
    setNote(t(budgetsGone ? 'app.bookingTypes.deleted' : 'app.bookingTypes.deletedBudgetLeft'));
    later(moveOn);
  };

  const types = read.data?.items
    .filter((type) => !removed.has(type.id))
    // Archived types last, each group in the read's order.
    .sort((a, b) => Number(a.archived === true) - Number(b.archived === true));
  const holds = useHolds(types);
  const start = admin ? <AddButton to={`${base}/booking-types/new`}>{t('app.bookingTypes.new')}</AddButton> : undefined;
  return (
    <WorkspaceSection label="app.workspaceAdmin.bookingTypes" actions={holds && start}>
      <StatusLine ref={statusLine}>{note}</StatusLine>
      <Lead>
        {!admin && <Notice kind="info">{t('app.adminWorkspaces.onlyAdmins')}</Notice>}
        <CutNotice cut={read.data?.cut} problem={read.problem} />
      </Lead>
      <Loaded loading={read.loading && !read.data} problem={read.problem} reload={read.reload}>
        <div ref={listArea}>
          <AdminList<BookingTypeOut>
            caption={t('app.workspaceAdmin.bookingTypes')}
            empty={t('app.bookingTypes.none')}
            start={start}
            rows={types ?? []}
            rowKey={(type) => type.id}
            columns={[
              {
                key: 'name',
                label: t('app.bookingTypes.name'),
                cell: (type) => (
                  <Coloured color={type.color}>
                    <Link to={`${base}/booking-types/${type.id}`}>{type.name}</Link>
                    {type.archived === true && (
                      <>
                        {' '}
                        <Tag>{t('app.bookingTypes.archivedBadge')}</Tag>
                      </>
                    )}
                  </Coloured>
                ),
              },
              {
                key: 'approval',
                label: t('app.bookingTypes.approval'),
                cell: (type) => yesNo(type.approval === 'required'),
              },
              {
                key: 'blocks',
                label: t('app.bookingTypes.blocks'),
                cell: (type) => t(`app.bookingTypes.blocks.${type.blocks}`),
              },
              {
                key: 'private',
                label: t('app.bookingTypes.private'),
                cell: (type) => yesNo(type.privacy === 'private'),
              },
              {
                key: 'category',
                label: t('app.bookingTypes.category'),
                cell: (type) => type.category ?? '',
              },
            ]}
            actions={(type) => (
              <>
                <ConfirmButton
                  label={t('app.delete')}
                  confirm={t('app.bookingTypes.deleteConfirm')}
                  disabled={!admin}
                  onConfirm={() => void remove(type)}
                />
                {refusal?.id === type.id && (
                  <RowRefusal>
                    {translator.formatProblem(refusal.problem)}
                    {refusal.problem.code === 'forbidden' && ` ${t(FORBIDDEN_PRIVATE)}`}
                  </RowRefusal>
                )}
              </>
            )}
          />
        </div>
      </Loaded>
    </WorkspaceSection>
  );
}

export function NewBookingTypePage() {
  const { t } = useI18n();
  const { library } = useClients();
  const { workspace, admin, base } = useWorkspaceAdmin();
  const navigate = useNavigate();
  const types = useApi((signal) => readBookingTypes(library, signal, workspace.id), [library, workspace.id]);
  const known = new Set((types.data?.items ?? []).map((item) => item.id));

  const create = async (data: FormData) => {
    const type = await unwrap(
      library.POST('/v1/booking-types', { body: bookingTypeBody(data, null, workspace.id, known) as BookingTypeIn }),
    );
    navigate(`${base}/booking-types/${type.id}`);
  };

  return (
    <WorkspaceSection label="app.bookingTypes.new">
      <BackLink to={`${base}/booking-types`}>{t('app.bookingTypes.all')}</BackLink>
      {!admin && (
        <Lead>
          <Notice kind="info">{t('app.adminWorkspaces.onlyAdmins')}</Notice>
        </Lead>
      )}
      <Loaded loading={types.loading && !types.data} problem={types.problem} reload={types.reload}>
        <LongForm>
          <Form
            onSubmit={create}
            submit={t('app.bookingTypes.create')}
            disabled={!admin}
            notes={{ forbidden: t(FORBIDDEN_PRIVATE) }}
          >
            <TypeFields type={null} disabled={!admin} types={types.data?.items ?? []} />
          </Form>
        </LongForm>
      </Loaded>
    </WorkspaceSection>
  );
}

export function BookingTypePage() {
  const { t } = useI18n();
  const { library } = useClients();
  const { workspace, admin, base } = useWorkspaceAdmin();
  const { type: id = '' } = useParams();
  const read = useApi(
    (signal) =>
      unwrap(library.GET('/v1/booking-types/{booking_type_id}', { params: { path: { booking_type_id: id } }, signal })),
    [library, id],
  );
  // The workspace's types, for "No overlap": the form waits for them, so a rule's other types aren't taken for gone.
  const types = useApi((signal) => readBookingTypes(library, signal, workspace.id), [library, workspace.id]);
  const known = new Set((types.data?.items ?? []).map((item) => item.id));
  const [saved, setSaved] = useState<BookingTypeOut | null>(null);
  const [gone, setGone] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const later = useFocusLater();
  const type = saved?.id === id ? saved : read.data;
  const all = <BackLink to={`${base}/booking-types`}>{t('app.bookingTypes.all')}</BackLink>;

  if (gone || read.problem?.status === 404 || (type && type.workspace_id !== workspace.id)) {
    return (
      <WorkspaceSection label="app.workspaceAdmin.bookingTypes">
        {all}
        <p>{t('app.bookingTypes.gone')}</p>
      </WorkspaceSection>
    );
  }

  const save = async (data: FormData) => {
    if (!type) return;
    setNote(null);
    const changes = bookingTypeBody(data, type, workspace.id, known) as BookingTypePatch;
    if (Object.keys(changes).length === 0) {
      setNote(t('app.admin.unchanged'));
      return;
    }
    try {
      setSaved(
        await unwrap(
          library.PATCH('/v1/booking-types/{booking_type_id}', {
            params: { path: { booking_type_id: type.id } },
            body: changes,
          }),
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

  return (
    <Page
      title={type?.name ?? t('app.workspaceAdmin.bookingTypes')}
      documentTitle={t('app.workspaceAdmin.tab', {
        section: type?.name ?? t('app.workspaceAdmin.bookingTypes'),
        workspace: workspace.name,
      })}
    >
      {all}
      <StatusLine ref={statusLine}>{note}</StatusLine>
      {!admin && (
        <Lead>
          <Notice kind="info">{t('app.adminWorkspaces.onlyAdmins')}</Notice>
        </Lead>
      )}
      <Loaded
        loading={(read.loading && !type) || (types.loading && !types.data)}
        problem={read.problem ?? types.problem}
        reload={() => {
          read.reload();
          types.reload();
        }}
      >
        {type && types.data && (
          <LongForm>
            <Form
              key={type.updated_at + JSON.stringify(type)}
              onSubmit={save}
              submit={t('app.save')}
              disabled={!admin}
              notes={{ forbidden: t(FORBIDDEN_PRIVATE) }}
            >
              <TypeFields type={type} disabled={!admin} types={types.data.items} />
            </Form>
          </LongForm>
        )}
        {type && admin && <BudgetSection type={type} base={base} disabled={!admin} />}
      </Loaded>
    </Page>
  );
}
