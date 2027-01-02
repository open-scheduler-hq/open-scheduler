/**
 * Custom field definitions, for resource types and booking types: rows of label, type, required and private, a choice
 * list's options as lines and a plugin type's settings as JSON, the description and the key folded. A new row's key is
 * made from its label until the key is edited; a saved row keeps its key, with a hint about the values saved under it.
 * Rows move up and down and are removed with buttons; their controls are named by the body's paths
 * (`field_defs.2.options`), so the server's errors land at them. A row nobody touched is sent as the object that was
 * read (the library takes a definition of a plugin that's off only when it equals the stored one). A choice list may
 * hold "Several values" (`multiple`); "People and groups" (`principals`) is offered where the library allows it, on
 * resource types (M8 spec §2.1, §2.2).
 */
import ArrowDownwardOutlined from '@mui/icons-material/ArrowDownwardOutlined';
import ArrowUpwardOutlined from '@mui/icons-material/ArrowUpwardOutlined';
import ChevronRightOutlined from '@mui/icons-material/ChevronRightOutlined';
import CloseOutlined from '@mui/icons-material/CloseOutlined';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import { styled } from '@mui/material/styles';
import Typography from '@mui/material/Typography';
import type { FieldDef, Problem } from '@open-scheduler/core';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { unwrap } from '../api/problems';
import type { PluginOut } from '../api/types';
import { useApi } from '../api/use-api';
import { useI18n } from '../i18n/provider';
import { keyOrText, pluginText } from '../plugins/load';
import { useClients } from '../session/session';
import { CheckboxField, Field, FieldGroup, SelectField, TextAreaField } from '../ui/field';
import { useFormState } from '../ui/form';
import { Extra, RowFrame } from './editor-row';
import { formProblem } from './refusal';

/** A type the editor offers; `group`: the plugin it belongs to. */
export interface FieldTypeOption {
  value: string;
  label: string;
  group?: string;
  /** Whether it's a plugin's type that takes no settings. */
  plain?: boolean;
}

const CORE_TYPES = ['text', 'number', 'boolean', 'date', 'select', 'principals', 'image'] as const;
/** The types the library takes on resource types only (M8 spec §2.1, §6.1). */
const RESOURCE_ONLY: readonly string[] = ['principals', 'image'];

/** One of the tenant's resources (M10 spec §3.4): products' own fields have it, and the editor offers it to no other. */
const RESOURCE = 'resource';

function isCore(type: string): boolean {
  return type === RESOURCE || (CORE_TYPES as readonly string[]).includes(type);
}

/** What a field's type is called: a core one by the app, a plugin's by its text `<type>.name` or else its own name. */
export function fieldTypeName(t: (code: string) => string, type: string): string {
  return isCore(type) ? t(`app.fieldType.${type}`) : keyOrText(t, `${type}.name`, type);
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
    label: fieldTypeName(t, type),
  }));
  const added = (plugins.data ?? []).flatMap((plugin) =>
    plugin.field_types.map((type) => ({
      value: type,
      label: fieldTypeName(t, type),
      group: pluginText(t, plugin.name).name,
      // An older server doesn't say it: then it's asked for, as before.
      plain: (plugin.field_types_without_settings ?? []).includes(type),
    })),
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
const UNIQUE_TYPES: ReadonlySet<string> = new Set(['text', 'date', 'select', RESOURCE]);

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
    if (read?.resource_type_ids && type === RESOURCE) def.resource_type_ids = read.resource_type_ids;
    // A type without settings gets none: what was typed for another one stays out.
    if (text(data, `${at}.plain`) === '') {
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

const TOOLS = { up: ArrowUpwardOutlined, down: ArrowDownwardOutlined, remove: CloseOutlined };

/**
 * What a definition is made of: on a phone its label and its type have a line each, and the checkboxes share one if
 * they can. With more room there are two fields a line, and with enough of it all four stand in one, the boxes level
 * with the fields, which stand under their names. What the type asks for has the lines after that. Beside another field
 * a type keeps the width its longest name needs: a list cuts what it has no room for without a sign.
 */
const Definition = styled('div')({
  container: 'definition / inline-size',
  // Under the frame's name, which is a float: a container beside it would have no width at all.
  clear: 'both',
  '& > div': {
    display: 'grid',
    gap: '14px 12px',
    alignItems: 'start',
    '& > *': { minWidth: 0 },
    '& > div:not(.field)': { gridColumn: '1 / -1' },
    '@container definition (min-width: 19rem)': {
      gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
      '& > .field:not(.checkbox-field)': { gridColumn: '1 / -1' },
    },
    '@container definition (min-width: 28rem)': {
      gridTemplateColumns: 'minmax(0, 1fr) minmax(14rem, 1fr)',
      '& > .field:not(.checkbox-field)': { gridColumn: 'auto' },
    },
    '@container definition (min-width: 44rem)': {
      gridTemplateColumns: 'minmax(0, 5fr) minmax(14rem, 4fr) auto minmax(0, 5fr)',
      columnGap: 20,
      '& > .checkbox-field': { marginTop: 'calc(0.8125rem * 1.45 + 6px)' },
    },
  },
});

/** Without the checkboxes, for a thing that has neither: with enough room the label, the type and what is beside it. */
const Plain = styled(Definition)({
  '& > div': {
    '@container definition (min-width: 44rem)': {
      gridTemplateColumns: 'minmax(0, 5fr) minmax(14rem, 4fr) minmax(0, 5fr)',
    },
  },
});

const FoldLine = styled('div')(({ theme }) => ({
  color: (theme.vars ?? theme).palette.text.secondary,
  display: 'flex',
  alignItems: 'center',
  // Its German words take two lines on a phone, so that the signs stay beside them.
  '& > button': { minWidth: 0, paddingInlineStart: 0, whiteSpace: 'normal', textAlign: 'start' },
  '& > button svg': { transition: 'transform 150ms' },
  '& > button[aria-expanded="true"] svg': { transform: 'rotate(90deg)' },
  '& > div': { flex: 'none', display: 'flex', marginInlineStart: 'auto', '& > :not(:disabled)': { color: 'inherit' } },
}));

/** What the fold holds: under each other, as the key's hint is long, and side by side in a wide definition. */
const Folded = styled('div')({
  display: 'grid',
  gap: '14px 12px',
  alignItems: 'start',
  marginTop: 8,
  '&[hidden]': { display: 'none' },
  '@container definition (min-width: 40rem)': { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
});

/**
 * The fields of a definition few people need, folded; what moves and removes the definition stands beside the button
 * that opens them. They are sent whether they are seen or not, and a refusal of one (`names`) opens them.
 */
function More(props: { names: readonly string[]; summary: string; tools: ReactNode; children: ReactNode }) {
  const id = useId();
  const { errors } = useFormState();
  const refused = props.names.some((name) => Object.hasOwn(errors, name));
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (refused) setOpen(true);
  }, [refused]);
  // At once, before the form moves the focus to the field.
  const shown = open || refused;
  return (
    <div>
      <FoldLine>
        <Button
          variant="text"
          startIcon={<ChevronRightOutlined />}
          aria-expanded={shown}
          aria-controls={id}
          onClick={() => setOpen(!shown)}
          color="inherit"
        >
          {props.summary}
        </Button>
        <div>{props.tools}</div>
      </FoldLine>
      <Folded id={id} hidden={!shown}>
        {props.children}
      </Folded>
    </div>
  );
}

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
  /**
   * For what is no resource and no booking (a Gantt plan's tasks): nothing is required or private there. `beside`
   * stands after the type, for a control of the page's own whose name begins with `at` (`field_defs.2`); `def` is what
   * is saved.
   */
  plain?: {
    multipleHint: string;
    keyHint: string;
    beside(row: { at: string; type: string; def: FieldDef | undefined }): ReactNode;
  };
}) {
  const off = props.disabled ?? false;
  const { t } = useI18n();
  const Parts = props.plain ? Plain : Definition;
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

  const tool = (id: number, what: keyof typeof TOOLS, disabled: boolean, press: () => void) => {
    const Sign = TOOLS[what];
    const name = t(`app.fieldDefs.${what}`);
    return (
      <IconButton
        ref={(element) => {
          if (element) buttons.current.set(`${id}.${what}`, element);
          else buttons.current.delete(`${id}.${what}`);
        }}
        aria-label={name}
        title={name}
        disabled={off || disabled}
        onClick={press}
      >
        <Sign fontSize="small" />
      </IconButton>
    );
  };

  return (
    <FieldGroup name={props.name} legend={props.legend} className="field-defs">
      {rows.map((row, index) => {
        const at = `${props.name}.${index}`;
        const def = row.def;
        const offered = props.types.some((type) => type.value === row.type)
          ? props.types
          : [...props.types, { value: row.type, label: fieldTypeName(t, row.type) }];
        const keeps =
          def && props.kept && Object.hasOwn(props.kept.types, def.key) ? props.kept.types[def.key] : undefined;
        const keyFixed = keeps !== undefined;
        // Fixed while it was saved with its own type; one given another type in Advanced may be set back to it.
        const typeFixed = keyFixed && def?.type === keeps;
        const plain = isCore(row.type) || (offered.find((type) => type.value === row.type)?.plain ?? false);
        return (
          <RowFrame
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
            <input type="hidden" name={`${at}.plain`} value={plain ? '1' : ''} />
            {keyFixed && (
              <>
                <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                  {props.kept?.hint}
                </Typography>
                <input type="hidden" name={`${at}.key`} value={def?.key ?? ''} />
              </>
            )}
            {typeFixed && <input type="hidden" name={`${at}.type`} value={row.type} />}
            <Parts>
              <div>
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
                {props.plain ? (
                  props.plain.beside({ at, type: row.type, def })
                ) : (
                  <>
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
                  </>
                )}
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
                    hint={props.plain?.multipleHint ?? t('app.fieldDefs.multipleHint')}
                    defaultChecked={def?.multiple ?? false}
                    disabled={off}
                  />
                </Extra>
                <Extra hidden={plain}>
                  <TextAreaField
                    name={`${at}.settings`}
                    label={t('app.fieldDefs.settings')}
                    rows={3}
                    spellCheck={false}
                    defaultValue={def?.settings ? JSON.stringify(def.settings, null, 2) : ''}
                    disabled={off}
                  />
                </Extra>
                <More
                  names={[`${at}.description`, `${at}.key`]}
                  summary={t('app.fieldDefs.more')}
                  tools={
                    <>
                      {tool(row.id, 'up', index === 0, () => move(index, -1))}
                      {tool(row.id, 'down', index === rows.length - 1, () => move(index, 1))}
                      {tool(row.id, 'remove', keyFixed, () => remove(index))}
                    </>
                  }
                >
                  <Field
                    name={`${at}.description`}
                    label={t('app.fieldDefs.description')}
                    defaultValue={def?.description ?? ''}
                    disabled={off}
                  />
                  <Field
                    name={`${at}.key`}
                    label={t('app.fieldDefs.key')}
                    hint={[
                      t('app.fieldDefs.keyAbout'),
                      ...(def && !keyFixed ? [props.plain?.keyHint ?? t('app.fieldDefs.keyHint')] : []),
                    ].join(' ')}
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
                </More>
              </div>
            </Parts>
          </RowFrame>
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
