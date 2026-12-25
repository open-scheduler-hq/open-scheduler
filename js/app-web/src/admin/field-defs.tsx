/**
 * Custom field definitions, for resource types here and booking types in part H2:
 * rows of label, key, type, required, private and description, a choice list's options as lines and a plugin type's
 * settings as JSON. A new row's key is made from its label until the key is edited; a saved row keeps its key, with a
 * hint about the values saved under it. Rows move up and down and are removed with buttons; their controls are named
 * by the body's paths (`field_defs.2.options`), so the server's errors land at them. A row nobody touched is sent as
 * the object that was read (the library takes a definition of a plugin that's off only when it equals the stored one).
 * A choice list may hold "Several values" (`multiple`); "People and groups" (`principals`) is offered where the library
 * allows it, on resource types (M8 spec §2.1, §2.2).
 */
import Button from '@mui/material/Button';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import type { FieldDef, Problem } from '@open-scheduler/core';
import { useEffect, useRef, useState } from 'react';
import { unwrap } from '../api/problems';
import type { PluginOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { useClients } from '../session/session';
import { Actions } from '../ui/actions';
import { CheckboxField, Field, FieldGroup, SelectField, TextAreaField } from '../ui/field';
import { formProblem } from './refusal';
import { FRAMED } from './rows';

/** A type the editor offers; `group`: the plugin it belongs to. */
export interface FieldTypeOption {
  value: string;
  label: string;
  group?: string;
}

const CORE_TYPES = ['text', 'number', 'boolean', 'date', 'select', 'principals', 'image'] as const;
/** The types the library takes on resource types only (M8 spec §2.1, §6.1). */
const RESOURCE_ONLY: readonly string[] = ['principals', 'image'];

function isCore(type: string): boolean {
  return (CORE_TYPES as readonly string[]).includes(type);
}

/**
 * The core types by name, then each active plugin's `field_types` under the plugin's name; `principals` and `image`
 * only with `principalsAllowed` (resource types).
 */
export function useFieldTypes(options: { principalsAllowed?: boolean } = {}): {
  types: readonly FieldTypeOption[];
  problem: Problem | null;
  reload(): void;
} {
  const { library } = useClients();
  const { t } = useI18n();
  const plugins = useApi<PluginOut[]>((signal) => unwrap(library.GET('/v1/plugins', { signal })), [library]);
  const core = CORE_TYPES.filter((type) => !RESOURCE_ONLY.includes(type) || options.principalsAllowed).map((type) => ({
    value: type,
    label: t(`app.fieldType.${type}`),
  }));
  const added = (plugins.data ?? []).flatMap((plugin) =>
    plugin.field_types.map((type) => ({ value: type, label: type, group: plugin.name })),
  );
  return { types: [...core, ...added], problem: plugins.problem, reload: plugins.reload };
}

const KEY_LENGTH = 64;
const FOLDED: Record<string, string> = { ß: 'ss', æ: 'ae', ø: 'o', œ: 'oe', đ: 'd', ł: 'l', þ: 'th', ı: 'i' };

/** A key from a label: ASCII letters, digits and `_`, starting with a letter, at most 64 long; '' when none is left. */
export function keyFrom(label: string): string {
  const folded = [...label.toLowerCase()]
    .map((char) => FOLDED[char] ?? char)
    .join('')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '');
  const base = folded
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!base) return '';
  const key = /^[a-z]/.test(base) ? base : `f_${base}`;
  return key.slice(0, KEY_LENGTH).replace(/_+$/, '');
}

/** A choice list's options as lines: `value = label`, or the label alone when it's also the value. */
function optionsText(options: FieldDef['options']): string {
  return (options ?? [])
    .map((option) => (option.value === option.label ? option.label : `${option.value} = ${option.label}`))
    .join('\n');
}

function optionsOf(text: string): { value: string; label: string }[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const at = line.indexOf('=');
      if (at < 0) return { value: line, label: line };
      return { value: line.slice(0, at).trim(), label: line.slice(at + 1).trim() };
    });
}

/** The types a field may be `unique` on (the library's `UNIQUE_TYPES`); a choice list only with one value. */
const UNIQUE_TYPES: ReadonlySet<string> = new Set(['text', 'date', 'select', 'resource']);

function text(data: FormData, name: string): string {
  const value = data.get(name);
  return typeof value === 'string' ? value : '';
}

/**
 * The definitions a `FieldDefsEditor` named `name` holds, in order: a row nobody touched is the object it was read as;
 * settings that aren't a JSON object are refused at their field.
 */
export function fieldDefsOf(data: FormData, name: string, stored: readonly FieldDef[]): FieldDef[] {
  const defs: FieldDef[] = [];
  const refused: { path: string[]; code: string }[] = [];
  for (let index = 0; data.has(`${name}.${index}.type`); index += 1) {
    const at = `${name}.${index}`;
    const origin = text(data, `${at}.origin`);
    const read = origin === '' ? undefined : stored[Number(origin)];
    if (read && text(data, `${at}.edited`) === '') {
      defs.push(read);
      continue;
    }
    const type = text(data, `${at}.type`);
    const def: FieldDef = {
      key: text(data, `${at}.key`).trim(),
      label: text(data, `${at}.label`).trim(),
      type,
      required: data.get(`${at}.required`) === 'on',
      private: data.get(`${at}.private`) === 'on',
    };
    const description = text(data, `${at}.description`).trim();
    if (description) def.description = description;
    if (type === 'select' && data.get(`${at}.multiple`) === 'on') def.multiple = true;
    if (type === 'select') def.options = optionsOf(text(data, `${at}.options`));
    // The editor doesn't show these yet (M10 spec §3.4): an edited row keeps them while its type can hold them, so a
    // change of its label never quietly lets values repeat, or a resource field name any type.
    if (read?.unique && UNIQUE_TYPES.has(type) && !def.multiple) def.unique = true;
    if (read?.resource_type_ids && type === 'resource') def.resource_type_ids = read.resource_type_ids;
    if (!isCore(type)) {
      const settings = text(data, `${at}.settings`).trim();
      if (settings) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(settings);
        } catch {
          parsed = undefined;
        }
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          def.settings = parsed as Record<string, unknown>;
        } else {
          refused.push({ path: [name, String(index), 'settings'], code: 'app.fieldDefs.settingsNotObject' });
        }
      }
    }
    defs.push(def);
  }
  if (refused.length > 0) throw formProblem(refused);
  return defs;
}

interface Row {
  id: number;
  /** Where it is in the definitions that were read; undefined for a new row. */
  origin?: number;
  def?: FieldDef;
  type: string;
  edited: boolean;
}

/** Where the focus goes after a row moves or goes away: a row's control, or the add button. */
type Focus = { row: number; control: 'up' | 'down' | 'remove' } | { row: null };

/** A definition: a fieldset in a frame, its fields under each other. */
const DefFrame = styled('fieldset')(({ theme }) => ({
  ...theme.unstable_sx(FRAMED),
  minWidth: 0,
  margin: '0 0 12px',
  '& > legend': { ...theme.typography.subtitle1, float: 'left', width: '100%', padding: 0, marginBottom: 10 },
  '& > :not(legend, input, :last-child)': { marginBottom: 14 },
}));

/** What only some types have; what is hidden is still sent. */
const Extra = styled('div')({ display: 'grid', gap: 14, '&[hidden]': { display: 'none' } });

export function FieldDefsEditor(props: {
  name: string;
  legend: string;
  defaultValue: readonly FieldDef[];
  types: readonly FieldTypeOption[];
  /** Every control off (someone who may only look). */
  disabled?: boolean;
  /**
   * The saved fields a plugin keeps, by key, each with the type it keeps (Equipment's picture and Responsible, M10 spec
   * §6.3): such a row keeps its key, has no Remove, and keeps its type while it has that one; `hint` says so in it.
   * Its key and type are still sent (hidden inputs: a disabled control isn't). The server has the last word.
   */
  kept?: { types: Readonly<Record<string, string>>; hint: string };
}) {
  const off = props.disabled ?? false;
  const { t } = useI18n();
  const next = useRef(props.defaultValue.length);
  const [rows, setRows] = useState<Row[]>(() =>
    props.defaultValue.map((def, index) => ({ id: index, origin: index, def, type: def.type, edited: false })),
  );
  const keyTouched = useRef(new Set<number>());
  const keys = useRef(new Map<number, HTMLInputElement>());
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const addButton = useRef<HTMLButtonElement>(null);
  const [focus, setFocus] = useState<Focus | null>(null);

  useEffect(() => {
    if (!focus) return;
    setFocus(null);
    if (focus.row === null) {
      addButton.current?.focus();
      return;
    }
    const order = focus.control === 'up' ? ['up', 'down', 'remove'] : ['down', 'up', 'remove'];
    const target = order
      .map((control) => buttons.current.get(`${focus.row}.${control}`))
      .find((button) => button && !button.disabled);
    target?.focus();
  }, [focus]);

  const update = (id: number, change: Partial<Row>) =>
    setRows((current) => current.map((row) => (row.id === id ? { ...row, ...change } : row)));

  const move = (index: number, by: -1 | 1) => {
    const row = rows[index];
    if (!row) return;
    setRows((current) => {
      const copy = [...current];
      const [moved] = copy.splice(index, 1);
      if (moved) copy.splice(index + by, 0, moved);
      return copy;
    });
    setFocus({ row: row.id, control: by < 0 ? 'up' : 'down' });
  };

  const remove = (index: number) => {
    const after = rows[index + 1] ?? rows[index - 1];
    setRows((current) => current.filter((_, at) => at !== index));
    setFocus(after ? { row: after.id, control: 'remove' } : { row: null });
  };

  const add = () => {
    const id = next.current;
    next.current += 1;
    setRows((current) => [...current, { id, type: 'text', edited: true }]);
  };

  return (
    <FieldGroup name={props.name} legend={props.legend} className="field-defs">
      {rows.map((row, index) => {
        const at = `${props.name}.${index}`;
        const def = row.def;
        const offered = props.types.some((type) => type.value === row.type)
          ? props.types
          : [...props.types, { value: row.type, label: row.type }];
        const keeps =
          def && props.kept && Object.hasOwn(props.kept.types, def.key) ? props.kept.types[def.key] : undefined;
        const keyFixed = keeps !== undefined;
        // Fixed while it was saved with its own type; one given another type in Advanced may be set back to it.
        const typeFixed = keyFixed && def?.type === keeps;
        return (
          <DefFrame
            key={row.id}
            onInput={() => {
              if (!row.edited) update(row.id, { edited: true });
            }}
            onChange={() => {
              if (!row.edited) update(row.id, { edited: true });
            }}
          >
            <legend>{t('app.fieldDefs.row', { n: index + 1 })}</legend>
            <input type="hidden" name={`${at}.origin`} value={row.origin ?? ''} />
            <input type="hidden" name={`${at}.edited`} value={row.edited ? '1' : ''} />
            {keyFixed && (
              <>
                <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                  {props.kept?.hint}
                </Typography>
                <input type="hidden" name={`${at}.key`} value={def?.key ?? ''} />
              </>
            )}
            {typeFixed && <input type="hidden" name={`${at}.type`} value={row.type} />}
            <Field
              name={`${at}.label`}
              label={t('app.fieldDefs.label')}
              defaultValue={def?.label ?? ''}
              disabled={off}
              onInput={(event) => {
                if (def || keyTouched.current.has(row.id)) return;
                const key = keys.current.get(row.id);
                if (key) key.value = keyFrom(event.currentTarget.value);
              }}
            />
            <Field
              name={`${at}.key`}
              label={t('app.fieldDefs.key')}
              hint={def ? t('app.fieldDefs.keyHint') : undefined}
              defaultValue={def?.key ?? ''}
              autoComplete="off"
              spellCheck={false}
              disabled={off || keyFixed}
              ref={(element: HTMLInputElement | null) => {
                if (element) keys.current.set(row.id, element);
                else keys.current.delete(row.id);
              }}
              onInput={() => keyTouched.current.add(row.id)}
            />
            <SelectField
              name={`${at}.type`}
              label={t('app.fieldDefs.type')}
              options={offered}
              // Controlled: a saved plugin type's option moves under its plugin when the plugins are read, and an
              // uncontrolled select would fall back to its first choice.
              value={row.type}
              disabled={off || typeFixed}
              onChange={(value) => update(row.id, { type: value, edited: true })}
            />
            <CheckboxField
              name={`${at}.required`}
              label={t('app.fieldDefs.required')}
              defaultChecked={def?.required ?? false}
              disabled={off}
            />
            <CheckboxField
              name={`${at}.private`}
              label={t('app.fieldDefs.private')}
              hint={t('app.fieldDefs.privateHint')}
              defaultChecked={def?.private ?? false}
              disabled={off}
            />
            <Field
              name={`${at}.description`}
              label={t('app.fieldDefs.description')}
              defaultValue={def?.description ?? ''}
              disabled={off}
            />
            <Extra hidden={row.type !== 'select'}>
              <TextAreaField
                name={`${at}.options`}
                label={t('app.fieldDefs.options')}
                hint={t('app.fieldDefs.optionsHint')}
                rows={4}
                defaultValue={optionsText(def?.options)}
                disabled={off}
              />
              <CheckboxField
                name={`${at}.multiple`}
                label={t('app.fieldDefs.multiple')}
                hint={t('app.fieldDefs.multipleHint')}
                defaultChecked={def?.multiple ?? false}
                disabled={off}
              />
            </Extra>
            <Extra hidden={isCore(row.type)}>
              <TextAreaField
                name={`${at}.settings`}
                label={t('app.fieldDefs.settings')}
                rows={3}
                spellCheck={false}
                defaultValue={def?.settings ? JSON.stringify(def.settings, null, 2) : ''}
                disabled={off}
              />
            </Extra>
            <Actions>
              <Button
                ref={(element) => {
                  if (element) buttons.current.set(`${row.id}.up`, element);
                  else buttons.current.delete(`${row.id}.up`);
                }}
                disabled={off || index === 0}
                onClick={() => move(index, -1)}
              >
                {t('app.fieldDefs.up')}
              </Button>
              <Button
                ref={(element) => {
                  if (element) buttons.current.set(`${row.id}.down`, element);
                  else buttons.current.delete(`${row.id}.down`);
                }}
                disabled={off || index === rows.length - 1}
                onClick={() => move(index, 1)}
              >
                {t('app.fieldDefs.down')}
              </Button>
              <Button
                ref={(element) => {
                  if (element) buttons.current.set(`${row.id}.remove`, element);
                  else buttons.current.delete(`${row.id}.remove`);
                }}
                disabled={off || keyFixed}
                onClick={() => remove(index)}
              >
                {t('app.fieldDefs.remove')}
              </Button>
            </Actions>
          </DefFrame>
        );
      })}
      <Button ref={addButton} disabled={off} onClick={add}>
        {t('app.fieldDefs.add')}
      </Button>
    </FieldGroup>
  );
}

/** A definition with its defaults spelled out and its keys in order, for comparing. */
function normalDef(def: FieldDef): string {
  const sorted = (value: unknown): unknown =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value as Record<string, unknown>)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, item]) => [key, sorted(item)]),
        )
      : Array.isArray(value)
        ? value.map(sorted)
        : value;
  return JSON.stringify(
    sorted({
      key: def.key,
      label: def.label,
      type: def.type,
      required: def.required ?? false,
      private: def.private ?? false,
      description: def.description || null,
      options: def.options ?? null,
      multiple: def.multiple ?? false,
      settings: def.settings ?? null,
    }),
  );
}

/** Whether two lists of definitions say the same, in the same order (a PATCH sends `field_defs` only when not). */
export function sameFieldDefs(a: readonly FieldDef[], b: readonly FieldDef[]): boolean {
  return (
    a.length === b.length &&
    a.every((def, index) => def === b[index] || normalDef(def) === normalDef(b[index] as FieldDef))
  );
}
