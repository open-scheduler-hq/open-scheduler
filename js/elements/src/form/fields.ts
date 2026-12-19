/**
 * The booking form's field editors (M5 spec §5): the last editor a UI plugin registered for a field's type, else the
 * built-in one for a core type, else the fallback, a JSON text field. Building one never throws, and reading one never
 * loses a value: an editor that fails while it's built is replaced by the fallback; one whose value can't be read gives
 * way to the fallback at its place, with the value it started with, so the user sees their edit didn't take; and the
 * registry logs it once (M4 spec §10.2).
 */
import {
  editorFor,
  type FieldDef,
  type FieldEditor,
  type FieldEditorContext,
  type FieldEditorContribution,
  fallbackText,
  fallbackValue,
  type PrincipalSource,
  type Registry,
  type ServerPlugins,
} from '@open-scheduler/core';
import { type ImageFiles, imageEditor } from './image-editor';
import { multiSelectEditor, principalsEditor } from './lists';

/** The types every server has (M4 spec §7); any other type is a server plugin's. */
export const CORE_TYPES = ['text', 'number', 'boolean', 'date', 'select', 'principals', 'image', 'resource'] as const;
export type CoreType = (typeof CORE_TYPES)[number];

export type BuiltinEditor = (field: FieldDef, context: FieldEditorContext, document: Document) => FieldEditor;

export interface FieldOptions {
  readonly registry: Registry;
  /** The server's plugins; undefined when they couldn't be read, so no type is taken as unavailable. */
  readonly serverPlugins: ServerPlugins | undefined;
  /** The field's value as the form opened: the stored one, or the draft's. */
  readonly initial: unknown;
  readonly context: FieldEditorContext;
  readonly document: Document;
  /** Built-in editors to use instead of these, e.g. the form's date editor on Bryntum's `DateField`. */
  readonly builtins?: Partial<Record<CoreType, BuiltinEditor>>;
  /**
   * Where a `principals` field's editor finds and names users and groups (`principalSource(client)`); without one,
   * the field shows ids, read-only (M8 spec §2.1).
   */
  readonly principals?: PrincipalSource;
  /** How an `image` field's editor shows and uploads pictures (M8 spec §6.1); without it, the picture is read-only. */
  readonly files?: ImageFiles;
  /** The resources a `resource` field's editor offers (M10 spec §3.4); without them, the stored id, read-only. */
  readonly resources?: readonly ResourceChoice[];
}

/** A resource as a `resource` field's editor offers it. */
export interface ResourceChoice {
  readonly id: string;
  readonly name: string;
  readonly resource_type_id: string;
}

/** A field's editor in the form. */
export interface FieldSlot {
  readonly def: FieldDef;
  /**
   * The editor: its `element` is the fallback's once a plugin's editor gave way to it (`read`), at the same place and
   * with the same attributes; listeners given to `onChange` hear either.
   */
  readonly editor: FieldEditor;
  readonly source: 'core' | 'registry' | 'fallback';
  /**
   * A note to show under the field, as a text code: the editor isn't installed, its value couldn't be read, or the
   * type's plugin is off.
   */
  readonly note: 'ui.form.editor_missing' | 'ui.form.editor_failed' | 'ui.form.field_unavailable' | undefined;
  /**
   * The editor's value. When a plugin's editor can't say it, the value it started with, and the fallback takes the
   * editor's place.
   */
  read(): unknown;
  destroy(): void;
}

function isCore(type: string): type is CoreType {
  return (CORE_TYPES as readonly string[]).includes(type);
}

/** An editor around one native control. */
function control<E extends HTMLInputElement | HTMLSelectElement>(
  element: E,
  event: 'input' | 'change',
  read: () => unknown,
  write: (value: unknown) => void,
  readOnly: boolean,
): FieldEditor {
  element.disabled = readOnly;
  return {
    element,
    get value() {
      return read();
    },
    set value(value: unknown) {
      write(value);
    },
    focus: () => element.focus(),
    onChange: (listener) => element.addEventListener(event, listener),
  };
}

function input(document: Document, type: string): HTMLInputElement {
  const element = document.createElement('input');
  element.type = type;
  return element;
}

let answers = 0;

/**
 * A required yes or no: two radio buttons, neither picked until the user answers, so "required" means "must be
 * answered" and No is an answer. Without one its value is null. The form names the group and says it's required.
 */
function yesNoEditor(context: FieldEditorContext, document: Document): FieldEditor {
  const element = document.createElement('div');
  element.className = 'osf-answers';
  element.setAttribute('role', 'radiogroup');
  // The arrow keys move between radios of one name: each field's own.
  const name = `osf-answer-${++answers}`;
  const radio = (code: string): HTMLInputElement => {
    const button = input(document, 'radio');
    button.name = name;
    button.disabled = context.readOnly;
    const label = document.createElement('label');
    label.append(button, ` ${context.t(code)} `);
    element.append(label);
    return button;
  };
  const yes = radio('ui.form.yes');
  const no = radio('ui.form.no');
  return {
    element,
    get value() {
      return yes.checked ? true : no.checked ? false : null;
    },
    set value(value: unknown) {
      yes.checked = value === true;
      no.checked = value === false;
    },
    focus: () => (no.checked ? no : yes).focus(),
    onChange: (listener) => element.addEventListener('change', listener),
  };
}

const BUILTINS: Record<CoreType, BuiltinEditor> = {
  text: (_, context, document) => {
    const element = input(document, 'text');
    return control(
      element,
      'input',
      () => (element.value === '' ? null : element.value),
      (value) => {
        element.value = value === null || value === undefined ? '' : String(value);
      },
      context.readOnly,
    );
  },
  number: (_, context, document) => {
    const element = input(document, 'number');
    element.step = 'any';
    return control(
      element,
      'input',
      () =>
        element.value === '' ? null : Number.isFinite(element.valueAsNumber) ? element.valueAsNumber : element.value,
      (value) => {
        element.value = typeof value === 'number' ? String(value) : '';
      },
      context.readOnly,
    );
  },
  boolean: (field, context, document) => {
    if (field.required) return yesNoEditor(context, document);
    const element = input(document, 'checkbox');
    return control(
      element,
      'change',
      () => element.checked,
      (value) => {
        element.checked = value === true;
      },
      context.readOnly,
    );
  },
  date: (_, context, document) => {
    const element = input(document, 'date');
    return control(
      element,
      'input',
      () => (element.value === '' ? null : element.value),
      (value) => {
        element.value = typeof value === 'string' ? value : '';
      },
      context.readOnly,
    );
  },
  // a principals field's editor needs the form's source, which `buildField` gives it
  principals: (_, context, document) => principalsEditor(context, document, undefined),
  // likewise, an image field's editor needs the form's files, which `buildField` gives it
  image: (_, context, document) => imageEditor(context, document, undefined),
  // a resource field's editor needs the form's resources, which `buildField` gives it; without them, the id, read-only
  resource: (_, _context, document) => {
    const element = input(document, 'text');
    return control(
      element,
      'input',
      () => (element.value === '' ? null : element.value),
      (value) => {
        element.value = typeof value === 'string' ? value : '';
      },
      true,
    );
  },
  select: (field, context, document) => {
    const element = document.createElement('select');
    for (const { value, label } of [{ value: '', label: '' }, ...(field.options ?? [])]) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      element.append(option);
    }
    return control(
      element,
      'change',
      () => (element.value === '' ? null : element.value),
      (value) => {
        element.value = typeof value === 'string' ? value : '';
      },
      context.readOnly,
    );
  },
};

/**
 * A `resource` field's editor (M10 spec §3.4): the resources of the field's types (any type when it lists none), and an
 * empty choice; a stored resource the list doesn't hold is kept as a choice by its id.
 */
function resourceEditor(
  field: FieldDef,
  context: FieldEditorContext,
  document: Document,
  resources: readonly ResourceChoice[],
): FieldEditor {
  const types = new Set(field.resource_type_ids ?? []);
  const element = document.createElement('select');
  const add = (value: string, label: string) => {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    element.append(option);
  };
  add('', '');
  for (const resource of resources) {
    if (types.size === 0 || types.has(resource.resource_type_id)) add(resource.id, resource.name);
  }
  return control(
    element,
    'change',
    () => (element.value === '' ? null : element.value),
    (value) => {
      const id = typeof value === 'string' ? value : '';
      if (id !== '' && ![...element.options].some((option) => option.value === id)) add(id, id);
      element.value = id;
    },
    context.readOnly,
  );
}

/** The fallback (spec §5.2): the value as JSON; unchanged text sends the value it started with. */
function fallback(initial: unknown, context: FieldEditorContext, document: Document): FieldEditor {
  const element = input(document, 'text');
  const startText = fallbackText(initial);
  element.value = startText;
  element.spellcheck = false;
  return control(
    element,
    'input',
    () => fallbackValue(element.value, initial, startText),
    (value) => {
      element.value = fallbackText(value);
    },
    context.readOnly,
  );
}

/** Builds the editor of one field; never throws. */
export function buildField(def: FieldDef, options: FieldOptions): FieldSlot {
  const { registry, serverPlugins, initial, document } = options;
  const unavailable = !isCore(def.type) && serverPlugins !== undefined && !serverPlugins.fieldTypes.has(def.type);
  const context: FieldEditorContext = unavailable ? { ...options.context, readOnly: true } : options.context;
  let editor: FieldEditor | undefined;
  let source: FieldSlot['source'] = 'fallback';
  let contribution: FieldEditorContribution | undefined;
  const wanted = editorFor(registry, def.type, serverPlugins?.names);
  if (wanted) {
    editor = registry.attempt(wanted, () => {
      const built = wanted.create(def, context);
      if (initial !== undefined) built.value = initial;
      return built;
    });
    if (editor) {
      source = 'registry';
      contribution = wanted;
    }
  }
  if (!editor && isCore(def.type)) {
    const build: BuiltinEditor =
      def.type === 'select' && def.multiple === true
        ? multiSelectEditor
        : def.type === 'principals' && !options.builtins?.principals
          ? (_, context, document) => principalsEditor(context, document, options.principals)
          : def.type === 'image' && !options.builtins?.image
            ? (_, context, document) => imageEditor(context, document, options.files)
            : def.type === 'resource' && options.resources && !options.builtins?.resource
              ? (field, context, document) => resourceEditor(field, context, document, options.resources ?? [])
              : (options.builtins?.[def.type] ?? BUILTINS[def.type]);
    editor = build(def, context, document);
    if (initial !== undefined) editor.value = initial;
    source = 'core';
  }
  if (!editor) editor = fallback(initial, context, document);
  let current: FieldEditor = editor;
  let note: FieldSlot['note'] = unavailable
    ? 'ui.form.field_unavailable'
    : source === 'fallback'
      ? 'ui.form.editor_missing'
      : undefined;
  const listeners = new Set<() => void>();
  const heard = () => {
    for (const listener of [...listeners]) listener();
  };
  const plugin = contribution;
  if (plugin) registry.attempt(plugin, () => current.onChange(heard));
  else current.onChange(heard);

  /** A plugin's editor whose value can't be read: the fallback takes its place and focus, from the value it started with. */
  const giveWay = (broken: FieldEditor, from: FieldEditorContribution): void => {
    const replacement = fallback(initial, context, document);
    for (const name of ['aria-labelledby', 'aria-describedby', 'aria-required']) {
      const value = broken.element.getAttribute(name);
      if (value !== null) replacement.element.setAttribute(name, value);
    }
    // The editor may have had the focus, the key that broke it just typed: the fallback takes it over.
    const focused = (broken.element.getRootNode() as Document | ShadowRoot).activeElement;
    const had = focused != null && broken.element.contains(focused);
    broken.element.replaceWith(replacement.element);
    if (had) replacement.focus();
    registry.attempt(from, () => broken.destroy?.());
    replacement.onChange(heard);
    current = replacement;
    contribution = undefined;
    source = 'fallback';
    note = 'ui.form.editor_failed';
  };

  const shown: FieldEditor = {
    get element() {
      return current.element;
    },
    get value() {
      return current.value;
    },
    set value(value: unknown) {
      current.value = value;
    },
    focus: () => current.focus(),
    onChange: (listener) => listeners.add(listener),
    destroy: () => current.destroy?.(),
  };
  return {
    def,
    editor: shown,
    get source() {
      return source;
    },
    get note() {
      return note;
    },
    read: () => {
      const from = contribution;
      if (!from) return current.value;
      const broken = current;
      const read = registry.attempt(from, () => ({ value: broken.value }));
      if (read) return read.value;
      giveWay(broken, from);
      return initial;
    },
    destroy: () => {
      const from = contribution;
      if (from) registry.attempt(from, () => current.destroy?.());
      else current.destroy?.();
    },
  };
}
