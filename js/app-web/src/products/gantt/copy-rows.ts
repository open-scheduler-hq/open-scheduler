/**
 * What goes into the clipboard of a plan (M12 spec §5.1): chosen tasks as rows, a group with everything in it, or what
 * one cell says; and what is said of it then. Nothing here needs a browser.
 */
import { deleteOperations } from './chart-data';
import { writeCopied } from './copy-write';
import type { Settings, Task, TaskLink } from './data';
import { pasteColumns } from './paste-columns';
import { MOST_ROWS } from './paste-read';
import type { Key, PlanTask } from './rows';
import { hiddenIn, type Shown } from './shown';
import type { Words } from './words';

/** The plan as the page has it, and what of it shows. */
export interface CopySource {
  words: Words;
  settings: Settings;
  tasks: readonly Task[];
  byId: ReadonlyMap<string, Task>;
  links: readonly TaskLink[];
  shown: Shown;
  /** The table's. */
  columns: readonly Key[];
}

export interface ToClipboard {
  text: string;
  /** Our own format, in which the links, notes and colors survive; null where the text is all there is. */
  own: string | null;
  /** What the page says of it. */
  said: string;
}

const from = ({ words, links, byId }: CopySource) => ({
  ...words,
  links,
  byId,
  says: { yes: words.t('app.gantt.history.yes'), no: words.t('app.gantt.history.no') },
});

/** `ids` with everything in them: a group before what is in it, and side by side in the order they are seen in. */
export function withInside(ids: readonly string[], { tasks, byId, shown }: CopySource): Task[] {
  const order = new Map<string, number>();
  for (const row of shown.rows ?? []) if (row.kind === 'task') order.set(row.task.id, order.size);
  // What has no row stands behind what has one, as the plan has it.
  for (const { id } of tasks) if (!order.has(id)) order.set(id, order.size);
  const inside = new Map<string, Task[]>();
  for (const task of tasks) {
    if (task.parent_id === null) continue;
    const beside = inside.get(task.parent_id);
    if (beside) beside.push(task);
    else inside.set(task.parent_id, [task]);
  }
  const sorted = (these: readonly Task[]) => [...these].sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  const roots = deleteOperations(ids, byId).operations.flatMap((each) =>
    'id' in each ? (byId.get(each.id) ?? []) : [],
  );
  const all: Task[] = [];
  const add = (these: readonly Task[]) => {
    for (const task of sorted(these)) {
      all.push(task);
      add(inside.get(task.id) ?? []);
    }
  };
  add(roots);
  return all;
}

/** Null when none of `ids` is there any more. */
export function copiedRows(ids: readonly string[], source: CopySource): ToClipboard | null {
  const { words, settings, columns, byId, shown } = source;
  const { t, tag } = words;
  const tasks = withInside(ids, source);
  const [first] = tasks;
  if (!first) return null;
  const every = pasteColumns(words, settings, columns);
  const seen = every.filter(({ key }) => key === 'name' || columns.includes(key));
  const { text } = writeCopied(tasks, seen, tag, from(source));
  // No other plan would take more at once: a spreadsheet does.
  const own = tasks.length <= MOST_ROWS ? writeCopied(tasks, every, tag, from(source)).own : null;
  const hidden = hiddenIn(ids, byId, shown);
  const copied = new Set(tasks.map(({ id }) => id));
  const apart = source.links.filter(({ source_id, target_id }) => copied.has(source_id) !== copied.has(target_id));
  const said = [
    t('app.gantt.paste.copied', { count: tasks.length, name: first.name }),
    apart.length > 0 && t('app.gantt.paste.copiedLinks', { count: apart.length }),
    hidden > 0 && t('app.gantt.view.hidden', { count: hidden }),
    own === null && t('app.gantt.paste.copiedMany', { most: MOST_ROWS }),
  ];
  return { text, own, said: said.filter(Boolean).join(' ') };
}

/** The cell of a task in the column `key`; `text` is empty when there is nothing in it. */
export function copiedCell(id: string, key: Key, source: CopySource): ToClipboard | null {
  const { words, settings, byId } = source;
  const task: PlanTask | undefined = byId.get(id);
  const column = pasteColumns(words, settings).find((each) => each.key === key);
  if (!task || !column) return null;
  const write = (tasks: readonly PlanTask[]) => writeCopied(tasks, [column], words.tag, from(source)).text;
  const text = write([task]).slice(write([]).length + 1);
  const plain = /^"[\s\S]*"$/.test(text) ? text.slice(1, -1).replaceAll('""', '"') : text;
  // One cell goes as it reads, in a mail as in a cell. Only what would be several cells keeps its quotes, and what a
  // spreadsheet that splits at commas could run.
  const needed = /[\t\n]|[,;]\s*[=+\-@]/.test(plain);
  return {
    text: needed ? text : plain,
    own: null,
    said:
      text === '' ? words.t('app.gantt.paste.nothingInCell') : words.t('app.gantt.paste.copiedCell', { text: plain }),
  };
}
