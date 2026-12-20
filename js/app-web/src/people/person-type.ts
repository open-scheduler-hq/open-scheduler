/**
 * People's Person type (M10 spec §4.1), read once per page: its fields' labels and options. The built-in fields are
 * named in the UI's language; fields an organization added keep their own label.
 */
import { unwrap } from '../api/problems';
import type { ResourceTypeOut } from '../api/types';
import { type ApiState, useApi } from '../api/use-api';
import { useClients } from '../session/session';

export const PERSON_TYPE = 'products.person';
export const BUILT_IN = ['email', 'team', 'job_role', 'skills', 'manager', 'location', 'joined', 'left'] as const;
/** The fields a planner changes (`products.people_manage_planning`). */
export const PLANNING = new Set(['team', 'job_role', 'skills']);

export type FieldDef = ResourceTypeOut['field_defs'][number];

export function usePersonType(): ApiState<ResourceTypeOut | null> {
  const { library } = useClients();
  return useApi(
    async (signal) =>
      (
        await unwrap(
          library.GET('/v1/resource-types', { params: { query: { external_id: PERSON_TYPE, limit: 1 } }, signal }),
        )
      ).items[0] ?? null,
    [library],
  );
}

export function fieldDef(type: ResourceTypeOut | null | undefined, key: string): FieldDef | undefined {
  return type?.field_defs.find((def) => def.key === key);
}

/** A field's label: a built-in one's in the UI's language, any other's its own. */
export function fieldLabel(type: ResourceTypeOut | null | undefined, key: string, t: (key: string) => string): string {
  if ((BUILT_IN as readonly string[]).includes(key)) return t(`app.people.field.${key}`);
  return fieldDef(type, key)?.label ?? key;
}

/** The options of a select field, as `{value, label}`. */
export function optionsOf(type: ResourceTypeOut | null | undefined, key: string): { value: string; label: string }[] {
  return (fieldDef(type, key)?.options ?? []).map((option) => ({ value: option.value, label: option.label }));
}

/** A select field's value (or values) by its options' labels; an unknown value as it is. */
export function optionText(type: ResourceTypeOut | null | undefined, key: string, value: unknown): string {
  const options = optionsOf(type, key);
  const one = (item: unknown) => {
    const text = String(item);
    return options.find((option) => option.value === text)?.label ?? text;
  };
  if (value === null || value === undefined || value === '') return '';
  return Array.isArray(value) ? value.map(one).join(', ') : one(value);
}
