/**
 * What the reader types into a cell, which others' changes must not take away (M12 spec §5.3). Bryntum draws rows anew
 * under an open editor: it then selects all of its text, and loses it where rows come, go or move. An editor that is
 * just opening or closing would even leave a row half drawn. So rows change only while no editor is there (`around`).
 */
import type { Gantt, TaskModel } from '@bryntum/gantt-community';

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

interface CellEdit extends Record<Step, (...given: unknown[]) => unknown> {
  onGridRefreshed: () => void;
  cancelEditing: (silent?: boolean) => unknown;
  editorContext?: {
    record?: TaskModel;
    columnId?: string;
    column?: { id: string };
    editor?: { isValid: boolean };
  } | null;
}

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
  /** While rows change: resolves once they're there. */
  #changing: Promise<void> | undefined;
  /** While the editor is away for that: the keys pressed meanwhile, up to the one that ends typing. */
  #held: { text: string; last?: KeyboardEvent } | undefined;
  /** The cell somebody began to type into while rows change. */
  #wanted: { record: TaskModel; columnId: string } | undefined;

  constructor(gantt: Gantt) {
    this.#gantt = gantt;
    this.#edit = gantt.features.cellEdit as unknown as CellEdit;
    const refresh = this.#edit.onGridRefreshed;
    this.#edit.onGridRefreshed = () => {
      const input = this.#inputs().find((one) => one === this.#active());
      const caret = input && caretOf(input);
      refresh.call(this.#edit);
      if (input && caret && input === this.#active()) input.setSelectionRange(...caret);
    };
    for (const name of STEPS) this.#watch(name);
    gantt.element.addEventListener('keydown', (event) => this.#hold(event), true);
    gantt.element.addEventListener('focusout', ({ relatedTarget }) => void this.#left(relatedTarget), true);
  }

  /**
   * Opens a cell's editor for a key pressed on the cell. Returns whether it took the key: while rows change, the editor
   * opens once they're there, with what was typed since. Else the key goes on into the editor by itself.
   * Not by the chart's `startEditing`: that is Bryntum's own, copied there before `#watch`.
   */
  edit(record: TaskModel, columnId: string, text: string): boolean {
    if (!this.#changing) {
      void this.#edit.startEditing({ record, columnId });
      return false;
    }
    this.#wanted = { record, columnId };
    this.#held = { text };
    return true;
  }

  /** Whether an editor has the keyboard, or is about to have it again. */
  get open(): boolean {
    return this.#held !== undefined || this.#inputs().some((one) => one === this.#active());
  }

  /**
   * Bryntum keeps an editor with something impossible in it, pulls the keyboard back once, and after that leaves it
   * open for good. Enter keeps it here too, to be corrected; whoever goes elsewhere gets the old value back.
   */
  async #left(to: EventTarget | null): Promise<void> {
    const gone = (at: Element | null) => !at?.closest('.b-editor, .b-float-root'); // a date's picker is in the latter
    const { editor } = this.#edit.editorContext ?? {};
    if (!editor || this.#held || this.#changing || !document.hasFocus() || !gone(to as Element | null)) return;
    if (editor.isValid) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await this.#settled();
      if (this.#edit.editorContext?.editor !== editor || this.#held || this.#changing || !gone(this.#active())) return;
    }
    if (!this.#gantt.isDestroyed) await this.#edit.cancelEditing(true);
  }

  /** Changes rows while no editor is open. Then the one that was is back, with the same in it; returns whether. */
  async around(change: () => Promise<void>): Promise<boolean> {
    await this.#settled();
    let over = () => {};
    this.#changing = new Promise((resolve) => {
      over = resolve;
    });
    const { record, columnId, column } = this.#edit.editorContext ?? {};
    const at = columnId ?? column?.id;
    const typed = this.#typed();
    const back = this.open && record !== undefined && at !== undefined;
    if (back) this.#held = { text: '' };
    try {
      if (this.#edit.editorContext) await this.#edit.cancelEditing(true);
      await change();
    } finally {
      const held = this.#held;
      const opens = back ? { record, columnId: at } : this.#wanted;
      this.#wanted = undefined;
      this.#changing = undefined;
      try {
        // The rows may have come anew, and with them the record.
        const record = opens && !this.#gantt.isDestroyed && this.#gantt.taskStore.getById(opens.record.id);
        if (record) {
          await this.#edit.startEditing({ record: record as TaskModel, columnId: opens.columnId });
          this.#restore(back ? typed : this.#typed(), held?.text ?? '');
        }
      } finally {
        this.#held = undefined; // whatever went wrong, the keyboard isn't lost
        over();
      }
      if (held?.last && this.open) void this.#end(held.last);
    }
    return this.open;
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

  #restore(typed: readonly Typed[], text: string): void {
    this.#inputs().forEach((input, place) => {
      const was = typed[place];
      if (!was) return;
      const [start, end] = was.caret ?? [was.value.length, was.value.length];
      const held = was.focused ? text : '';
      const value = was.value.slice(0, start) + (held || was.value.slice(start, end)) + was.value.slice(end);
      if (value !== input.value && !input.readOnly) {
        input.value = value;
        input.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }));
      }
      if (!was.focused) return;
      input.focus();
      if (was.caret) input.setSelectionRange(start + held.length, held ? start + held.length : end);
    });
  }

  /** Without its editor a key would do something else: Backspace would delete the task. */
  #hold(event: KeyboardEvent): void {
    const held = this.#held;
    if (!held) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (held.last) return;
    if (event.key === 'Escape' || event.key === 'Enter' || event.key === 'Tab') held.last = event;
    else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey) held.text += event.key;
  }

  #end(event: KeyboardEvent): unknown {
    if (event.key === 'Escape') return this.#edit.cancelEditing();
    if (event.key === 'Enter') return this.#edit.finishEditing();
    return event.shiftKey ? this.#edit.finishAndEditPrevCell(event) : this.#edit.finishAndEditNextCell(event);
  }

  #typed(): Typed[] {
    const active = this.#active();
    return this.#inputs().map((input) => ({ value: input.value, caret: caretOf(input), focused: input === active }));
  }

  #inputs(): HTMLInputElement[] {
    return [...this.#gantt.element.querySelectorAll<HTMLInputElement>('.b-editor:not(.b-hidden) input')];
  }

  #active(): Element | null {
    return (this.#gantt.element.getRootNode() as ShadowRoot | Document).activeElement;
  }
}

/** Where the caret is, in an input that has one. */
function caretOf(input: HTMLInputElement): [number, number] | undefined {
  const { selectionStart: start, selectionEnd: end } = input;
  return start === null || end === null ? undefined : [start, end];
}
