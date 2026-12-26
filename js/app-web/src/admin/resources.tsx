/**
 * The resources (`/o/<id>/admin/advanced/resources`): read a page at a time, searched
 * (`q`) and filtered by type (`resource_type_id`) on the server; each with its type, capacity in the type's unit,
 * calendar and person, deleted from its row (one with bookings is kept, and its row says why). A new one (`…/new`)
 * and one's own page (`…/<id>`) share a form: type (changing it rebuilds the custom fields, keeping the values of the
 * keys both types have), name, capacity (left empty on a new one, the type's default applies; required once set,
 * since the API keeps it), calendar (the type's, or one), the person it is, description, and its custom field values.
 * Saving sends only what changed, `fields` whole when a value changed or the type did.
 */
import Button from '@mui/material/Button';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import type { Problem } from '@open-scheduler/core';
import { unitLabel } from '@open-scheduler/core';
import { useId, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ApiProblem, problemOf, unwrap } from '../api/problems';
import type { CalendarOut, PersonOut, ResourceOut, ResourceTypeOut } from '../api/types';
import { useApi } from '../api/use-api';
import { usePaged } from '../api/use-paged';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { AddButton, useHolds } from '../ui/add-button';
import { BackLink } from '../ui/back-link';
import { ConfirmButton } from '../ui/confirm-button';
import { Empty } from '../ui/empty';
import { Field, FieldGroup, SelectField, TextAreaField } from '../ui/field';
import { Filters } from '../ui/filters';
import { Form } from '../ui/form';
import { Loaded, ShowMore } from '../ui/loaded';
import { Page } from '../ui/page';
import { readCatalog } from './catalog';
import { CustomFields, type CustomFieldsHandle } from './custom-fields';
import { AdminList, CutNotice, focusAfterRow, RowRefusal, rowIn, useFocusLater } from './list';
import { type AdminNames, memberName, readAdminNames } from './names';
import { PersonPicker } from './person-picker';
import { formProblem, useRereadOnForbidden } from './refusal';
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

function ResourceForm(props: {
  resource?: ResourceOut;
  types: readonly ResourceTypeOut[];
  calendars: readonly CalendarOut[];
  names?: AdminNames;
  submit: string;
  onSubmit(values: ResourceValues): Promise<void>;
}) {
  const { t, tag } = useI18n();
  const { resource, types, calendars } = props;
  const [typeId, setTypeId] = useState(resource?.resource_type_id ?? types[0]?.id ?? '');
  const [person, setPerson] = useState<{ id: string; name: string } | null>(
    resource?.user_id ? { id: resource.user_id, name: personName(t, props.names, resource.user_id) } : null,
  );
  const fields = useRef<CustomFieldsHandle>(null);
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

  const submit = async (data: FormData) => {
    const text = (name: string) => String(data.get(name) ?? '').trim();
    await props.onSubmit({
      resource_type_id: typeId,
      name: text('name'),
      capacity: text('capacity'),
      calendar_id: text('calendar_id') || null,
      user_id: person?.id ?? null,
      description: text('description') || null,
      fields: fields.current?.read() ?? {},
      fieldsChanged: fields.current?.changed() ?? false,
    });
  };

  return (
    <Form onSubmit={submit} submit={props.submit} codeFields={RESOURCE_FIELDS}>
      <SelectField
        name="resource_type_id"
        label={t('app.resources.type')}
        options={typeOptions}
        value={typeId}
        onChange={setTypeId}
      />
      <Field name="name" label={t('app.resources.name')} required autoComplete="off" defaultValue={resource?.name} />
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
      <FieldGroup name="user_id" legend={t('app.resources.person')} hint={t('app.resources.personHint')}>
        {person ? (
          <Picked>
            <strong>{person.name}</strong>
            <Button onClick={() => setPerson(null)}>{t('app.resources.removePerson')}</Button>
          </Picked>
        ) : (
          <PersonPicker
            label={t('app.resources.findPerson')}
            onPick={(picked: PersonOut) => setPerson({ id: picked.id, name: picked.display_name })}
          />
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
          <Typography variant="h2" id={fieldsHeading} sx={{ mt: 1, mb: 1.5 }}>
            {t('app.resources.fields')}
          </Typography>
          <CustomFields defs={type.field_defs} values={resource?.fields ?? {}} name="fields" handle={fields} />
        </section>
      )}
    </Form>
  );
}

export function ResourcesPage() {
  const { t, translator, tag } = useI18n();
  const clients = useClients();
  const { library } = clients;
  const { org = '' } = useParams();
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

  const filtered = query !== '' || typeFilter !== '';
  const holds = useHolds(paged.items, filtered);
  const start = <AddButton to={`/o/${org}/admin/advanced/resources/new`}>{t('app.resources.new')}</AddButton>;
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
                cell: (resource) => (
                  <Link to={`/o/${org}/admin/advanced/resources/${resource.id}`}>{resource.name}</Link>
                ),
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
    </Page>
  );
}

export function NewResourcePage() {
  const { t } = useI18n();
  const { library } = useClients();
  const { org = '' } = useParams();
  const navigate = useNavigate();
  const catalog = useApi((signal) => readCatalog(library, signal, { resourceTypes: true, calendars: true }), [library]);
  useRereadOnForbidden(catalog.problem);
  const all = <BackLink to={`/o/${org}/admin/advanced/resources`}>{t('app.resources.all')}</BackLink>;

  const create = async (values: ResourceValues) => {
    const capacity = values.capacity === '' ? undefined : Number(values.capacity);
    try {
      const resource = await unwrap(
        library.POST('/v1/resources', {
          body: {
            resource_type_id: values.resource_type_id,
            name: values.name,
            ...(capacity === undefined ? {} : { capacity }),
            calendar_id: values.calendar_id,
            user_id: values.user_id,
            description: values.description,
            fields: values.fields,
          },
        }),
      );
      navigate(`/o/${org}/admin/advanced/resources/${resource.id}`);
    } catch (error) {
      throw linkRefusal(error, values.user_id !== null);
    }
  };

  return (
    <Page title={t('app.resources.new')}>
      {all}
      <Loaded loading={catalog.loading && !catalog.data} problem={catalog.problem} reload={catalog.reload}>
        {catalog.data &&
          (catalog.data.resourceTypes.length === 0 ? (
            <Empty
              title={t('app.resources.typeFirst')}
              action={
                <Button
                  variant="contained"
                  color="primary"
                  component={Link}
                  to={`/o/${org}/admin/advanced/resource-types/new`}
                >
                  {t('app.resourceTypes.new')}
                </Button>
              }
            />
          ) : (
            <ResourceForm
              types={catalog.data.resourceTypes}
              calendars={catalog.data.calendars}
              submit={t('app.resources.create')}
              onSubmit={create}
            />
          ))}
      </Loaded>
    </Page>
  );
}

export function ResourcePage() {
  const { t } = useI18n();
  const clients = useClients();
  const { library } = clients;
  const { org = '', resource: id = '' } = useParams();
  const read = useApi(
    (signal) => unwrap(library.GET('/v1/resources/{resource_id}', { params: { path: { resource_id: id } }, signal })),
    [library, id],
  );
  const catalog = useApi((signal) => readCatalog(library, signal, { resourceTypes: true, calendars: true }), [library]);
  const names = useApi((signal) => readAdminNames(clients, signal, { members: true }), [clients]);
  useRereadOnForbidden(read.problem ?? catalog.problem);
  const [saved, setSaved] = useState<ResourceOut | null>(null);
  const [gone, setGone] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const statusLine = useRef<HTMLParagraphElement>(null);
  const later = useFocusLater();
  const resource = saved?.id === id ? saved : read.data;
  const all = <BackLink to={`/o/${org}/admin/advanced/resources`}>{t('app.resources.all')}</BackLink>;

  if (gone || read.problem?.status === 404) {
    return (
      <Page title={t('app.admin.resources')}>
        {all}
        <p>{t('app.resources.gone')}</p>
      </Page>
    );
  }

  const save = async (values: ResourceValues) => {
    if (!resource) return;
    setNote(null);
    if (values.capacity === '') {
      throw formProblem([{ path: ['capacity'], code: 'app.resources.capacityRequired' }]);
    }
    const changes: Record<string, unknown> = {};
    const typeChanged = values.resource_type_id !== resource.resource_type_id;
    if (typeChanged) changes.resource_type_id = values.resource_type_id;
    if (values.name !== resource.name) changes.name = values.name;
    if (Number(values.capacity) !== resource.capacity) changes.capacity = Number(values.capacity);
    if (values.calendar_id !== resource.calendar_id) changes.calendar_id = values.calendar_id;
    if (values.user_id !== resource.user_id) changes.user_id = values.user_id;
    if (values.description !== resource.description) changes.description = values.description;
    if (typeChanged || values.fieldsChanged) changes.fields = values.fields;
    if (Object.keys(changes).length === 0) {
      setNote(t('app.admin.unchanged'));
      return;
    }
    try {
      setSaved(
        await unwrap(
          library.PATCH('/v1/resources/{resource_id}', {
            params: { path: { resource_id: resource.id } },
            body: changes,
          }),
        ),
      );
    } catch (error) {
      if (problemOf(error).problem.status === 404) {
        setGone(true);
        return;
      }
      throw linkRefusal(error, typeof changes.user_id === 'string');
    }
    setNote(t('app.admin.saved'));
    later(() => statusLine.current?.focus());
  };

  return (
    <Page title={resource?.name ?? t('app.admin.resources')}>
      {all}
      <StatusLine ref={statusLine}>{note}</StatusLine>
      <Loaded
        loading={(read.loading && !resource) || (catalog.loading && !catalog.data) || (names.loading && !names.data)}
        problem={read.problem ?? catalog.problem}
        reload={() => {
          read.reload();
          catalog.reload();
        }}
      >
        {resource && catalog.data && (
          <ResourceForm
            key={JSON.stringify(resource)}
            resource={resource}
            types={catalog.data.resourceTypes}
            calendars={catalog.data.calendars}
            names={names.data}
            submit={t('app.save')}
            onSubmit={save}
          />
        )}
      </Loaded>
    </Page>
  );
}
