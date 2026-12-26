/**
 * A person's details (M10 spec §4.1): Name, Email, Team, Job role, Skills, Manager, Location, Joined, Left, then the
 * fields the organization added. A people manager changes them all; a planner only Team, Job role and Skills, the rest
 * read-only. Only what changed is sent; a value emptied is sent as none. Controls are named by the body's paths
 * (`name`, `fields.email`), so the server's errors land at them.
 */
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { useMemo, useRef, useState } from 'react';
import { Checkboxes } from '../admin/checkboxes';
import { CustomFields, type CustomFieldsHandle } from '../admin/custom-fields';
import { PersonPicker } from '../admin/person-picker';
import { unwrap } from '../api/problems';
import type { LocationOut, Person, ResourceTypeOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { DayField } from '../ui/day-field';
import { Field, FieldGroup, SelectField } from '../ui/field';
import { Form } from '../ui/form';
import { Pair } from '../ui/pair';
import { PersonAvatar } from '../ui/person-avatar';
import { BUILT_IN, fieldLabel, optionsOf } from './person-type';

export interface PersonBody {
  name?: string;
  fields: Record<string, unknown>;
}

/** A value as the form compares it: an empty one is none, several values in order. */
function plain(value: unknown): string {
  if (value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0)) {
    return 'null';
  }
  if (Array.isArray(value)) return JSON.stringify([...value].map(String).sort());
  return JSON.stringify(value);
}

export function PersonForm(props: {
  type: ResourceTypeOut;
  person?: Person;
  /** What a new person's form begins with. */
  start?: { name: string; email: string };
  locations: readonly LocationOut[];
  can: { all: boolean; planning: boolean };
  submit: string;
  onSubmit(body: PersonBody): Promise<void>;
}) {
  const { t } = useI18n();
  const { person, type } = props;
  const all = props.can.all;
  const custom = useMemo(
    () => type.field_defs.filter((def) => !(BUILT_IN as readonly string[]).includes(def.key)),
    [type.field_defs],
  );
  const handle = useRef<CustomFieldsHandle>(null);
  const before = person?.fields ?? {};
  const label = (key: string) => fieldLabel(type, key, t);
  const value = (key: string) => {
    const found = before[key];
    return typeof found === 'string' ? found : '';
  };
  const [manager, setManager] = useState<string | null>(typeof before.manager === 'string' ? before.manager : null);

  const send = async (data: FormData) => {
    const read = (key: string): unknown => {
      if (key === 'skills') return data.getAll('fields.skills').map(String);
      if (key === 'manager') return manager;
      const got = data.get(`fields.${key}`);
      return typeof got === 'string' ? got.trim() || null : null;
    };
    const editable = all ? BUILT_IN : (['team', 'job_role', 'skills'] as const);
    const fields: Record<string, unknown> = {};
    for (const key of editable) {
      const now = read(key);
      if (person ? plain(now) !== plain(before[key]) : plain(now) !== 'null') fields[key] = now;
    }
    if (all && custom.length > 0 && handle.current) {
      const values = handle.current.read();
      for (const def of custom) {
        const now = values[def.key] ?? null;
        if (person ? plain(now) !== plain(before[def.key]) : now !== null) fields[def.key] = now;
      }
    }
    const body: PersonBody = { fields };
    const name = String(data.get('name') ?? '').trim();
    if (all && (!person || name !== person.name)) body.name = name;
    await props.onSubmit(body);
  };

  const selectOf = (key: string) => (
    <SelectField
      name={`fields.${key}`}
      label={label(key)}
      defaultValue={value(key)}
      options={[{ value: '', label: t('app.people.none') }, ...optionsOf(type, key)]}
    />
  );
  const skills = Array.isArray(before.skills) ? before.skills.map(String) : [];
  const firstLocation = props.locations[0]?.id ?? '';
  return (
    <Form submit={props.submit} onSubmit={send}>
      <Field
        name="name"
        label={t('app.people.name')}
        defaultValue={person?.name ?? props.start?.name ?? ''}
        disabled={!all}
        required
      />
      <Field
        name="fields.email"
        type="email"
        label={label('email')}
        defaultValue={value('email') || (person ? '' : (props.start?.email ?? ''))}
        disabled={!all}
        autoComplete="off"
      />
      <Pair>
        {selectOf('team')}
        {selectOf('job_role')}
      </Pair>
      <Checkboxes
        name="fields.skills"
        legend={label('skills')}
        options={optionsOf(type, 'skills')}
        defaultValues={skills}
        empty={t('app.people.noSkills')}
      />
      <ManagerField
        label={label('manager')}
        value={manager}
        self={person?.id ?? null}
        disabled={!all}
        onChange={setManager}
      />
      <SelectField
        name="fields.location"
        label={label('location')}
        defaultValue={value('location') || firstLocation}
        disabled={!all}
        options={props.locations.map((item) => ({ value: item.id, label: item.name }))}
      />
      <Pair>
        <DayField name="fields.joined" label={label('joined')} defaultValue={value('joined')} disabled={!all} />
        <DayField name="fields.left" label={label('left')} defaultValue={value('left')} disabled={!all} />
      </Pair>
      {custom.length > 0 && (
        <CustomFields defs={custom} values={before} name="fields" handle={handle} readOnly={!all} />
      )}
    </Form>
  );
}

/** Still read out, not seen. */
const UNSEEN = {
  position: 'absolute',
  width: '1px',
  height: '1px',
  m: 0,
  p: 0,
  overflow: 'hidden',
  clipPath: 'inset(50%)',
  whiteSpace: 'nowrap',
} as const;

/**
 * The Manager: another person, picked by searching People; its name read when it's set. The group and the search in it
 * are both named "Manager" while there is none: seen once, over the search.
 */
function ManagerField(props: {
  label: string;
  value: string | null;
  self: string | null;
  disabled: boolean;
  onChange(value: string | null): void;
}) {
  const { t } = useI18n();
  const { products } = useClients();
  const named = useApi(
    async (signal) => {
      if (!props.value) return null;
      const { data } = await products.GET('/v1/plugins/products/people/{person_id}', {
        params: { path: { person_id: props.value } },
        signal,
      });
      return data?.name ?? null;
    },
    [products, props.value],
  );
  const exclude = useMemo(() => new Set(props.self ? [props.self] : []), [props.self]);
  const name = named.data ?? t('app.people.someone');
  const twice = !props.value && !props.disabled;
  return (
    <FieldGroup name="fields.manager" legend={props.label} sx={twice ? { '& > legend': UNSEEN } : {}}>
      {props.value && (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, mb: props.disabled ? 0 : 1.75 }}>
          <PersonAvatar name={name} size={28} />
          <Box component="span" sx={{ flex: '1 1 8rem', minWidth: 0, overflowWrap: 'anywhere' }}>
            {name}
          </Box>
          {!props.disabled && <Button onClick={() => props.onChange(null)}>{t('app.people.clearManager')}</Button>}
        </Box>
      )}
      {!props.value && props.disabled && (
        <Typography sx={{ color: 'text.secondary' }}>{t('app.people.none')}</Typography>
      )}
      {!props.disabled && (
        <PersonPicker
          label={props.value ? t('app.people.otherManager') : props.label}
          exclude={exclude}
          onPick={(picked) => props.onChange(picked.id)}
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
      )}
    </FieldGroup>
  );
}
