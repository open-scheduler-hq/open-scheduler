/**
 * Custom field values: one editor per definition, built with the booking form's
 * `buildField` (`@open-scheduler/elements/fields`): a plugin's editor from the registry, else the core type's, else
 * the JSON fallback. Each is labelled as `<os-booking-form>` labels them, with its description and note
 * (`ui.form.editor_missing`, `ui.form.field_unavailable`) and its error from the surrounding `Form`
 * (`<name>.<key>`), which marks it invalid so the form focuses it. Nothing is built until the server's plugins are
 * read (a type's plugin may be off); a type whose plugin is off is read-only and reads its value back unchanged.
 * Changing the definitions builds the editors again, keeping the values of the keys both have. A `principals` field
 * finds and names people and groups through the library's `GET /v1/principals` (M8 spec §2.1).
 */
import { type FieldDef, principalSource, uploadImage } from '@open-scheduler/core';
import { buildField, type FieldSlot } from '@open-scheduler/elements/fields';
import { type Ref, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router';
import { useImages } from '../api/use-images';
import { useI18n } from '../i18n/provider';
import { usePlugins } from '../plugins/load';
import { useClients } from '../session/session';
import { useFormState } from '../ui/form';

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

export function CustomFields(props: {
  defs: readonly FieldDef[];
  /** The stored values, by key. */
  values: Readonly<Record<string, unknown>>;
  /** The body's key the values go under (`fields`, `parameters`): errors at `<name>.<key>` show at their field. */
  name: string;
  handle: Ref<CustomFieldsHandle>;
  readOnly?: boolean;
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
  const { errors } = useFormState();
  const id = useId();
  const slots = useRef<Map<string, FieldSlot>>(new Map());
  const hosts = useRef<Map<string, HTMLDivElement>>(new Map());
  const stored = useRef(props.values);
  stored.current = props.values;
  const defs = useRef(props.defs);
  defs.current = props.defs;
  // What each key's editor first read: an edit is a change from it, not from the stored value, which an editor may
  // not be able to show, such as an option since removed. Kept across rebuilds, as typed values are.
  const firstReads = useRef<Map<string, unknown>>(new Map());
  const [built, setBuilt] = useState<readonly FieldSlot[]>([]);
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
      const value = slot.read();
      // What was typed survives a rebuild. An untouched editor starts over from the stored value, so a checkbox nobody
      // ticked doesn't answer a required yes or no of its key.
      if (same(slot.def, firstReads.current.get(key), value)) firstReads.current.delete(key);
      else values[key] = value;
    }
    for (const slot of slots.current.values()) slot.destroy();
    const context = {
      locale: tag,
      translator,
      t: (code: string, params?: Readonly<Record<string, unknown>>) => translator.t(code, params),
      readOnly,
    };
    const next = new Map<string, FieldSlot>();
    for (const def of props.defs) {
      next.set(
        def.key,
        buildField(def, {
          registry,
          serverPlugins: server ?? undefined,
          initial: values[def.key],
          context,
          document,
          principals,
          files,
        }),
      );
    }
    const misfits = new Map<string, unknown>();
    for (const [key, slot] of next) {
      if (!firstReads.current.has(key)) firstReads.current.set(key, slot.read());
      const value = stored.current[key];
      if (value !== undefined && value !== null && !same(slot.def, value, firstReads.current.get(key))) {
        misfits.set(key, value);
      }
    }
    slots.current = next;
    setBuilt([...next.values()]);
    setUnfit(misfits);
  }, [usable, defsKey, registry, server, translator, tag, readOnly, principals, files]);

  useEffect(
    () => () => {
      for (const slot of slots.current.values()) slot.destroy();
      slots.current = new Map();
    },
    [],
  );

  // Each editor in its place, named by its caption, described by its notes and error, marked when it has one.
  useLayoutEffect(() => {
    for (const slot of built) {
      const key = slot.def.key;
      const host = hosts.current.get(key);
      const element = slot.editor.element;
      if (host && element.parentElement !== host) host.replaceChildren(element);
      element.setAttribute('aria-labelledby', `${id}-${key}`);
      if (slot.def.required) element.setAttribute('aria-required', 'true');
      const error = errors[`${props.name}.${key}`];
      const described = [
        slot.def.description ? `${id}-${key}-description` : null,
        slot.note ? `${id}-${key}-note` : null,
        unfit.has(key) ? `${id}-${key}-unfit` : null,
        error ? `${id}-${key}-error` : null,
      ].filter(Boolean);
      if (described.length) element.setAttribute('aria-describedby', described.join(' '));
      else element.removeAttribute('aria-describedby');
      if (error) element.setAttribute('aria-invalid', 'true');
      else element.removeAttribute('aria-invalid');
    }
  });

  useImperativeHandle(
    props.handle,
    () => ({
      read() {
        const values: Record<string, unknown> = {};
        for (const { key } of defs.current) {
          const slot = slots.current.get(key);
          let value = slot ? slot.read() : stored.current[key];
          // An untouched editor that couldn't show its stored value sends that value back, for the server to judge.
          const kept = unfitRef.current.get(key);
          if (slot && kept !== undefined && same(slot.def, firstReads.current.get(key), value)) value = kept;
          if (value !== undefined && value !== null) values[key] = value; // an empty editor holds no value
        }
        return values;
      },
      changed() {
        return [...slots.current.entries()].some(
          ([key, slot]) => !same(slot.def, firstReads.current.get(key), slot.read()),
        );
      },
    }),
    [],
  );

  if (!usable) return null;
  return (
    <div className="custom-fields">
      {built.map((slot) => {
        const key = slot.def.key;
        const error = errors[`${props.name}.${key}`];
        return (
          <div key={key} className="field" data-field={`${props.name}.${key}`}>
            <span className="field-label">
              <span id={`${id}-${key}`}>{slot.def.label}</span>
              {slot.def.required && (
                <span aria-hidden="true" title={t('ui.form.required')}>
                  {' *'}
                </span>
              )}
            </span>
            <div
              className="field-editor"
              ref={(element) => {
                if (element) hosts.current.set(key, element);
                else hosts.current.delete(key);
              }}
            />
            {slot.def.description && (
              <p id={`${id}-${key}-description`} className="field-hint">
                {slot.def.description}
              </p>
            )}
            {slot.note && (
              <p id={`${id}-${key}-note`} className="field-hint">
                {t(slot.note)}
              </p>
            )}
            {unfit.has(key) && (
              <p id={`${id}-${key}-unfit`} className="field-hint">
                {t('app.customFields.unfit', { value: shown(unfit.get(key)) })}
              </p>
            )}
            {error && (
              <p id={`${id}-${key}-error`} className="field-error">
                {error}
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}
