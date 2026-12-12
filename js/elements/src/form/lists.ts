/**
 * The editors of values that are lists (M8 spec §2.1, §2.2): a multiple select, as checkboxes up to 10 options and as
 * chips with a picker past that, and a `principals` field, as named chips with a search. Both read an empty list as
 * no value (null), and keep a value of a shape they can't show until it's edited, so nothing is lost.
 */
import {
  type FieldDef,
  type FieldEditor,
  type FieldEditorContext,
  isProblem,
  type NamedPrincipal,
  type PrincipalKind,
  type PrincipalSource,
  principalKey,
} from '@open-scheduler/core';

/** Up to this many options, a multiple select is checkboxes; past it, chips and a picker. */
export const CHECKBOXES_UP_TO = 10;
/** The wait after the last keystroke before a search goes out. */
export const SEARCH_DELAY_MS = 250;
/** The fewest characters a search takes (the server's). */
export const SEARCH_FROM = 2;

type Listener = () => void;

function chip(document: Document, name: string, remove: (() => void) | undefined): HTMLLIElement {
  const item = document.createElement('li');
  item.className = 'osf-chip';
  const text = document.createElement('span');
  text.className = 'osf-chip-name';
  text.textContent = name;
  item.append(text);
  if (remove) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'osf-chip-remove';
    button.textContent = '×';
    button.setAttribute('aria-label', name);
    button.addEventListener('click', remove);
    item.append(button);
  }
  return item;
}

function strings(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((item) => typeof item === 'string') ? [...value] : undefined;
}

/** A multiple select's editor: its value is the chosen values in the options' order, then any others it was given. */
export function multiSelectEditor(field: FieldDef, context: FieldEditorContext, document: Document): FieldEditor {
  const options = field.options ?? [];
  const element = document.createElement('div');
  element.className = 'osf-multi';
  const listeners: Listener[] = [];
  let raw: unknown = null;
  let chosen: string[] = [];
  let edited = false;
  const changed = () => {
    edited = true;
    render();
    for (const listener of listeners) listener();
  };
  const ordered = () => [
    ...options.map((o) => o.value).filter((v) => chosen.includes(v)),
    ...chosen.filter((v) => !options.some((o) => o.value === v)),
  ];
  const label = (value: string) => options.find((o) => o.value === value)?.label ?? value;

  function render(): void {
    element.replaceChildren();
    if (options.length <= CHECKBOXES_UP_TO) {
      // A chosen value no option offers any more gets a ticked box after them, so it can be seen and unticked
      // (the final review's I4); once unticked it goes.
      const others = chosen.filter((v) => !options.some((o) => o.value === v));
      for (const option of [...options, ...others.map((value) => ({ value, label: value }))]) {
        const row = document.createElement('label');
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.value = option.value;
        box.checked = chosen.includes(option.value);
        box.disabled = context.readOnly;
        box.addEventListener('change', () => {
          chosen = box.checked ? [...chosen, option.value] : chosen.filter((v) => v !== option.value);
          changed();
        });
        row.append(box, document.createTextNode(` ${option.label}`));
        element.append(row);
      }
      return;
    }
    const list = document.createElement('ul');
    list.className = 'osf-chips';
    for (const value of chosen) {
      const remove = context.readOnly
        ? undefined
        : () => {
            chosen = chosen.filter((v) => v !== value);
            changed();
          };
      list.append(chip(document, label(value), remove));
    }
    element.append(list);
    if (context.readOnly) return;
    const add = document.createElement('select');
    add.className = 'osf-multi-add';
    for (const { value, label: text } of [
      { value: '', label: '' },
      ...options.filter((o) => !chosen.includes(o.value)),
    ]) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = text;
      add.append(option);
    }
    add.addEventListener('change', () => {
      if (add.value === '') return;
      chosen = [...chosen, add.value];
      changed();
    });
    element.append(add);
  }

  render();
  return {
    element,
    get value() {
      if (!edited && strings(raw) === undefined)
        return raw === undefined || (Array.isArray(raw) && raw.length === 0) ? null : raw;
      const value = options.length <= CHECKBOXES_UP_TO ? ordered() : chosen;
      return value.length === 0 ? null : value;
    },
    set value(value: unknown) {
      raw = value;
      edited = false;
      chosen = strings(value) ?? [];
      render();
    },
    focus: () => element.querySelector<HTMLElement>('input, select')?.focus(),
    onChange: (listener) => listeners.push(listener),
  };
}

type Entry = { kind: PrincipalKind; id: string };

function entries(value: unknown): Entry[] | undefined {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value)) return undefined;
  const found: Entry[] = [];
  for (const item of value) {
    const key = principalKey(item);
    if (key === null) return undefined;
    const { kind, id } = item as Entry;
    found.push({ kind, id });
  }
  return found;
}

const keyOf = (entry: Entry) => `${entry.kind}:${entry.id}`;

/**
 * A `principals` field's editor: a chip per user or group, named through `source` (an id the host doesn't know shows
 * as itself), and, when editable, a search from two characters on whose results add a chip. Without a source, or when
 * the host can't find people (`principals.unsupported`), it's read-only and says so.
 */
export function principalsEditor(
  context: FieldEditorContext,
  document: Document,
  source: PrincipalSource | undefined,
): FieldEditor {
  const element = document.createElement('div');
  element.className = 'osf-principals';
  const listeners: Listener[] = [];
  const names = new Map<string, string>();
  let raw: unknown = null;
  let chosen: Entry[] = [];
  let edited = false;
  let available = source !== undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let found: NamedPrincipal[] = [];
  let asked = 0;
  let failing = false;

  const list = document.createElement('ul');
  list.className = 'osf-chips';
  const search = document.createElement('input');
  search.type = 'search';
  search.className = 'osf-principals-search';
  search.placeholder = context.t('ui.form.principals_search');
  search.setAttribute('aria-label', context.t('ui.form.principals_search'));
  const results = document.createElement('ul');
  results.className = 'osf-principals-results';
  results.setAttribute('aria-label', context.t('ui.form.principals_results'));
  const note = document.createElement('p');
  note.className = 'osf-note';
  note.textContent = context.t('ui.form.principals_unavailable');
  const failed = document.createElement('p');
  failed.className = 'osf-note';
  failed.setAttribute('role', 'status');
  failed.textContent = context.t('ui.form.principals_failed');

  const editable = () => available && !context.readOnly;
  const unsupported = (error: unknown) => {
    const problem = error instanceof Error && 'problem' in error ? (error as { problem: unknown }).problem : error;
    return isProblem(problem) && problem.code === 'principals.unsupported';
  };

  function changed(): void {
    edited = true;
    render();
    for (const listener of listeners) listener();
  }

  function render(): void {
    list.replaceChildren(
      ...chosen.map((entry) => {
        const key = keyOf(entry);
        const remove = editable()
          ? () => {
              chosen = chosen.filter((other) => keyOf(other) !== key);
              changed();
            }
          : undefined;
        return chip(document, names.get(key) ?? entry.id, remove);
      }),
    );
    results.replaceChildren(
      ...(editable() ? found : [])
        .filter((principal) => !chosen.some((entry) => keyOf(entry) === `${principal.kind}:${principal.id}`))
        .map((principal) => {
          const item = document.createElement('li');
          const button = document.createElement('button');
          button.type = 'button';
          button.dataset.key = `${principal.kind}:${principal.id}`;
          button.textContent = principal.name;
          button.addEventListener('click', () => {
            names.set(`${principal.kind}:${principal.id}`, principal.name);
            chosen = [...chosen, { kind: principal.kind, id: principal.id }];
            found = [];
            search.value = '';
            changed();
          });
          item.append(button);
          return item;
        }),
    );
    // What stays isn't moved: the search box, taken out and put back, would lose the focus at every key.
    if (!list.parentNode) element.append(list);
    if (!editable()) for (const part of [search, results]) part.remove();
    else if (!search.parentNode) list.after(search, results);
    for (const [text, shown] of [
      [note, !available],
      [failed, available && failing],
    ] as const) {
      if (!shown) text.remove();
      else if (!text.parentNode) element.append(text);
    }
  }

  function name(): void {
    const unnamed = chosen.map(keyOf).filter((key) => !names.has(key));
    if (!source || !available || unnamed.length === 0) return;
    source.name(unnamed).then(
      (answer) => {
        for (const principal of answer) names.set(`${principal.kind}:${principal.id}`, principal.name);
        render();
      },
      (error) => {
        if (!unsupported(error)) return; // the ids show: no search has failed
        available = false;
        render();
      },
    );
  }

  search.addEventListener('input', () => {
    clearTimeout(timer);
    const query = search.value.trim();
    if (query.length < SEARCH_FROM || !source) {
      asked++; // an answer on its way is to a search given up
      found = [];
      failing = false;
      render();
      return;
    }
    timer = setTimeout(() => {
      const mine = ++asked;
      source.search(query, ['user', 'group']).then(
        (answer) => {
          if (mine !== asked) return; // a later search is on its way
          found = answer;
          failing = false;
          render();
        },
        (error) => {
          if (mine !== asked) return;
          if (unsupported(error)) available = false;
          else failing = true; // a refusal (403) or no network: say so, not "no one found"
          render();
        },
      );
    }, SEARCH_DELAY_MS);
  });

  render();
  return {
    element,
    get value() {
      if (!edited && entries(raw) === undefined) return raw;
      const value = chosen.map((entry) => ({ kind: entry.kind, id: entry.id }));
      return value.length === 0 ? null : value;
    },
    set value(value: unknown) {
      raw = value;
      edited = false;
      chosen = entries(value) ?? [];
      render();
      name();
    },
    focus: () => (editable() ? search : element).focus(),
    onChange: (listener) => listeners.push(listener),
    destroy: () => clearTimeout(timer),
  };
}
