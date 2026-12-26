/**
 * The resources (`/o/<id>/admin/advanced/resources`): read a page at a time, searched (`q`) and filtered by type
 * (`resource_type_id`) on the server; each with its type, capacity in the type's unit, calendar and person, deleted from
 * its row (one with bookings is kept, and its row says why). A new one (`…/new`) and one's own fields (`…/<id>`) open
 * over the list: type (changing it rebuilds the custom fields, keeping the values of the keys both types have), name,
 * capacity (left empty on a new one, the type's default applies; required once set, since the API keeps it), calendar
 * (the type's, or one), the person it is, description, and its custom field values. Saving sends only what changed,
 * `fields` whole when a value changed or the type did. While there is no type, the first one can be made from here.
 */
import Button from '@mui/material/Button';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import type { Problem } from '@open-scheduler/core';
import { unitLabel } from '@open-scheduler/core';
import { type RefObject, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { ApiProblem, problemOf, unwrap } from '../api/problems';
import type { CalendarOut, PersonOut, ResourceOut, ResourceTypeOut } from '../api/types';
import { type ApiState, useApi } from '../api/use-api';
import { usePaged } from '../api/use-paged';
import { useI18n } from '../i18n/provider';
import { useRouteDialog } from '../routing/dialog-address';
import { useClients } from '../session/session';
import { AddButton, useHolds } from '../ui/add-button';
import { ConfirmButton } from '../ui/confirm-button';
import { Empty } from '../ui/empty';
import { Field, FieldGroup, SelectField, TextAreaField } from '../ui/field';
import { Filters } from '../ui/filters';
import { useFocusRow } from '../ui/focus-row';
import { useFormState } from '../ui/form';
import { FormDialog } from '../ui/form-dialog';
import { Loaded, ShowMore } from '../ui/loaded';
import { Page } from '../ui/page';
import { type Catalog, readCatalog } from './catalog';
import { CustomFields, type CustomFieldsHandle } from './custom-fields';
import { AdminList, CutNotice, focusAfterRow, RowRefusal, rowIn, useFocusLater } from './list';
import { type AdminNames, memberName, readAdminNames } from './names';
import { dialogTitle, together } from './over-list';
import { PersonPicker } from './person-picker';
import { formProblem, useRereadOnForbidden } from './refusal';
import { ResourceTypeDialog } from './resource-types';
import { SearchBox } from './search';
import { StatusLine } from './status-line';

export const RESOURCES_PAGE = 50;

const RESOURCE_FIELDS = { 'resource.user_id_taken': 'user_id' } as const;

type Translate = (key: string, values?: Record<string, unknown>) => string;

function personName(t: Translate, names: AdminNames | undefined, id: string): string {
  const member = names?.member(id);
  return member ? memberName(member) : t('app.names.formerMember');
}

/** What the form holds, as the body names it; `capacity` as typed, `fieldsChanged` from `CustomFields`. */
interface ResourceValues {
  resource_type_id: string;
  name: string;
  capacity: string;
  calendar_id: string | null;
  user_id: string | null;
  description: string | null;
  fields: Record<string, unknown>;
  fieldsChanged: boolean;
}

/** A refusal of a body that links a person: `forbidden` then has a known cause (decision 7). */
function linkRefusal(error: unknown, linked: boolean): unknown {
  if (linked && error instanceof ApiProblem && error.problem.code === 'forbidden') {
    return formProblem([{ path: ['user_id'], code: 'app.resources.linkForbidden' }]);
  }
  return error;
}

/** Whom the resource is, and the button that takes them away: under the name where it's long. */
const Picked = styled('div')({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '6px 12px',
  overflowWrap: 'anywhere',
});

function ResourceFields(props: {
  resource: ResourceOut | null;
  types: readonly ResourceTypeOut[];
  /** The type just made for a new resource: it was asked for, so the reader goes on at its name. */
  madeType: string | null;
  calendars: readonly CalendarOut[];
  names: AdminNames | undefined;
  customFields: RefObject<CustomFieldsHandle | null>;
}) {
  const { t, tag } = useI18n();
  const { edited } = useFormState();
  const { resource, types, calendars, madeType } = props;
  const [typeId, setTypeId] = useState(resource?.resource_type_id ?? madeType ?? types[0]?.id ?? '');
  const [person, setPerson] = useState<{ id: string; name: string } | null>(
    resource?.user_id ? { id: resource.user_id, name: personName(t, props.names, resource.user_id) } : null,
  );
  const fieldsHeading = useId();
  const type = types.find((item) => item.id === typeId);

  const typeOptions = [
    ...types.map((item) => ({ value: item.id, label: item.name })),
    ...(resource && !types.some((item) => item.id === resource.resource_type_id)
      ? [{ value: resource.resource_type_id, label: t('app.resources.typeGone') }]
      : []),
  ];
  const calendarOptions = [
    { value: '', label: t('app.resources.typeCalendar') },
    ...calendars.map((calendar) => ({ value: calendar.id, label: calendar.name })),
    ...(resource?.calendar_id && !calendars.some((calendar) => calendar.id === resource.calendar_id)
      ? [{ value: resource.calendar_id, label: t('app.calendars.gone') }]
      : []),
  ];

  const pick = (picked: PersonOut | null) => {
    setPerson(picked && { id: picked.id, name: picked.display_name });
    edited();
  };

  return (
    <>
      <SelectField
        name="resource_type_id"
        label={t('app.resources.type')}
        options={typeOptions}
        value={typeId}
        onChange={setTypeId}
      />
      <Field
        name="name"
        label={t('app.resources.name')}
        required
        autoFocus={madeType !== null}
        autoComplete="off"
        defaultValue={resource?.name}
      />
      <Field
        name="capacity"
        label={t('app.resources.capacity')}
        hint={
          type
            ? t(resource ? 'app.resources.capacityUnit' : 'app.resources.capacityHint', { unit: unitLabel(type, tag) })
            : undefined
        }
        type="number"
        step="any"
        required={resource !== undefined}
        placeholder={resource ? undefined : type ? String(type.default_capacity) : undefined}
        defaultValue={resource?.capacity}
      />
      <SelectField
        name="calendar_id"
        label={t('app.resources.calendar')}
        options={calendarOptions}
        defaultValue={resource?.calendar_id ?? ''}
      />
      <input type="hidden" name="user_id" value={person?.id ?? ''} />
      <FieldGroup name="user_id" legend={t('app.resources.person')} hint={t('app.resources.personHint')}>
        {person ? (
          <Picked>
            <strong>{person.name}</strong>
            <Button onClick={() => pick(null)}>{t('app.resources.removePerson')}</Button>
          </Picked>
        ) : (
          <PersonPicker label={t('app.resources.findPerson')} onPick={pick} />
        )}
      </FieldGroup>
      <TextAreaField
        name="description"
        label={t('app.resources.description')}
        rows={2}
        defaultValue={resource?.description ?? ''}
      />
      {type && type.field_defs.length > 0 && (
        <section aria-labelledby={fieldsHeading}>
          <Typography variant="h3" id={fieldsHeading} sx={{ mt: 1, mb: 1.5 }}>
            {t('app.resources.fields')}
          </Typography>
          <CustomFields
            defs={type.field_defs}
            values={resource?.fields ?? {}}
            name="fields"
            handle={props.customFields}
          />
        </section>
      )}
    </>
  );
}

/** What the form holds; `fields`: its custom fields. */
function valuesOf(data: FormData, fields: CustomFieldsHandle | null): ResourceValues {
  const text = (name: string) => String(data.get(name) ?? '').trim();
  return {
    resource_type_id: text('resource_type_id'),
    name: text('name'),
    capacity: text('capacity'),
    calendar_id: text('calendar_id') || null,
    user_id: text('user_id') || null,
    description: text('description') || null,
    fields: fields?.read() ?? {},
    fieldsChanged: fields?.changed() ?? false,
  };
}

export function ResourcesPage() {
  const { t, translator, tag } = useI18n();
  const clients = useClients();
  const { library } = clients;
  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const catalog = useApi((signal) => readCatalog(library, signal, { resourceTypes: true, calendars: true }), [library]);
  const names = useApi((signal) => readAdminNames(clients, signal, { members: true }), [clients]);
  const paged = usePaged<ResourceOut>(
    (cursor, signal) =>
      unwrap(
        library.GET('/v1/resources', {
          params: {
            query: {
              limit: RESOURCES_PAGE,
              ...(query ? { q: query } : {}),
              ...(typeFilter ? { resource_type_id: typeFilter } : {}),
              ...(cursor ? { cursor } : {}),
            },
          },
          signal,
        }),
      ),
    [library, query, typeFilter],
    (resource) => resource.id,
  );
  useRereadOnForbidden(paged.problem ?? catalog.problem);
  const [refusal, setRefusal] = useState<{ id: string; problem: Problem } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const listArea = useRef<HTMLDivElement>(null);
  const later = useFocusLater();
  const focusRow = useFocusRow(paged.items, statusLine);
  const dialog = useRouteDialog('resource');
  const types = catalog.data?.resourceTypes ?? [];
  const calendars = catalog.data?.calendars ?? [];
  const number = new Intl.NumberFormat(tag);

  const remove = async (resource: ResourceOut) => {
    setRefusal(null);
    setNote(null);
    const moveOn = focusAfterRow(rowIn(listArea.current, resource.id), statusLine.current);
    try {
      await unwrap(library.DELETE('/v1/resources/{resource_id}', { params: { path: { resource_id: resource.id } } }));
    } catch (error) {
      const found = problemOf(error);
      if (found.handled) return;
      if (found.problem.status !== 404) {
        setRefusal({ id: resource.id, problem: found.problem });
        return;
      }
    }
    paged.remove(resource.id);
    setNote(t('app.resources.deleted'));
    later(moveOn);
  };

  const done = (said: string, change: ResourceChange | null) => {
    setRefusal(null);
    setNote(said);
    if (change === null) return;
    if (change.made) paged.add(change.made);
    else if (change.saved) paged.replace(change.saved);
    else paged.remove(change.id);
    focusRow(change.id);
  };

  const filtered = query !== '' || typeFilter !== '';
  const holds = useHolds(paged.items, filtered);
  const start = <AddButton {...dialog.link('new')}>{t('app.resources.new')}</AddButton>;
  return (
    <Page title={t('app.admin.resources')} actions={holds && start}>
      <StatusLine ref={statusLine}>{note}</StatusLine>
      <CutNotice cut={catalog.data?.cut} problem={paged.problem ?? catalog.problem} />
      <Filters>
        <SearchBox label={t('app.resources.search')} onSearch={setQuery} />
        <SelectField
          name="resource_type_filter"
          label={t('app.resources.type')}
          value={typeFilter}
          onChange={setTypeFilter}
          options={[
            { value: '', label: t('app.resources.everyType') },
            ...types.map((type) => ({ value: type.id, label: type.name })),
          ]}
        />
      </Filters>
      <Loaded loading={paged.loading && !paged.items} problem={paged.problem} reload={paged.reload}>
        <div ref={listArea}>
          <AdminList<ResourceOut>
            caption={t('app.admin.resources')}
            empty={filtered ? t('app.resources.noneFound') : t('app.resources.none')}
            start={filtered ? undefined : start}
            rows={paged.items ?? []}
            rowKey={(resource) => resource.id}
            columns={[
              {
                key: 'name',
                label: t('app.resources.name'),
                cell: (resource) => <Link {...dialog.link(resource.id)}>{resource.name}</Link>,
              },
              {
                key: 'type',
                label: t('app.resources.type'),
                room: '6.5rem',
                cell: (resource) =>
                  types.find((type) => type.id === resource.resource_type_id)?.name ??
                  (catalog.data ? t('app.resources.typeGone') : ''),
              },
              {
                key: 'capacity',
                label: t('app.resources.capacity'),
                cell: (resource) => {
                  const type = types.find((known) => known.id === resource.resource_type_id);
                  const amount = number.format(resource.capacity);
                  return type ? `${amount} ${unitLabel(type, tag, resource.capacity)}` : amount;
                },
              },
              {
                key: 'calendar',
                label: t('app.resources.calendar'),
                cell: (resource) =>
                  resource.calendar_id
                    ? (calendars.find((calendar) => calendar.id === resource.calendar_id)?.name ??
                      (catalog.data ? t('app.calendars.gone') : ''))
                    : t('app.resources.typesCalendar'),
              },
              {
                key: 'person',
                label: t('app.resources.personColumn'),
                room: '6.5rem',
                cell: (resource) => (resource.user_id && names.data ? personName(t, names.data, resource.user_id) : ''),
              },
            ]}
            actions={(resource) => (
              <>
                <ConfirmButton
                  label={t('app.delete')}
                  confirm={t('app.resources.deleteConfirm')}
                  onConfirm={() => void remove(resource)}
                />
                {refusal?.id === resource.id && <RowRefusal>{translator.formatProblem(refusal.problem)}</RowRefusal>}
              </>
            )}
          />
        </div>
        <ShowMore more={paged.more} loading={paged.loading} onMore={paged.showMore} />
      </Loaded>
      {dialog.value && (
        <ResourceDialog
          key={dialog.value}
          id={dialog.value === 'new' ? null : dialog.value}
          catalog={catalog}
          names={names}
          onDone={done}
          onClose={dialog.close}
        />
      )}
    </Page>
  );
}

/** What the list shows another way now: a new one, a saved one, or, with neither, one that's gone. */
interface ResourceChange {
  id: string;
  made?: ResourceOut;
  saved?: ResourceOut;
}

/** A resource's form; `id`: null for a new one. */
function ResourceDialog(props: {
  id: string | null;
  catalog: ApiState<Catalog>;
  names: ApiState<AdminNames>;
  onDone(said: string, change: ResourceChange | null): void;
  onClose(): void;
}) {
  const { t } = useI18n();
  const { library } = useClients();
  const { id, catalog, names } = props;
  const customFields = useRef<CustomFieldsHandle>(null);
  const [makesType, setMakesType] = useState(false);
  const [madeType, setMadeType] = useState<string | null>(null);
  const read = useApi(
    async (signal) =>
      id === null
        ? null
        : unwrap(library.GET('/v1/resources/{resource_id}', { params: { path: { resource_id: id } }, signal })),
    [library, id],
  );
  useRereadOnForbidden(read.problem);
  const resource = read.data ?? null;
  const types = catalog.data?.resourceTypes ?? [];
  const typeFirst = id === null && catalog.data !== undefined && types.length === 0;

  const create = async (values: ResourceValues) => {
    try {
      const made = await unwrap(
        library.POST('/v1/resources', {
          body: {
            resource_type_id: values.resource_type_id,
            name: values.name,
            ...(values.capacity === '' ? {} : { capacity: Number(values.capacity) }),
            calendar_id: values.calendar_id,
            user_id: values.user_id,
            description: values.description,
            fields: values.fields,
          },
        }),
      );
      props.onDone(t('app.admin.added', { name: made.name }), { id: made.id, made });
    } catch (error) {
      throw linkRefusal(error, values.user_id !== null);
    }
  };

  const save = async (stored: ResourceOut, values: ResourceValues) => {
    if (values.capacity === '') {
      throw formProblem([{ path: ['capacity'], code: 'app.resources.capacityRequired' }]);
    }
    const changes: Record<string, unknown> = {};
    const typeChanged = values.resource_type_id !== stored.resource_type_id;
    if (typeChanged) changes.resource_type_id = values.resource_type_id;
    if (values.name !== stored.name) changes.name = values.name;
    if (Number(values.capacity) !== stored.capacity) changes.capacity = Number(values.capacity);
    if (values.calendar_id !== stored.calendar_id) changes.calendar_id = values.calendar_id;
    if (values.user_id !== stored.user_id) changes.user_id = values.user_id;
    if (values.description !== stored.description) changes.description = values.description;
    if (typeChanged || values.fieldsChanged) changes.fields = values.fields;
    if (Object.keys(changes).length === 0) return props.onDone(t('app.admin.unchanged'), null);
    try {
      const saved = await unwrap(
        library.PATCH('/v1/resources/{resource_id}', { params: { path: { resource_id: stored.id } }, body: changes }),
      );
      props.onDone(t('app.admin.saved'), { id: saved.id, saved });
    } catch (error) {
      if (problemOf(error).problem.status !== 404) throw linkRefusal(error, typeof changes.user_id === 'string');
      props.onDone(t('app.resources.gone'), { id: stored.id });
    }
  };

  // A person's name comes with the members'; without them the rest can still be edited.
  const needed = id === null || names.problem ? [read, catalog] : [read, catalog, names];
  return (
    <>
      <FormDialog
        title={dialogTitle(t, id, resource?.name, { new: 'app.resources.new', list: 'app.admin.resources' })}
        submit={t(id === null ? 'app.resources.create' : 'app.save')}
        disabled={typeFirst}
        codeFields={RESOURCE_FIELDS}
        reading={together(...needed)}
        gone={read.problem?.status === 404 && t('app.resources.gone')}
        onSubmit={(data) => {
          const values = valuesOf(data, customFields.current);
          return resource ? save(resource, values) : create(values);
        }}
        onClose={props.onClose}
      >
        {typeFirst ? (
          <Empty
            title={t('app.resources.typeFirst')}
            action={<AddButton onClick={() => setMakesType(true)}>{t('app.resourceTypes.new')}</AddButton>}
          />
        ) : (
          <ResourceFields
            resource={resource}
            types={types}
            madeType={madeType}
            calendars={catalog.data?.calendars ?? []}
            names={names.data}
            customFields={customFields}
          />
        )}
      </FormDialog>
      {makesType && (
        <ResourceTypeDialog
          id={null}
          catalog={catalog}
          onDone={(_, made) => {
            setMadeType(made);
            catalog.reload();
          }}
          onClose={() => setMakesType(false)}
        />
      )}
    </>
  );
}
