/**
 * Custom field values (part H1 plan, Task 1, decision 7): one editor per definition, built with the booking form's
 * `buildField` (`@open-scheduler/elements/fields`): a plugin's editor from the registry, else the core type's, else
 * the JSON fallback. Each is labelled as `<os-booking-form>` labels them, with its description and note
 * (`ui.form.editor_missing`, `ui.form.field_unavailable`) and its error from the surrounding `Form`
 * (`<name>.<key>`), which marks it invalid so the form focuses it. Nothing is built until the server's plugins are
 * read (a type's plugin may be off); a type whose plugin is off is read-only and reads its value back unchanged.
 * Changing the definitions builds the editors again, keeping the values of the keys both have.
 */
import type { FieldDef } from '@open-scheduler/core';
import { buildField, type FieldSlot } from '@open-scheduler/elements/fields';
import { type Ref, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { useParams } from 'react-router';
import { useI18n } from '../i18n/provider';
import { usePlugins } from '../plugins/load';
import { useFormState } from '../ui/form';

export interface CustomFieldsHandle {
  /** Each field's value by key; fields without a value (an empty editor reads null) are left out. */
  read(): Record<string, unknown>;
  /** Whether a value differs from the one it started with (an unset boolean counts as false). */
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

function same(def: FieldDef, before: unknown, after: unknown): boolean {
  const start = def.type === 'boolean' && (before === undefined || before === null) ? false : before;
  const now = def.type === 'boolean' && (after === undefined || after === null) ? false : after;
  return stable(start ?? null) === stable(now ?? null);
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
  const { errors } = useFormState();
  const id = useId();
  const slots = useRef<Map<string, FieldSlot>>(new Map());
  const hosts = useRef<Map<string, HTMLDivElement>>(new Map());
  const stored = useRef(props.values);
  stored.current = props.values;
  const [built, setBuilt] = useState<readonly FieldSlot[]>([]);
  const usable = ready || failed;
  const defsKey = stable(props.defs);
  const readOnly = props.readOnly ?? false;

  // biome-ignore lint/correctness/useExhaustiveDependencies: the definitions by value (`defsKey`), not by identity.
  useLayoutEffect(() => {
    if (!usable) return;
    const values: Record<string, unknown> = { ...stored.current };
    for (const [key, slot] of slots.current) values[key] = slot.read(); // what was typed survives a rebuild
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
        }),
      );
    }
    slots.current = next;
    setBuilt([...next.values()]);
  }, [usable, defsKey, registry, server, translator, tag, readOnly]);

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
        for (const [key, slot] of slots.current) {
          const value = slot.read();
          if (value !== undefined && value !== null) values[key] = value; // an empty editor holds no value
        }
        return values;
      },
      changed() {
        return [...slots.current.values()].some((slot) => !same(slot.def, stored.current[slot.def.key], slot.read()));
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
