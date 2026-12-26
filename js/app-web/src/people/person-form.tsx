/**
 * A person's details in a dialog (M10 spec §4.1): Name, Email, Team, Job role, Skills, Manager, Location, Joined, Left,
 * then the fields the organization added. A people manager gets them all; a planner only Team, Job role and Skills. Only
 * what changed is sent; a value emptied is sent as none. Controls are named by the body's paths (`name`,
 * `fields.email`), so the server's errors land at them.
 */
import { type ComponentProps, type ReactNode, type Ref, useMemo, useRef } from 'react';
import { Checkboxes } from '../admin/checkboxes';
import { CustomFields, type CustomFieldsHandle } from '../admin/custom-fields';
import { PickedPerson } from '../admin/picked-person';
import { unwrap } from '../api/problems';
import type { LocationOut, Person, ResourceTypeOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { DayField } from '../ui/day-field';
import { Field, SelectField } from '../ui/field';
import { FormColumns, FormPart } from '../ui/form-columns';
import { FormDialog } from '../ui/form-dialog';
import { Pair } from '../ui/pair';
import { BUILT_IN, fieldLabel, optionsOf } from './person-type';

export interface PersonBody {
  name?: string;
  fields: Record<string, unknown>;
}

/** The built-in fields a planner changes. */
const PLANNED = ['team', 'job_role', 'skills'] as const;

/** A value as the form compares it: an empty one is none, several values in order. */
function plain(value: unknown): string {
  if (value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0)) {
    return 'null';
  }
  if (Array.isArray(value)) return JSON.stringify([...value].map(String).sort());
  return JSON.stringify(value);
}

/** The fields the organization added. */
const customOf = (type: ResourceTypeOut) =>
  type.field_defs.filter((def) => !(BUILT_IN as readonly string[]).includes(def.key));

export function PersonDialog(
  props: {
    /** The person that is changed; none for a new one. */
    person?: Person;
    /** What a new person's form begins with. */
    start?: { name: string; email: string } | undefined;
    /** Undefined while they are read (`reading`). */
    type: ResourceTypeOut | null | undefined;
    locations: readonly LocationOut[] | undefined;
    /** Every field, or only what a planner changes. */
    all: boolean;
    /** Said over the fields. */
    intro?: ReactNode;
    onSubmit(body: PersonBody): Promise<unknown>;
  } & Pick<ComponentProps<typeof FormDialog>, 'title' | 'submit' | 'reading' | 'gone' | 'onClose'>,
) {
  const { person, start, type, locations, all, intro, onSubmit, ...dialog } = props;
  const custom = useRef<CustomFieldsHandle>(null);

  const send = (data: FormData) => {
    const before = person?.fields ?? {};
    const fields: Record<string, unknown> = {};
    for (const key of all ? BUILT_IN : PLANNED) {
      const got = data.get(`fields.${key}`);
      const now =
        key === 'skills' ? data.getAll('fields.skills').map(String) : (typeof got === 'string' && got.trim()) || null;
      if (person ? plain(now) !== plain(before[key]) : plain(now) !== 'null') fields[key] = now;
    }
    if (all && type && custom.current) {
      const values = custom.current.read();
      for (const def of customOf(type)) {
        const now = values[def.key] ?? null;
        if (person ? plain(now) !== plain(before[def.key]) : now !== null) fields[def.key] = now;
      }
    }
    const body: PersonBody = { fields };
    const name = String(data.get('name') ?? '').trim();
    if (all && (!person || name !== person.name)) body.name = name;
    return onSubmit(body);
  };

  return (
    <FormDialog {...dialog} maxWidth={all ? 'md' : 'sm'} onSubmit={send}>
      {intro}
      {type && locations && (
        <PersonFields type={type} person={person} start={start} locations={locations} all={all} custom={custom} />
      )}
    </FormDialog>
  );
}

function PersonFields(props: {
  type: ResourceTypeOut;
  person: Person | undefined;
  start: { name: string; email: string } | undefined;
  locations: readonly LocationOut[];
  all: boolean;
  custom: Ref<CustomFieldsHandle>;
}) {
  const { t } = useI18n();
  const { person, start, type } = props;
  const custom = useMemo(() => customOf(type), [type]);
  const before = person?.fields ?? {};
  const label = (key: string) => fieldLabel(type, key, t);
  const value = (key: string) => {
    const found = before[key];
    return typeof found === 'string' ? found : '';
  };
  const selectOf = (key: string) => (
    <SelectField
      name={`fields.${key}`}
      label={label(key)}
      defaultValue={value(key)}
      options={[{ value: '', label: t('app.people.none') }, ...optionsOf(type, key)]}
    />
  );
  const planned = (
    <>
      <Pair>
        {selectOf('team')}
        {selectOf('job_role')}
      </Pair>
      <Checkboxes
        name="fields.skills"
        legend={label('skills')}
        options={optionsOf(type, 'skills')}
        defaultValues={Array.isArray(before.skills) ? before.skills.map(String) : []}
        empty={t('app.people.noSkills')}
      />
    </>
  );
  if (!props.all) return planned;
  return (
    <FormColumns>
      <FormPart>
        <Field name="name" label={t('app.people.name')} defaultValue={person?.name ?? start?.name ?? ''} required />
        <Field
          name="fields.email"
          type="email"
          label={label('email')}
          defaultValue={value('email') || (start?.email ?? '')}
          autoComplete="off"
        />
        {planned}
      </FormPart>
      <FormPart>
        <SelectField
          name="fields.location"
          label={label('location')}
          defaultValue={value('location') || (props.locations[0]?.id ?? '')}
          options={props.locations.map((item) => ({ value: item.id, label: item.name }))}
        />
        <ManagerField label={label('manager')} first={value('manager') || null} self={person?.id ?? null} />
        <Pair>
          <DayField name="fields.joined" label={label('joined')} defaultValue={value('joined')} />
          <DayField name="fields.left" label={label('left')} defaultValue={value('left')} />
        </Pair>
        {custom.length > 0 && <CustomFields defs={custom} values={before} name="fields" handle={props.custom} />}
      </FormPart>
    </FormColumns>
  );
}

/** The name of the person `id`; null while it is read, and for one that can't be. */
export function usePersonName(id: string | null): string | null {
  const { products } = useClients();
  const named = useApi(
    async (signal) => {
      if (!id) return null;
      const { data } = await products.GET('/v1/plugins/products/people/{person_id}', {
        params: { path: { person_id: id } },
        signal,
      });
      return data?.name ?? null;
    },
    [products, id],
  );
  return named.data ?? null;
}

/** The Manager: another person, picked by searching People; its name is read when it's set. */
function ManagerField(props: { label: string; first: string | null; self: string | null }) {
  const { t } = useI18n();
  const { products } = useClients();
  return (
    <PickedPerson
      name="fields.manager"
      label={props.label}
      other={t('app.people.otherManager')}
      first={props.first}
      firstName={usePersonName(props.first) ?? t('app.people.someone')}
      optional
      except={props.self}
      search={async (q, signal) => {
        const page = await unwrap(
          products.GET('/v1/plugins/products/people', { params: { query: { q, limit: 20 } }, signal }),
        );
        return {
          people: page.items.map((item) => ({ id: item.id, display_name: item.name })),
          more: page.next_cursor !== null,
        };
      }}
    />
  );
}
