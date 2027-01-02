/**
 * What the reader types into a cell, which others' changes must not take away (M12 spec §5.3). Bryntum draws rows anew
 * under an open editor: it then selects all of its text, and loses it where rows come, go or move. An editor that is
 * just opening or closing would even leave a row half drawn. So rows change only while no editor is there (`around`).
 * Where the row itself goes, or the whole chart for another one, what was typed is asked for first, as when the reader
 * goes elsewhere. Nothing typed goes without a word: `lost` hears what nobody can be asked for.
 */
import type { Gantt, TaskModel } from '@bryntum/gantt-community';
import { within } from './queue';

/** Bryntum's ways into an editor and out of it: none is over when it returns. */
const STEPS = [
  'startEditing',
  'finishEditing',
  'finishAndEditNextCell',
  'finishAndEditPrevCell',
  'finishAndEditNextRow',
  'finishAndEditPrevRow',
] as const;
type Step = (typeof STEPS)[number];

/** How long an editor may take to open or close. */
const SETTLE_MS = 500;
/** How long a change of rows holds up the next one: less than the queue waits before it repairs them (`queue.ts`). */
const TURN_MS = 4000;
/** Who types on after their row went stops for so long, or does something else, before a key means another row. */
const PAUSE_MS = 1000;
/** Keys that do nothing by themselves. */
const WITH_OTHERS: readonly string[] = ['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock', 'Dead', 'Process'];

interface CellEdit extends Record<Step, (...given: unknown[]) => unknown> {
  onGridRefreshed: () => void;
  onStoreUpdate: () => void;
  cancelEditing: (silent?: boolean) => unknown;
  editorContext?: {
    record?: TaskModel;
    columnId?: string;
    column?: { id: string };
    editor?: CellEditor;
  } | null;
}

interface CellEditor {
  isValid: boolean;
  inputField: { value: unknown };
  oldValue?: unknown;
}

/** What was in an editor that had to go at once. */
export interface Left {
  id: string;
  columnId: string;
  value: unknown;
  /** As it was typed. */
  text: string;
  /** Whether its column takes it. */
  valid: boolean;
}

/** What is in an input of an open editor. */
interface Typed {
  value: string;
  caret: [number, number] | undefined;
  focused: boolean;
}

export class Typing {
  readonly #gantt: Gantt;
  readonly #edit: CellEdit;
  /** Steps of Bryntum's that aren't over yet. */
  readonly #steps = new Set<Promise<unknown>>();
  /** Resolves when the next change of rows may begin. */
  #turn: Promise<unknown> = Promise.resolve();
  /** While rows change: resolves once they're there. */
  #changing: Promise<void> | undefined;
  /** The cell to type into once they are: whose editor is away for that, or that somebody began to type into since. */
  #wanted: { record: TaskModel; columnId: string; typed?: Typed[]; lost?: string } | undefined;
  /** The keys pressed meanwhile, in their order. */
  #held: KeyboardEvent[] | undefined;
  /** The one of them that is pressed again now. */
  #playing: KeyboardEvent | undefined;
  /** The key that opened an editor, until it's written there. */
  #opening: KeyboardEvent | undefined;
  /** After the cell that was typed into went: until then what is typed on is meant for it, and not for another one. */
  #astray = 0;
  /** The editors that what is in them was asked for of, by their contexts: Bryntum makes one for each opening. */
  readonly #asked = new WeakSet<object>();
  readonly #lost: ((id: string, columnId: string, text: string) => void) | undefined;

  /** `lost` hears what was typed and goes nowhere: its column doesn't take it, or the cell can't be typed into now. */
  constructor(gantt: Gantt, lost?: (id: string, columnId: string, text: string) => void) {
    this.#gantt = gantt;
    this.#lost = lost;
    this.#edit = gantt.features.cellEdit as unknown as CellEdit;
    const refresh = this.#edit.onGridRefreshed;
    this.#edit.onGridRefreshed = () => {
      const input = this.#input();
      const caret = input && caretOf(input);
      refresh.call(this.#edit);
      if (input && caret && input === this.#active()) input.setSelectionRange(...caret);
    };
    // Bryntum writes what was typed to its record, where nobody reads it (`Chart`), and says so a little later: by then
    // the same cell may be typed into again, and would get the old text back.
    this.#edit.onStoreUpdate = () => {};
    for (const name of STEPS) this.#watch(name);
    gantt.element.addEventListener('keydown', (event) => this.#hold(event), true);
    gantt.element.addEventListener('pointerdown', () => (this.#astray = 0), true);
    gantt.element.addEventListener('beforeinput', (event) => this.#enter(event), true);
    gantt.element.addEventListener('focusout', ({ relatedTarget }) => void this.#left(relatedTarget), true);
  }

  /**
   * Opens a cell's editor, with `key` if it was opened by typing. Returns whether it took the key: while rows change,
   * the editor opens once they're there, with what was typed since. Else the key goes on into the editor by itself.
   * Not by the chart's `startEditing`: that is Bryntum's own, copied there before `#watch`.
   */
  edit(record: TaskModel, columnId: string, key?: KeyboardEvent): boolean {
    if (this.#changing) {
      this.#wanted = { record, columnId };
      this.#held = key ? [key] : [];
      return true;
    }
    this.#opening = key;
    void this.#edit.startEditing({ record, columnId });
    return false;
  }

  /** The letter an editor is opened by was pressed on the cell, so the editor is asked now: a number's takes none. */
  #enter(event: InputEvent): void {
    const [key, input] = [this.#opening, this.#input()];
    this.#opening = undefined;
    if (key && input && event.data === key.key && !this.#press(key, input, false)) event.preventDefault();
  }

  /** What is typed into the open editor, in all of its inputs: a moment has a day and a time. */
  get text(): string {
    return this.#inputs()
      .map(({ value }) => value.trim())
      .filter(Boolean)
      .join(' ');
  }

  /** Whether an editor has the keyboard, or is about to have it again. */
  get open(): boolean {
    return (this.#held !== undefined && !this.#playing) || this.#input() !== undefined;
  }

  /**
   * Bryntum keeps an editor with something impossible in it, pulls the keyboard back once, and after that leaves it
   * open for good. Enter keeps it here too, to be corrected; whoever goes elsewhere gets the old value back, and hears
   * that what they typed isn't saved.
   */
  async #left(to: EventTarget | null): Promise<void> {
    const gone = (at: Element | null) => !at?.closest('.b-editor, .b-float-root'); // a date's picker is in the latter
    const { editor, record } = this.#edit.editorContext ?? {};
    if (!editor || this.#held || this.#changing || !document.hasFocus() || !gone(to as Element | null)) return;
    const [text, at] = [this.text, this.#columnId];
    if (editor.isValid) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await this.#settled();
      if (this.#edit.editorContext?.editor !== editor || this.#held || this.#changing || !gone(this.#active())) return;
    }
    if (this.#gantt.isDestroyed) return;
    if (!editor.isValid && text !== '' && record && at !== undefined) this.#lost?.(String(record.id), at, text);
    await this.#edit.cancelEditing(true);
  }

  /**
   * Ends the open editor as going elsewhere does, for a chart that is about to be made anew. Returns its column, and
   * whether something was typed: what is typed on then is meant for it, and for no cell of the new chart (`stray`).
   */
  async finish(): Promise<{ columnId: string; typed: boolean } | undefined> {
    await this.#settled();
    const { record, editor } = this.#edit.editorContext ?? {};
    const at = this.#columnId;
    if (!record || !editor || at === undefined) return undefined;
    const typed = isChanged(editor);
    this.#held = [];
    try {
      await this.#finish(String(record.id), at);
      if (this.#edit.editorContext) await this.#edit.cancelEditing(true);
    } finally {
      this.#held = undefined;
      if (typed) this.stray();
    }
    return { columnId: at, typed };
  }

  /** Closes the open editor and gives what was typed into it: where the chart goes at once, Bryntum's way is too long. */
  take(): Left | undefined {
    const { record, editor } = this.#edit.editorContext ?? {};
    const columnId = this.#columnId;
    if (!record || !editor || columnId === undefined) return undefined;
    const left = { id: String(record.id), columnId, text: this.text, valid: editor.isValid };
    const { value } = editor.inputField;
    const typed = isChanged(editor) && this.asks(this.#edit.editorContext as object);
    void this.#edit.cancelEditing(true);
    return typed ? { ...left, value } : undefined;
  }

  /**
   * Whether what is in an editor is still to be asked for, and from now on it isn't. Two may end the same one: Bryntum,
   * which takes some steps after an Enter, and a host that takes the chart away before or while it hears the question.
   */
  asks(context: object): boolean {
    const first = !this.#asked.has(context);
    this.#asked.add(context);
    return first;
  }

  /** What is typed for a while now was meant for an editor that is gone. */
  stray(): void {
    this.#astray = performance.now() + PAUSE_MS;
  }

  get #columnId(): string | undefined {
    const { columnId, column } = this.#edit.editorContext ?? {};
    return columnId ?? column?.id;
  }

  /**
   * Changes rows while no editor is open, one change after the other. Then the editor that was is back with the same in
   * it, and the keys pressed meanwhile do what they'd have done. Returns whether there was one. If it was in one of the
   * rows that go with this change (`goes`), it's finished before, and the keys are for nobody.
   */
  around(change: () => Promise<void>, goes: (id: string) => boolean = () => false): Promise<boolean> {
    const mine = this.#turn.then(() => this.#around(change, goes));
    this.#turn = this.#turn.then(() => within(TURN_MS, mine)).catch(() => undefined); // its caller hears of a fault
    return mine;
  }

  async #around(change: () => Promise<void>, goes: (id: string) => boolean): Promise<boolean> {
    await this.#settled();
    let over = () => {};
    const changing = new Promise<void>((resolve) => {
      over = resolve;
    });
    this.#changing = changing;
    const { record, editor } = this.#edit.editorContext ?? {};
    const at = this.#columnId;
    const leaves = record !== undefined && goes(String(record.id));
    const typing = this.#input() !== undefined && record !== undefined && at !== undefined;
    if (typing) {
      const lost = editor && isChanged(editor) ? this.text : '';
      if (!leaves) this.#wanted = { record, columnId: at, typed: this.#typed(), lost };
      this.#held = [];
    }
    let opened = false;
    try {
      if (leaves && at !== undefined) await this.#finish(String(record.id), at);
      if (this.#edit.editorContext) await this.#edit.cancelEditing(true);
      await change();
    } finally {
      if (this.#changing === changing) this.#changing = undefined;
      try {
        opened = await this.#reopen();
        if (opened) await this.#play();
        else if (typing) this.stray();
      } finally {
        this.#held = undefined; // whatever went wrong, the keyboard isn't lost
        over();
      }
    }
    return opened;
  }

  /** Ends the editor of a cell that is about to go, as leaving it would. */
  async #finish(id: string, columnId: string): Promise<void> {
    const { text } = this;
    if ((await this.#edit.finishEditing()) === false && text !== '') this.#lost?.(id, columnId, text);
  }

  /** Opens the editor that is wanted. What was in it is lost if its task is gone, or can't be typed into any more. */
  async #reopen(): Promise<boolean> {
    const wanted = this.#wanted;
    this.#wanted = undefined;
    if (!wanted || this.#gantt.isDestroyed) return false;
    const opened = await this.#open(wanted);
    if (!opened && wanted.lost) this.#lost?.(String(wanted.record.id), wanted.columnId, wanted.lost);
    return opened;
  }

  async #open(wanted: { record: TaskModel; columnId: string; typed?: Typed[] }): Promise<boolean> {
    // The rows may have come anew, and with them the record.
    const record = this.#gantt.taskStore.getById(wanted.record.id);
    if (!record) return false;
    const cell = { record: record as TaskModel, columnId: wanted.columnId };
    if (!this.#gantt.getCell(cell)) {
      // It went far, or into a folded group: Bryntum opens an editor only in a row that is drawn.
      await this.#gantt.expandTo(cell.record);
      await this.#gantt.scrollRowIntoView(cell.record, { block: 'nearest', animate: false });
    }
    await this.#edit.startEditing(cell);
    if (wanted.typed) this.#restore(wanted.typed);
    return this.#input() !== undefined;
  }

  /** What was pressed meanwhile, one key after the other, each once the one before has done its work. */
  async #play(): Promise<void> {
    for (let key = this.#held?.shift(); key; key = this.#held?.shift()) {
      const at = this.#active();
      if (!at || !this.#gantt.element.contains(at)) return; // the reader went elsewhere
      const goesOn = this.#press(key, at, true);
      await this.#settled();
      const input = this.#input();
      // The letter an editor was opened by was pressed on the cell: the editor is asked now.
      if (goesOn && input && (input === at || this.#press(key, input, false))) write(key, input);
    }
  }

  /** Lets a step of Bryntum's be waited for; one that opens an editor waits itself while rows change. */
  #watch(name: Step): void {
    const step = this.#edit[name];
    this.#edit[name] = (...given) => {
      if (name === 'startEditing' && this.#changing) {
        const record = (given[0] as { record?: TaskModel } | undefined)?.record;
        return this.#changing.then(() => (record && !this.#has(record) ? false : this.#edit.startEditing(...given)));
      }
      const result = step.apply(this.#edit, given);
      const running = Promise.resolve(result).catch(() => undefined); // its caller hears of a fault
      this.#steps.add(running);
      void running.then(() => this.#steps.delete(running));
      return result;
    };
  }

  async #settled(): Promise<void> {
    const until = performance.now() + SETTLE_MS;
    // One step leads to the next: Tab closes an editor and opens another.
    while (this.#steps.size > 0 && performance.now() < until) {
      const late = new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
      await Promise.race([Promise.all(this.#steps), late]);
    }
  }

  #has(record: TaskModel | undefined): boolean {
    return record !== undefined && !this.#gantt.isDestroyed && this.#gantt.taskStore.getById(record.id) != null;
  }

  #restore(typed: readonly Typed[]): void {
    this.#inputs().forEach((input, place) => {
      const was = typed[place];
      if (!was) return;
      if (was.focused) input.focus();
      fill(input, was.value, was.focused ? was.caret : undefined);
    });
  }

  /** Without its editor a key would do something else: Backspace would delete the task. */
  #hold(event: KeyboardEvent): void {
    if (event === this.#playing) return;
    if (!this.#held) {
      if (this.#strays(event)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    this.#held.push(event);
  }

  /** Whether a key belongs to what was typed into a row that went: with the next row chosen, it would change that. */
  #strays({ key, ctrlKey, metaKey, altKey }: KeyboardEvent): boolean {
    const now = performance.now();
    if (now >= this.#astray) return false;
    const writes = [...key].length === 1 ? !(metaKey || (ctrlKey && !altKey)) : /^(Backspace|Delete|Enter)$/.test(key);
    this.#astray = writes || WITH_OTHERS.includes(key) ? now + PAUSE_MS : 0;
    return writes;
  }

  /** Presses a key once more, on `at`. Returns whether it's then to be written: no script's key does that by itself. */
  #press(event: KeyboardEvent, at: Element, composed: boolean): boolean {
    const { key, code, shiftKey, ctrlKey, altKey, metaKey } = event;
    const again = { key, code, shiftKey, ctrlKey, altKey, metaKey, bubbles: true, cancelable: true, composed };
    const before = this.#playing;
    this.#playing = new KeyboardEvent('keydown', again);
    try {
      return at.dispatchEvent(this.#playing);
    } finally {
      this.#playing = before;
    }
  }

  #typed(): Typed[] {
    const active = this.#active();
    return this.#inputs().map((input) => ({ value: input.value, caret: caretOf(input), focused: input === active }));
  }

  /** The input somebody types into. */
  #input(): HTMLInputElement | undefined {
    const active = this.#active();
    return this.#inputs().find((input) => input === active);
  }

  #inputs(): HTMLInputElement[] {
    return [...this.#gantt.element.querySelectorAll<HTMLInputElement>('.b-editor:not(.b-hidden) input')];
  }

  #active(): Element | null {
    return (this.#gantt.element.getRootNode() as ShadowRoot | Document).activeElement;
  }
}

/** Whether something else is in an editor than it began with, nothing and an empty text being the same. */
function isChanged({ isValid, inputField, oldValue }: CellEditor): boolean {
  const plain = (value: unknown) => (value instanceof Date ? value.getTime() : (value ?? ''));
  return !isValid || plain(inputField.value) !== plain(oldValue);
}

/** Where the caret is, in an input that has one. */
function caretOf(input: HTMLInputElement): [number, number] | undefined {
  const { selectionStart: start, selectionEnd: end } = input;
  return start === null || end === null ? undefined : [start, end];
}

/** Writes into an input as if it were typed. */
function fill(input: HTMLInputElement, value: string, caret: [number, number] | undefined): void {
  if (value !== input.value && !input.readOnly) {
    input.value = value;
    input.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }));
  }
  if (caret && caretOf(input)) input.setSelectionRange(...caret);
}

/** Writes a letter where the caret is, or deletes one. */
function write({ key, altKey, ctrlKey, metaKey }: KeyboardEvent, input: HTMLInputElement): void {
  const deletes = key === 'Backspace';
  // Windows says AltGr as Ctrl and Alt together: "@" and "€" are typed with it. Ctrl alone is a shortcut.
  const shortcut = metaKey || (ctrlKey && (deletes || !altKey));
  if (input.readOnly || shortcut || !(deletes || key.length === 1)) return;
  const { value } = input;
  const [start, end] = caretOf(input) ?? [value.length, value.length];
  const before = value.slice(0, start);
  const kept = deletes && start === end ? [...before].slice(0, -1).join('') : before;
  const text = deletes ? kept : kept + key;
  fill(input, text + value.slice(end), [text.length, text.length]);
}
