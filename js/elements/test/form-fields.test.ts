// @vitest-environment happy-dom
/**
 * The form's field editors (M5 spec §5): the built-in ones for the core types, a plugin's from the registry, and the
 * fallback, which never loses a value. Bryntum isn't involved: the element brings its own date editor.
 */
import {
  createRegistry,
  createTranslator,
  type FieldDef,
  type FieldEditorContribution,
  NO_SERVER_PLUGINS,
  type ServerPlugins,
} from '@open-scheduler/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildField, type FieldOptions } from '../src/form/fields';

const translator = createTranslator('en');

function options(extra: Partial<FieldOptions> = {}): FieldOptions {
  return {
    registry: createRegistry(),
    serverPlugins: NO_SERVER_PLUGINS,
    initial: undefined,
    context: { locale: 'en', translator, t: (code, params) => translator.t(code, params), readOnly: false },
    document,
    ...extra,
  };
}

function def(type: string, extra: Partial<FieldDef> = {}): FieldDef {
  return { key: 'k', label: 'K', type, ...extra };
}

function typeInto(input: HTMLInputElement, text: string): void {
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

const DEMO: ServerPlugins = { names: new Set(['demo']), fieldTypes: new Set(['demo.ticket']), messages: {} };

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the built-in editors', () => {
  it('edits text, and an empty text is no value', () => {
    const slot = buildField(def('text'), options({ initial: 'APO-7' }));
    const input = slot.editor.element as HTMLInputElement;
    expect([slot.source, input.type, slot.read()]).toEqual(['core', 'text', 'APO-7']);
    let changes = 0;
    slot.editor.onChange(() => changes++);
    typeInto(input, '');
    expect([slot.read(), changes]).toEqual([null, 1]);
  });

  it('edits numbers', () => {
    const slot = buildField(def('number'), options({ initial: 3 }));
    const input = slot.editor.element as HTMLInputElement;
    expect([input.type, input.value, slot.read()]).toEqual(['number', '3', 3]);
    typeInto(input, '2.5');
    expect(slot.read()).toBe(2.5);
    typeInto(input, '');
    expect(slot.read()).toBeNull();
  });

  it('edits a yes or no with a checkbox', () => {
    const slot = buildField(def('boolean'), options({ initial: true }));
    const input = slot.editor.element as HTMLInputElement;
    expect([input.type, input.checked, slot.read()]).toEqual(['checkbox', true, true]);
    input.checked = false;
    input.dispatchEvent(new Event('change'));
    expect(slot.read()).toBe(false);
  });

  describe('a required yes or no', () => {
    const radios = (element: HTMLElement) => [...element.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    const required = (initial: unknown, extra: Partial<FieldOptions> = {}) =>
      buildField(def('boolean', { required: true }), options({ initial, ...extra }));

    it('asks with two radio buttons, neither picked until the user answers', () => {
      for (const initial of [undefined, null]) {
        const slot = required(initial);
        const group = slot.editor.element;
        expect([slot.source, group.getAttribute('role'), slot.read()]).toEqual(['core', 'radiogroup', null]);
        expect([...group.querySelectorAll('label')].map((label) => label.textContent?.trim())).toEqual(['Yes', 'No']);
        expect(radios(group).map((radio) => radio.checked)).toEqual([false, false]);
      }
    });

    it('takes No as an answer, and shows a stored one as picked', () => {
      const slot = required(undefined);
      const [yes, no] = radios(slot.editor.element) as [HTMLInputElement, HTMLInputElement];
      let changes = 0;
      slot.editor.onChange(() => changes++);
      document.body.append(slot.editor.element); // a click changes a radio on a page
      no.click();
      expect([slot.read(), yes.checked, no.checked, changes]).toEqual([false, false, true, 1]);
      yes.click();
      expect([slot.read(), yes.checked, no.checked, changes]).toEqual([true, true, false, 2]);
      document.body.replaceChildren();
      expect(radios(required(false).editor.element).map((radio) => radio.checked)).toEqual([false, true]);
      expect(radios(required(true).editor.element).map((radio) => radio.checked)).toEqual([true, false]);
    });

    it('is one group for the keyboard, apart from the other fields’, and takes the focus', () => {
      const first = required(undefined);
      const second = required(false);
      const names = [first, second].map((slot) => new Set(radios(slot.editor.element).map((radio) => radio.name)));
      expect(names.map((group) => group.size)).toEqual([1, 1]);
      expect([...(names[0] ?? [])][0]).not.toBe([...(names[1] ?? [])][0]);
      document.body.append(first.editor.element, second.editor.element);
      first.editor.focus();
      expect(document.activeElement).toBe(radios(first.editor.element)[0]);
      second.editor.focus();
      expect(document.activeElement).toBe(radios(second.editor.element)[1]);
      document.body.replaceChildren();
    });

    it('answers in German, and can’t be changed in a read-only form', () => {
      const german = createTranslator('de');
      const slot = required(true, {
        context: { locale: 'de', translator: german, t: (code, params) => german.t(code, params), readOnly: true },
      });
      expect(slot.editor.element.textContent?.replace(/\s+/g, ' ').trim()).toBe('Ja Nein');
      expect(radios(slot.editor.element).map((radio) => radio.disabled)).toEqual([true, true]);
    });
  });

  it('edits a date as YYYY-MM-DD, unless the form brings its own date editor', () => {
    const slot = buildField(def('date'), options({ initial: '2027-01-18' }));
    expect([(slot.editor.element as HTMLInputElement).type, slot.read()]).toEqual(['date', '2027-01-18']);
    const element = document.createElement('div');
    const own = buildField(
      def('date'),
      options({
        builtins: { date: () => ({ element, value: 'mine', focus: () => undefined, onChange: () => undefined }) },
      }),
    );
    expect([own.editor.element, own.read()]).toEqual([element, 'mine']);
  });

  it('lists a select’s options in order, after an empty choice', () => {
    const options_ = [
      { value: 'b', label: 'Bravo' },
      { value: 'a', label: 'Alpha' },
    ];
    const slot = buildField(def('select', { options: options_ }), options({ initial: 'a' }));
    const select = slot.editor.element as HTMLSelectElement;
    expect([...select.options].map((option) => [option.value, option.textContent])).toEqual([
      ['', ''],
      ['b', 'Bravo'],
      ['a', 'Alpha'],
    ]);
    expect(slot.read()).toBe('a');
    select.value = '';
    expect(slot.read()).toBeNull();
  });

  it('shows read-only when the form is', () => {
    const slot = buildField(def('text'), options({ context: { ...options().context, readOnly: true } }));
    expect((slot.editor.element as HTMLInputElement).disabled).toBe(true);
  });
});

describe('a plugin’s editor', () => {
  function ticketEditor(create: FieldEditorContribution['create']): FieldEditorContribution {
    return { id: 'ticket', plugin: 'demo', type: 'demo.ticket', create };
  }

  it('is used for its type, with the field and the context', () => {
    const registry = createRegistry();
    const element = document.createElement('input');
    const create = vi.fn(() => ({ element, value: 'APO-7', focus: () => undefined, onChange: () => undefined }));
    registry.add('fieldEditors', ticketEditor(create));
    const slot = buildField(def('demo.ticket'), options({ registry, serverPlugins: DEMO }));
    expect([slot.source, slot.editor.element, slot.read(), slot.note]).toEqual([
      'registry',
      element,
      'APO-7',
      undefined,
    ]);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'demo.ticket' }),
      expect.objectContaining({ locale: 'en' }),
    );
  });

  it('falls back to the JSON editor when it throws while it’s built, and says so once', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const registry = createRegistry();
    registry.add(
      'fieldEditors',
      ticketEditor(() => {
        throw new Error('broken');
      }),
    );
    const slot = buildField(def('demo.ticket'), options({ registry, serverPlugins: DEMO, initial: { id: 7 } }));
    expect([slot.source, slot.note, slot.read()]).toEqual(['fallback', 'ui.form.editor_missing', { id: 7 }]);
    buildField(def('demo.ticket'), options({ registry, serverPlugins: DEMO }));
    expect(error).toHaveBeenCalledTimes(1);
  });

  it('gives way to the JSON editor, at its place, with the value it started with, when its value can’t be read', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const registry = createRegistry();
    const broken = document.createElement('input');
    let changed: (() => void) | undefined;
    registry.add(
      'fieldEditors',
      ticketEditor(() => ({
        element: broken,
        get value(): unknown {
          throw new Error('broken');
        },
        set value(_: unknown) {},
        focus: () => undefined,
        onChange: (listener) => {
          changed = listener;
        },
      })),
    );
    const slot = buildField(def('demo.ticket'), options({ registry, serverPlugins: DEMO, initial: 'APO-7' }));
    const row = document.createElement('div');
    row.append(slot.editor.element);
    slot.editor.element.setAttribute('aria-labelledby', 'caption');
    const heard = vi.fn();
    slot.editor.onChange(heard);
    changed?.(); // the user edits the plugin's editor, whose value then can't be read
    expect(heard).toHaveBeenCalledTimes(1);
    // Its edit can't be saved: the fallback shows instead, so the stored value isn't sent back without a word.
    expect([slot.read(), slot.read()]).toEqual(['APO-7', 'APO-7']);
    expect([slot.source, slot.note]).toEqual(['fallback', 'ui.form.editor_failed']);
    const input = slot.editor.element as HTMLInputElement;
    expect([input === broken, broken.isConnected, row.firstElementChild === input]).toEqual([false, false, true]);
    expect([input.value, input.getAttribute('aria-labelledby')]).toEqual(['"APO-7"', 'caption']);
    typeInto(input, 'APO-8');
    expect(heard).toHaveBeenCalledTimes(2);
    expect(slot.read()).toBe('APO-8');
    expect(error).toHaveBeenCalledTimes(1);
  });

  it('gives the fallback the focus its editor had, in the form’s shadow root too, and takes no one else’s', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const host = document.createElement('div');
    document.body.append(host);
    const root = host.attachShadow({ mode: 'open' });
    for (const inside of [true, false]) {
      const registry = createRegistry();
      const element = document.createElement('div');
      const typed = document.createElement('input');
      element.append(typed);
      registry.add(
        'fieldEditors',
        ticketEditor(() => ({
          element,
          get value(): unknown {
            throw new Error('broken');
          },
          set value(_: unknown) {},
          focus: () => undefined,
          onChange: () => undefined,
        })),
      );
      const slot = buildField(def('demo.ticket'), options({ registry, serverPlugins: DEMO, initial: 'APO-7' }));
      const other = document.createElement('input');
      root.replaceChildren(slot.editor.element, other);
      (inside ? typed : other).focus();
      slot.read();
      expect(slot.source).toBe('fallback');
      expect(root.activeElement).toBe(inside ? slot.editor.element : other);
    }
    host.remove();
  });
});

describe('the fallback', () => {
  it('shows the value as JSON and sends it back unchanged until the text changes', () => {
    const stored = { id: 7 };
    const slot = buildField(def('demo.ticket'), options({ serverPlugins: DEMO, initial: stored }));
    const input = slot.editor.element as HTMLInputElement;
    expect([slot.source, input.value, slot.read()]).toEqual(['fallback', '{"id":7}', stored]);
    typeInto(input, 'APO-8');
    expect(slot.read()).toBe('APO-8');
    typeInto(input, '{"id": 8}');
    expect(slot.read()).toEqual({ id: 8 });
  });

  it('is read-only with a note when the type’s server plugin is off', () => {
    const slot = buildField(def('demo.ticket'), options({ initial: 'APO-7' }));
    expect([slot.note, (slot.editor.element as HTMLInputElement).disabled, slot.read()]).toEqual([
      'ui.form.field_unavailable',
      true,
      'APO-7',
    ]);
  });

  it('doesn’t mark a type unavailable when the server’s plugins couldn’t be read', () => {
    const slot = buildField(def('demo.ticket'), options({ serverPlugins: undefined }));
    expect([slot.note, (slot.editor.element as HTMLInputElement).disabled]).toEqual(['ui.form.editor_missing', false]);
  });
});
