/**
 * The resource types (`/o/<id>/admin/advanced/resource-types`): each with its capacity unit, default capacity, calendar
 * and how many custom fields it has, deleted from its row (a type resources still use is kept, and its row says why).
 * A new one (`…/new`) and one's own fields (`…/<id>`) open over the list: name, capacity unit (in English and German,
 * each with its singular), default capacity, calendar, description and the custom field definitions. Saving sends only
 * what changed.
 */
import type { Problem } from '@open-scheduler/core';
import { type CapacityUnit, type FieldDef, unitLabel } from '@open-scheduler/core';
import { Fragment, useRef, useState } from 'react';
import { Link } from 'react-router';
import { problemOf, unwrap } from '../api/problems';
import type { CalendarOut, ResourceTypeOut } from '../api/types';
import { type ApiState, useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useRouteDialog } from '../routing/dialog-address';
import { useClients } from '../session/session';
import { AddButton, useHolds } from '../ui/add-button';
import { ConfirmButton } from '../ui/confirm-button';
import { Field, FieldGroup, SelectField, TextAreaField } from '../ui/field';
import { useFocusRow } from '../ui/focus-row';
import { FormColumns, FormPart } from '../ui/form-columns';
import { FormDialog } from '../ui/form-dialog';
import { Loaded } from '../ui/loaded';
import { Page } from '../ui/page';
import { type Catalog, readCatalog } from './catalog';
import { FieldDefsEditor, type FieldTypeOption, fieldDefsOf, sameFieldDefs, useFieldTypes } from './field-defs';
import { AdminList, CutNotice, focusAfterRow, RowRefusal, rowIn, useFocusLater } from './list';
import { dialogTitle, together } from './over-list';
import { useRereadOnForbidden } from './refusal';
import { StatusLine } from './status-line';

type Translate = (key: string, values?: Record<string, unknown>) => string;

/** A calendar's name as a list shows it: its name, "None", or that it's gone. */
export function calendarName(t: Translate, calendars: readonly CalendarOut[], id: string | null): string {
  if (!id) return t('app.calendars.none');
  return calendars.find((calendar) => calendar.id === id)?.name ?? t('app.calendars.gone');
}

/** The calendar choices: none, each calendar, and a stored one that's gone (kept as it is). */
export function calendarOptions(t: Translate, calendars: readonly CalendarOut[], stored: string | null) {
  return [
    { value: '', label: t('app.calendars.none') },
    ...calendars.map((calendar) => ({ value: calendar.id, label: calendar.name })),
    ...(stored && !calendars.some((calendar) => calendar.id === stored)
      ? [{ value: stored, label: t('app.calendars.gone') }]
      : []),
  ];
}

function textOf(data: FormData, name: string): string {
  return String(data.get(name) ?? '').trim();
}

/** The languages a unit has fields for, the app's own; a unit's texts in others are kept as they are. */
const UNIT_LANGUAGES = ['en', 'de'] as const;

/** What a new type counts, the library's default. */
const NEW_UNIT: CapacityUnit = {
  capacity_unit: 'units',
  capacity_unit_texts: { en: { one: 'unit', other: 'units' }, de: { other: 'Stück' } },
};

type UnitInput = string | Record<string, string | { one: string; other: string }>;

/** A unit's texts by language; one text for everyone stands in the reader's, where they'd look for it. */
function unitTexts(unit: CapacityUnit, language: 'en' | 'de'): NonNullable<CapacityUnit['capacity_unit_texts']> {
  const texts = unit.capacity_unit_texts ?? {};
  return Object.keys(texts).length > 0 ? texts : { [language]: { other: unit.capacity_unit } };
}

/** The unit to send: the texts of `read` in the form's languages, and the others `texts` has. */
function unitInput(
  texts: NonNullable<CapacityUnit['capacity_unit_texts']>,
  read: (tag: string, form: 'one' | 'other') => string,
): UnitInput {
  const input: Record<string, string | { one: string; other: string }> = {};
  const add = (tag: string, one: string, other: string) => {
    if (one || other) input[tag] = one ? { one, other } : other;
  };
  for (const tag of UNIT_LANGUAGES) add(tag, read(tag, 'one'), read(tag, 'other'));
  for (const [tag, text] of Object.entries(texts)) {
    if (!UNIT_LANGUAGES.some((own) => own === tag)) add(tag, text.one ?? '', text.other);
  }
  return Object.keys(input).length > 0 ? input : ''; // none at all: refused as a unit without a text
}

/** The unit a form sends, and whether it's another than `unit`, which the form started with. */
function unitOf(data: FormData, unit: CapacityUnit, language: 'en' | 'de'): { input: UnitInput; changed: boolean } {
  const texts = unitTexts(unit, language);
  const input = unitInput(texts, (tag, form) => textOf(data, `capacity_unit.${tag}.${form}`));
  const before = unitInput(texts, (tag, form) => texts[tag]?.[form] ?? '');
  return { input, changed: JSON.stringify(input) !== JSON.stringify(before) };
}

function UnitFields(props: { unit: CapacityUnit }) {
  const { t, language } = useI18n();
  const texts = unitTexts(props.unit, language);
  return (
    <FieldGroup name="capacity_unit" legend={t('app.resourceTypes.unit')} hint={t('app.resourceTypes.unitHint')}>
      {UNIT_LANGUAGES.map((tag) => (
        <Fragment key={tag}>
          <Field
            name={`capacity_unit.${tag}.other`}
            label={t(`app.resourceTypes.unit.${tag}`)}
            autoComplete="off"
            defaultValue={texts[tag]?.other}
          />
          <Field
            name={`capacity_unit.${tag}.one`}
            label={t(`app.resourceTypes.unitOne.${tag}`)}
            autoComplete="off"
            defaultValue={texts[tag]?.one ?? ''}
          />
        </Fragment>
      ))}
    </FieldGroup>
  );
}

interface TypeValues {
  name: string;
  capacity_unit: UnitInput;
  default_capacity: number;
  calendar_id: string | null;
  description: string | null;
  field_defs: FieldDef[];
}

function valuesOf(data: FormData, stored: readonly FieldDef[]): Omit<TypeValues, 'capacity_unit'> {
  return {
    name: textOf(data, 'name'),
    default_capacity: Number(textOf(data, 'default_capacity')),
    calendar_id: textOf(data, 'calendar_id') || null,
    description: textOf(data, 'description') || null,
    field_defs: fieldDefsOf(data, 'field_defs', stored),
  };
}

function TypeFields(props: {
  type: ResourceTypeOut | null;
  calendars: readonly CalendarOut[];
  fieldTypes: readonly FieldTypeOption[];
}) {
  const { t } = useI18n();
  const { type } = props;
  return (
    <FormColumns>
      <FormPart>
        <Field name="name" label={t('app.resourceTypes.name')} required autoComplete="off" defaultValue={type?.name} />
        <UnitFields unit={type ?? NEW_UNIT} />
        <Field
          name="default_capacity"
          label={t('app.resourceTypes.capacity')}
          type="number"
          min="0"
          step="any"
          required
          defaultValue={type?.default_capacity ?? 1}
        />
        <SelectField
          name="calendar_id"
          label={t('app.resourceTypes.calendar')}
          options={calendarOptions(t, props.calendars, type?.calendar_id ?? null)}
          defaultValue={type?.calendar_id ?? ''}
        />
        <TextAreaField
          name="description"
          label={t('app.resourceTypes.description')}
          rows={2}
          defaultValue={type?.description ?? ''}
        />
      </FormPart>
      <FieldDefsEditor
        name="field_defs"
        legend={t('app.resourceTypes.fields')}
        defaultValue={type?.field_defs ?? []}
        types={props.fieldTypes}
      />
    </FormColumns>
  );
}

export function ResourceTypesPage() {
  const { t, translator, tag } = useI18n();
  const { library } = useClients();
  const catalog = useApi((signal) => readCatalog(library, signal, { resourceTypes: true, calendars: true }), [library]);
  useRereadOnForbidden(catalog.problem);
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const [refusal, setRefusal] = useState<{ id: string; problem: Problem } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const listArea = useRef<HTMLDivElement>(null);
  const later = useFocusLater();
  const focusRow = useFocusRow(catalog.data, statusLine);
  const dialog = useRouteDialog('type');
  const calendars = catalog.data?.calendars ?? [];

  const remove = async (type: ResourceTypeOut) => {
    setRefusal(null);
    setNote(null);
    const moveOn = focusAfterRow(rowIn(listArea.current, type.id), statusLine.current);
    try {
      await unwrap(
        library.DELETE('/v1/resource-types/{resource_type_id}', { params: { path: { resource_type_id: type.id } } }),
      );
    } catch (error) {
      const found = problemOf(error);
      if (found.handled) return;
      if (found.problem.status !== 404) {
        setRefusal({ id: type.id, problem: found.problem });
        return;
      }
    }
    setRemoved((before) => new Set([...before, type.id]));
    setNote(t('app.resourceTypes.deleted'));
    later(moveOn);
  };

  const done = (said: string, changed: string | null) => {
    setRefusal(null);
    setNote(said);
    if (changed === null) return;
    catalog.reload();
    focusRow(changed);
  };

  const types = catalog.data?.resourceTypes?.filter((type) => !removed.has(type.id));
  const holds = useHolds(types);
  const start = <AddButton {...dialog.link('new')}>{t('app.resourceTypes.new')}</AddButton>;
  return (
    <Page title={t('app.admin.resourceTypes')} actions={holds && start}>
      <StatusLine ref={statusLine}>{note}</StatusLine>
      <CutNotice cut={catalog.data?.cut} problem={catalog.problem} />
      <Loaded
        loading={catalog.loading}
        problem={catalog.problem}
        reload={catalog.reload}
        kept={catalog.data !== undefined}
      >
        <div ref={listArea}>
          <AdminList<ResourceTypeOut>
            caption={t('app.admin.resourceTypes')}
            empty={t('app.resourceTypes.none')}
            start={start}
            rows={types ?? []}
            rowKey={(type) => type.id}
            columns={[
              {
                key: 'name',
                label: t('app.resourceTypes.name'),
                cell: (type) => <Link {...dialog.link(type.id)}>{type.name}</Link>,
              },
              { key: 'unit', label: t('app.resourceTypes.unit'), cell: (type) => unitLabel(type, tag) },
              {
                key: 'capacity',
                label: t('app.resourceTypes.capacity'),
                cell: (type) => new Intl.NumberFormat(tag).format(type.default_capacity),
              },
              {
                key: 'calendar',
                label: t('app.resourceTypes.calendar'),
                cell: (type) => calendarName(t, calendars, type.calendar_id),
              },
              {
                key: 'fields',
                label: t('app.resourceTypes.fields'),
                cell: (type) => t('app.resourceTypes.fieldCount', { count: type.field_defs.length }),
              },
            ]}
            actions={(type) => (
              <>
                <ConfirmButton
                  label={t('app.delete')}
                  confirm={t('app.resourceTypes.deleteConfirm')}
                  onConfirm={() => void remove(type)}
                />
                {refusal?.id === type.id && <RowRefusal>{translator.formatProblem(refusal.problem)}</RowRefusal>}
              </>
            )}
          />
        </div>
      </Loaded>
      {dialog.value && (
        <ResourceTypeDialog
          key={dialog.value}
          id={dialog.value === 'new' ? null : dialog.value}
          catalog={catalog}
          onDone={done}
          onClose={dialog.close}
        />
      )}
    </Page>
  );
}

/** A type's form; `id`: null for a new one, which a resource's form without any type asks for too. */
export function ResourceTypeDialog(props: {
  id: string | null;
  /** With its calendars and types. */
  catalog: ApiState<Catalog>;
  /** What was done, in words, and the type the list shows another way now, if any. */
  onDone(said: string, changed: string | null): void;
  onClose(): void;
}) {
  const { t, language } = useI18n();
  const { library } = useClients();
  const { id, catalog } = props;
  const read = useApi(
    async (signal) =>
      id === null
        ? null
        : unwrap(
            library.GET('/v1/resource-types/{resource_type_id}', {
              params: { path: { resource_type_id: id } },
              signal,
            }),
          ),
    [library, id],
  );
  useRereadOnForbidden(read.problem);
  const fieldTypes = useFieldTypes({ principalsAllowed: true });
  const type = read.data ?? null;
  const name = type?.name ?? catalog.data?.resourceTypes.find((each) => each.id === id)?.name;

  const save = async (data: FormData) => {
    if (!type) {
      const body: TypeValues = { ...valuesOf(data, []), capacity_unit: unitOf(data, NEW_UNIT, language).input };
      const made = await unwrap(library.POST('/v1/resource-types', { body }));
      props.onDone(t('app.admin.added', { name: made.name }), made.id);
      return;
    }
    const values = valuesOf(data, type.field_defs);
    const changes: Partial<TypeValues> = {};
    if (values.name !== type.name) changes.name = values.name;
    const unit = unitOf(data, type, language);
    if (unit.changed) changes.capacity_unit = unit.input;
    if (values.default_capacity !== type.default_capacity) changes.default_capacity = values.default_capacity;
    if (values.calendar_id !== type.calendar_id) changes.calendar_id = values.calendar_id;
    if (values.description !== type.description) changes.description = values.description;
    if (!sameFieldDefs(values.field_defs, type.field_defs)) changes.field_defs = values.field_defs;
    if (Object.keys(changes).length === 0) return props.onDone(t('app.admin.unchanged'), null);
    try {
      await unwrap(
        library.PATCH('/v1/resource-types/{resource_type_id}', {
          params: { path: { resource_type_id: type.id } },
          body: changes,
        }),
      );
    } catch (error) {
      if (problemOf(error).problem.status !== 404) throw error;
      return props.onDone(t('app.resourceTypes.gone'), type.id);
    }
    props.onDone(t('app.admin.saved'), type.id);
  };

  return (
    <FormDialog
      title={dialogTitle(t, id, name, { new: 'app.resourceTypes.new', list: 'app.admin.resourceTypes' })}
      maxWidth="md"
      submit={t(id === null ? 'app.resourceTypes.create' : 'app.save')}
      reading={together(read, catalog)}
      gone={read.problem?.status === 404 && t('app.resourceTypes.gone')}
      onSubmit={save}
      onClose={props.onClose}
    >
      <TypeFields type={type} calendars={catalog.data?.calendars ?? []} fieldTypes={fieldTypes.types} />
    </FormDialog>
  );
}
