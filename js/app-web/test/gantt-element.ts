/**
 * `<os-gantt>` as far as a plan's page sees it, without Bryntum: it has the tasks it was given, with what was changed
 * since, in their order, and in its shadow a row for each with a cell for each column, which take the focus.
 *
 *     vi.mock('@open-scheduler/elements/gantt', async () => (await import('./gantt-element')).define());
 */
import type { GanttChanges, GanttTask } from '@open-scheduler/elements/gantt';
import { waitFor } from '@testing-library/react';

export type Chart = HTMLElement & {
  readonly selected: string[];
  /** Puts the focus on a cell as a press on it does, which chooses its row; `key` null: on the bar. */
  focusCell(id: string, key: string | null): void;
  tasks: GanttTask[];
  columns: { key: string; width: number }[];
  /** The rows that the reader chose. */
  chosen: string[];
  /** Groups that are folded: what is in them has no row. */
  folded: string[];
};

export function define(): object {
  class Element extends HTMLElement {
    #tasks = new Map<string, GanttTask>();
    chosen: string[] = [];
    folded: string[] = [];
    constructor() {
      super();
      this.attachShadow({ mode: 'open' });
      // Given before the element was defined: an own property, which would hide the one below.
      const { tasks } = this;
      if (!Object.hasOwn(this, 'tasks')) return;
      delete (this as { tasks?: unknown }).tasks;
      this.tasks = tasks;
    }
    set tasks(tasks: readonly GanttTask[]) {
      this.#tasks = new Map(tasks.map((task) => [task.id, task]));
    }
    get tasks(): GanttTask[] {
      const all = [...this.#tasks.values()].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
      const under = (parent: string | null): GanttTask[] =>
        all.filter(({ parentId }) => parentId === parent).flatMap((task) => [task, ...under(task.id)]);
      return under(null);
    }
    apply({ tasks = [], deletedTasks = [] }: GanttChanges) {
      for (const id of deletedTasks) this.#tasks.delete(id);
      for (const task of tasks) this.#tasks.set(task.id, task);
    }
    get rows(): string[] {
      const hidden = (id: string | null): boolean => {
        const parent = id === null ? null : (this.#tasks.get(id)?.parentId ?? null);
        return parent !== null && (this.folded.includes(parent) || hidden(parent));
      };
      return this.tasks.filter(({ id, heading }) => !heading && !hidden(id)).map(({ id }) => id);
    }
    get selected(): string[] {
      return this.rows.filter((id) => this.chosen.includes(id));
    }
    focusTask(id: string) {
      this.focusCell(id, null);
    }
    focusCell(id: string, key: string | null) {
      const row = document.createElement('div');
      row.innerHTML =
        key === null
          ? `<div class="b-gantt-task-wrap" data-task-id="${id}" tabindex="-1"></div>`
          : `<div class="b-grid-row" data-id="${id}">
               <div class="b-grid-cell" data-column="osg-${key}" tabindex="-1"></div>
             </div>`;
      this.shadowRoot?.replaceChildren(row);
      row.querySelector<HTMLElement>('[tabindex]')?.focus();
      if (!this.chosen.includes(id)) this.chosen = [id];
    }
  }
  if (!customElements.get('os-gantt')) customElements.define('os-gantt', Element);
  return {};
}

export const chart = () => document.querySelector('os-gantt') as unknown as Chart;

/** The chart has its tasks, and its script has run. */
export const charted = () =>
  waitFor(() => {
    if (typeof chart()?.focusCell !== 'function' || chart().tasks.length === 0) throw new Error('no chart yet');
  });
