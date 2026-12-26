/**
 * Custom field values: one editor per definition. A built-in type has the app's own (own-fields.tsx), unless a UI
 * plugin registered one for it; any other type its plugin's element, else the JSON fallback, both built as the booking
 * form builds them (`buildField` of `@open-scheduler/elements/fields`), labelled here, with their description, their
 * note (`ui.form.editor_missing`, `ui.form.field_unavailable`) and their error from the surrounding `Form`
 * (`<name>.<key>`), which marks an editor invalid so the form focuses it. Nothing is built until the server's plugins
 * are read (a type's plugin may be off); a type whose plugin is off is read-only and reads its value back unchanged.
 * Changing the definitions builds the editors again, keeping the values of the keys both have.
 */
import FormHelperText from '@mui/material/FormHelperText';
import { formLabelClasses } from '@mui/material/FormLabel';
import { styled } from '@mui/material/styles';
import { type FieldDef, principalSource, uploadImage } from '@open-scheduler/core';
import { buildField, type FieldSlot } from '@open-scheduler/elements/fields';
import { type Ref, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router';
import { useImages } from '../api/use-images';
import { useI18n } from '../i18n/provider';
import { usePlugins } from '../plugins/load';
import { useClients } from '../session/session';
import { FieldShell, useFieldParts } from '../ui/field-shell';
import { useFormState } from '../ui/form';
import { heldOf, OwnField, type OwnFieldProps } from './own-fields';

export interface CustomFieldsHandle {
  /**
   * Each field's value by key; fields without a value (an empty editor reads null) are left out. Until the editors are
   * built, the stored values: nobody has emptied them.
   */
  read(): Record<string, unknown>;
  /** Whether a value differs from the one its editor first read (an unset checkbox counts as false). */
  changed(): boolean;
}

/** `value` as JSON with its objects' keys in order, so two equal values compare equal. */
function stable(value: unknown): string {
  return JSON.stringify(value, (_, item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : item,
  );
}

/** A stored value in a sentence: a string as it is, anything else as JSON. */
function shown(value: unknown): string {
  return typeof value === 'string' ? value : stable(value);
}

/** A multiple select's values in order, so the same choices in another order compare equal. */
function inOrder(def: FieldDef, value: unknown): unknown {
  if (def.type !== 'select' || def.multiple !== true || !Array.isArray(value)) return value;
  return [...value].sort((a, b) => stable(a).localeCompare(stable(b)));
}

/** Whether two values of a field are the same. An unset checkbox is unticked; a required yes or no may be unanswered. */
function same(def: FieldDef, before: unknown, after: unknown): boolean {
  const ticked = (value: unknown) =>
    def.type === 'boolean' && !def.required && (value === undefined || value === null) ? false : value;
  const start = ticked(before);
  const now = ticked(after);
  return stable(inOrder(def, start) ?? null) === stable(inOrder(def, now) ?? null);
}

/** A field's editor: the app's own (`plugin` null: `value` is what it holds), or one built from elements. */
interface Slot {
  /** Another one after each build, so a field drawn again starts from its value. */
  readonly id: number;
  readonly def: FieldDef;
  readonly plugin: FieldSlot | null;
  value: unknown;
}

let builds = 0;

const readOf = (slot: Slot): unknown => (slot.plugin ? slot.plugin.read() : slot.value);

/** The fields under each other, as far apart as the form's own. */
const Fields = styled('div')({
  display: 'grid',
  gap: 18,
  '& > div': { minWidth: 0 },
  // Seen, not read out: the control itself says that it is required. An older browser takes the first, and reads it.
  [`& > [data-needed] .${formLabelClasses.root}::after`]: { content: ['" *"', '" *" / ""'] },
  // An editor of a plugin's takes the field's width.
  '& .field-editor > *': { boxSizing: 'border-box', maxWidth: '100%' },
});

/** What stands under a field: its description, then what there is to know of its value. */
function hintOf(...lines: (string | null | undefined)[]): string | undefined {
  const said = lines.filter((line): line is string => Boolean(line));
  return (
    said.map((line, index) => (index < said.length - 1 && !/[.!?…]$/.test(line) ? `${line}.` : line)).join(' ') ||
    undefined
  );
}

export function CustomFields(props: {
  defs: readonly FieldDef[];
  /** The stored values, by key. */
  values: Readonly<Record<string, unknown>>;
  /** The body's key the values go under (`fields`, `parameters`): errors at `<name>.<key>` show at their field. */
  name: string;
  handle: Ref<CustomFieldsHandle>;
  readOnly?: boolean;
  /** A value has changed: `read()` gives them. */
  onChange?(): void;
}) {
  const { org = '' } = useParams();
  const { registry, server, ready, failed } = usePlugins(org);
  const { translator, tag, t } = useI18n();
  const { library } = useClients();
  const principals = useMemo(() => principalSource(library), [library]);
  // An image field's pictures (M8 spec §6.1): fetched through the app's client, revoked when the form goes.
  const picture = useImages(library);
  const files = useMemo(
    () => ({ url: picture, upload: (blob: Blob) => uploadImage(library, blob) }),
    [picture, library],
  );
  const slots = useRef<Map<string, Slot>>(new Map());
  // What these editors hold is in no control of the form: the form hears of a change here.
  const { edited } = useFormState();
  const onChange = useRef<() => void>(undefined);
  onChange.current = () => {
    edited();
    props.onChange?.();
  };
  const stored = useRef(props.values);
  stored.current = props.values;
  const defs = useRef(props.defs);
  defs.current = props.defs;
  // What each key's editor first read: an edit is a change from it, not from the stored value, which an editor may
  // not be able to show, such as an option since removed. Kept across rebuilds, as typed values are.
  const firstReads = useRef<Map<string, unknown>>(new Map());
  const [built, setBuilt] = useState<readonly Slot[]>([]);
  // The stored values their editors couldn't show, by key: kept as they are until edited, and noted at the field.
  const [unfit, setUnfit] = useState<ReadonlyMap<string, unknown>>(new Map());
  const unfitRef = useRef(unfit);
  unfitRef.current = unfit;
  const usable = ready || failed;
  const defsKey = stable(props.defs);
  const readOnly = props.readOnly ?? false;

  // biome-ignore lint/correctness/useExhaustiveDependencies: the definitions by value (`defsKey`), not by identity.
  useLayoutEffect(() => {
    if (!usable) return;
    const values: Record<string, unknown> = { ...stored.current };
    for (const [key, slot] of slots.current) {
      const value = readOf(slot);
      // What was typed survives a rebuild. An untouched editor starts over from the stored value, so a checkbox nobody
      // ticked doesn't answer a required yes or no of its key.
      if (same(slot.def, firstReads.current.get(key), value)) firstReads.current.delete(key);
      else values[key] = value;
    }
    for (const slot of slots.current.values()) slot.plugin?.destroy();
    const context = {
      locale: tag,
      translator,
      t: (code: string, params?: Readonly<Record<string, unknown>>) => translator.t(code, params),
      readOnly,
    };
    const next = new Map<string, Slot>();
    for (const def of props.defs) {
      const initial = values[def.key];
      const built = buildField(def, { registry, serverPlugins: server ?? undefined, initial, context, document });
      // A built-in type nobody registered an editor for: the app's own takes its place.
      const plugin = built.source === 'core' ? null : built;
      plugin?.editor.onChange(() => onChange.current?.());
      builds += 1;
      next.set(def.key, { id: builds, def, plugin, value: plugin ? null : heldOf(def, initial) });
    }
    const misfits = new Map<string, unknown>();
    for (const [key, slot] of next) {
      if (!firstReads.current.has(key)) firstReads.current.set(key, readOf(slot));
      const value = stored.current[key];
      if (value !== undefined && value !== null && !same(slot.def, value, firstReads.current.get(key))) {
        misfits.set(key, value);
      }
    }
    slots.current = next;
    setBuilt([...next.values()]);
    setUnfit(misfits);
  }, [usable, defsKey, registry, server, translator, tag, readOnly]);

  useEffect(
    () => () => {
      for (const slot of slots.current.values()) slot.plugin?.destroy();
      slots.current = new Map();
    },
    [],
  );

  useImperativeHandle(
    props.handle,
    () => ({
      read() {
        const values: Record<string, unknown> = {};
        for (const { key } of defs.current) {
          const slot = slots.current.get(key);
          let value = slot ? readOf(slot) : stored.current[key];
          // An untouched editor that couldn't show its stored value sends that value back, for the server to judge.
          const kept = unfitRef.current.get(key);
          if (slot && kept !== undefined && same(slot.def, firstReads.current.get(key), value)) value = kept;
          if (value !== undefined && value !== null) values[key] = value; // an empty editor holds no value
        }
        return values;
      },
      changed() {
        return [...slots.current.entries()].some(
          ([key, slot]) => !same(slot.def, firstReads.current.get(key), readOf(slot)),
        );
      },
    }),
    [],
  );

  if (!usable) return null;
  return (
    <Fields className="custom-fields">
      {built.map((slot) => {
        const { def, plugin } = slot;
        const name = `${props.name}.${def.key}`;
        const note = unfit.has(def.key) ? t('app.customFields.unfit', { value: shown(unfit.get(def.key)) }) : null;
        return (
          <div key={slot.id} data-needed={def.required ? '' : undefined}>
            {plugin ? (
              <PluginField slot={plugin} name={name} hint={hintOf(def.description)} unfit={note} />
            ) : (
              <HeldField
                slot={slot}
                name={name}
                hint={hintOf(def.description, note)}
                disabled={readOnly}
                principals={principals}
                files={files}
                onEdit={() => onChange.current?.()}
              />
            )}
          </div>
        );
      })}
    </Fields>
  );
}

/** The app's own editor: what it holds is kept in its slot, where `read()` finds it, and drawn from here. */
function HeldField({
  slot,
  onEdit,
  ...field
}: { slot: Slot; onEdit(): void } & Omit<OwnFieldProps, 'def' | 'value' | 'onChange'>) {
  const [value, setValue] = useState(slot.value);
  return (
    <OwnField
      {...field}
      def={slot.def}
      value={value}
      onChange={(next) => {
        slot.value = next;
        setValue(next);
        onEdit();
      }}
    />
  );
}

/** A plugin's element (or the JSON fallback) in its place, named by its label, described by its texts and its error. */
function PluginField(props: { slot: FieldSlot; name: string; hint: string | undefined; unfit: string | null }) {
  const { slot, unfit } = props;
  const { t } = useI18n();
  const parts = useFieldParts(props.name, props.hint);
  const place = useRef<HTMLDivElement>(null);
  const noteId = `${parts.id}-note`;
  const unfitId = `${parts.id}-unfit`;

  // After every drawing: an editor that couldn't be read has given its place to the fallback.
  useLayoutEffect(() => {
    const element = slot.editor.element;
    if (place.current && element.parentElement !== place.current) place.current.replaceChildren(element);
    element.setAttribute('aria-labelledby', parts.labelId);
    if (slot.def.required) element.setAttribute('aria-required', 'true');
    const described = [parts.described, slot.note ? noteId : null, unfit ? unfitId : null].filter(Boolean).join(' ');
    if (described) element.setAttribute('aria-describedby', described);
    else element.removeAttribute('aria-describedby');
    if (parts.error) element.setAttribute('aria-invalid', 'true');
    else element.removeAttribute('aria-invalid');
  });

  return (
    <FieldShell name={props.name} label={slot.def.label} parts={parts} onLabel={() => slot.editor.focus()}>
      <div className="field-editor" ref={place} />
      {slot.note && <FormHelperText id={noteId}>{t(slot.note)}</FormHelperText>}
      {unfit && <FormHelperText id={unfitId}>{unfit}</FormHelperText>}
    </FieldShell>
  );
}
