/**
 * A workspace's booking types (`…/workspaces/<id>/booking-types`): the list with each type's color, whether it needs
 * approval, what it blocks and whether it's private, its budget (budget.tsx) and deleted from its row (a type bookings
 * still use is kept, and its row says why). A new one (`…/new`) and one's own fields (`…/<type>`) open over the list:
 * name, color, description, approval, capacity use, what it blocks (with what each choice means), conflicts,
 * granularity, privacy, the custom fields and the rules. A new type starts with the schema's defaults; saving one sends
 * only what changed. Without `admin` in the workspace's actions everything is off.
 */
import Button from '@mui/material/Button';
import type { ApiClient, FieldDef, Problem } from '@open-scheduler/core';
import { useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import type { BookingTypeIn, BookingTypeOut, BookingTypePatch } from '../api/types';
import { type ApiState, useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useRouteDialog } from '../routing/dialog-address';
import { useClients } from '../session/session';
import { AddButton, useHolds } from '../ui/add-button';
import { Coloured } from '../ui/coloured';
import { ConfirmButton } from '../ui/confirm-button';
import { CheckboxField, Field, FieldGroup, SelectField, TextAreaField } from '../ui/field';
import { useFocusRow } from '../ui/focus-row';
import { FormColumns, FormPart } from '../ui/form-columns';
import { FormDialog } from '../ui/form-dialog';
import { Loaded } from '../ui/loaded';
import { Notice } from '../ui/notice';
import { Tag } from '../ui/tag';
import { ApprovalStagesEditor, sameStages, stagesOf } from './approval-stages';
import { BudgetDialog, deleteBudgets } from './budget';
import { ChoiceLine, ChoiceList } from './choices';
import { FieldDefsEditor, fieldDefsOf, sameFieldDefs, useFieldTypes } from './field-defs';
import { AdminList, CutNotice, focusAfterRow, Lead, RowActions, RowRefusal, rowIn, useFocusLater } from './list';
import { everyPage, PAGE } from './names';
import { dialogTitle, together } from './over-list';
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

interface BookingTypes {
  items: BookingTypeOut[];
  cut: boolean;
}

/** Every page of the workspace's booking types. */
export async function readBookingTypes(
  library: ApiClient,
  signal: AbortSignal,
  workspaceId: string,
): Promise<BookingTypes> {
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
  const focusRow = useFocusRow(read.data, statusLine);
  const dialog = useRouteDialog('type');
  const [budgeted, setBudgeted] = useState<BookingTypeOut | null>(null);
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

  const done = (said: string, changed: string | null) => {
    setRefusal(null);
    setNote(said);
    if (changed === null) return;
    read.reload();
    focusRow(changed);
  };

  const types = read.data?.items
    .filter((type) => !removed.has(type.id))
    // Archived types last, each group in the read's order.
    .sort((a, b) => Number(a.archived === true) - Number(b.archived === true));
  const holds = useHolds(types);
  const start = admin ? <AddButton {...dialog.link('new')}>{t('app.bookingTypes.new')}</AddButton> : undefined;
  return (
    <WorkspaceSection label="app.workspaceAdmin.bookingTypes" actions={holds && start}>
      <StatusLine ref={statusLine}>{note}</StatusLine>
      <Lead>
        {!admin && <Notice kind="info">{t('app.adminWorkspaces.onlyAdmins')}</Notice>}
        <CutNotice cut={read.data?.cut} problem={read.problem} />
      </Lead>
      <Loaded loading={read.loading} problem={read.problem} reload={read.reload} kept={read.data !== undefined}>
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
                    <Link {...dialog.link(type.id)}>{type.name}</Link>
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
                <RowActions>
                  {admin && <Button onClick={() => setBudgeted(type)}>{t('app.budget.title')}</Button>}
                  <ConfirmButton
                    label={t('app.delete')}
                    confirm={t('app.bookingTypes.deleteConfirm')}
                    disabled={!admin}
                    onConfirm={() => void remove(type)}
                  />
                </RowActions>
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
      {dialog.value && (
        <BookingTypeDialog
          key={dialog.value}
          id={dialog.value === 'new' ? null : dialog.value}
          types={read}
          onDone={done}
          onClose={dialog.close}
        />
      )}
      {budgeted && (
        <BudgetDialog
          type={budgeted}
          base={base}
          onDone={(said) => done(said, null)}
          onClose={() => setBudgeted(null)}
        />
      )}
    </WorkspaceSection>
  );
}

/** A booking type's form; `id`: null for a new one. */
function BookingTypeDialog(props: {
  id: string | null;
  /** The workspace's types, for "No overlap": the form waits for them, so a rule's other types aren't taken for gone. */
  types: ApiState<BookingTypes>;
  /** What was done, in words, and the type the list shows another way now, if any. */
  onDone(said: string, changed: string | null): void;
  onClose(): void;
}) {
  const { t } = useI18n();
  const { library } = useClients();
  const { workspace, admin } = useWorkspaceAdmin();
  const { id, types } = props;
  const read = useApi(
    async (signal) =>
      id === null
        ? null
        : unwrap(
            library.GET('/v1/booking-types/{booking_type_id}', { params: { path: { booking_type_id: id } }, signal }),
          ),
    [library, id],
  );
  const type = read.data ?? null;
  const all = types.data?.items ?? [];
  const name = type?.name ?? all.find((each) => each.id === id)?.name;
  const known = new Set(all.map((item) => item.id));
  const gone = read.problem?.status === 404 || (type !== null && type.workspace_id !== workspace.id);

  const save = async (data: FormData) => {
    if (!type) {
      const made = await unwrap(
        library.POST('/v1/booking-types', { body: bookingTypeBody(data, null, workspace.id, known) as BookingTypeIn }),
      );
      props.onDone(t('app.admin.added', { name: made.name }), made.id);
      return;
    }
    const changes = bookingTypeBody(data, type, workspace.id, known) as BookingTypePatch;
    if (Object.keys(changes).length === 0) return props.onDone(t('app.admin.unchanged'), null);
    try {
      await unwrap(
        library.PATCH('/v1/booking-types/{booking_type_id}', {
          params: { path: { booking_type_id: type.id } },
          body: changes,
        }),
      );
    } catch (error) {
      if (problemOf(error).problem.status !== 404) throw error;
      return props.onDone(t('app.bookingTypes.gone'), type.id);
    }
    props.onDone(t('app.admin.saved'), type.id);
  };

  return (
    <FormDialog
      title={
        !admin && name && !gone
          ? name
          : dialogTitle(t, id, gone ? undefined : name, {
              new: 'app.bookingTypes.new',
              list: 'app.workspaceAdmin.bookingTypes',
            })
      }
      maxWidth="md"
      submit={t(id === null ? 'app.bookingTypes.create' : 'app.save')}
      disabled={!admin}
      notes={{ forbidden: t(FORBIDDEN_PRIVATE) }}
      reading={together(read, types)}
      gone={gone && t('app.bookingTypes.gone')}
      onSubmit={save}
      onClose={props.onClose}
    >
      {!admin && <Notice kind="info">{t('app.adminWorkspaces.onlyAdmins')}</Notice>}
      <TypeFields type={type} disabled={!admin} types={all} />
    </FormDialog>
  );
}
