/**
 * A plain page with `<os-gantt>` and a server of its own in the page, which answers after a moment: it accepts what was
 * asked and hands over the new dates, or refuses with a message. What the address says: `plan` (small, times, big,
 * empty), `theme`, `locale`, `zoom`, `readonly`, `critical`, `periods`, `fixed` (the order of rows), `columns` (all, or
 * how many), `two` (a second chart, dark) and `timeline` (an `<os-timeline>` beside it).
 */
import type { GanttChanges, GanttColumn, GanttDone, GanttTask, OsGantt } from '@open-scheduler/elements/gantt';
import '@open-scheduler/elements/gantt';
import { big, type PagePlan, small, times } from './plans';

export interface Page {
  gantt: OsGantt;
  plan: PagePlan;
  /** Every event so far, without its `done`. */
  events: Record<string, unknown>[];
  /** What the server does with the next questions: accept, refuse, accept in bare words, or wait for `settle`. */
  mode: 'yes' | 'no' | 'plain' | 'hold';
  /** Whether the page shows a menu where one is asked for. */
  menu: boolean;
  /** Milliseconds the server takes. */
  delay: number;
  /** The questions it holds: answers the oldest. */
  settle: (ok: boolean, message?: string) => void;
  /** So many columns: two are the name and the start, and after all of ours come some of the page's own. */
  columns: (count: number) => GanttColumn[];
  /** Bryntum's own widget behind the first chart, for a test that makes it wrong on purpose. */
  bryntum: () => Widget;
}

interface Row {
  id: string;
  isRoot?: boolean;
  parent?: Row | null;
  remove: () => void;
  insertChild: (child: object, before?: Row | null) => void;
  appendChild: (child?: Row | null) => void;
  isExpanded: (store: unknown) => boolean;
}

interface Widget {
  scrollToDate: (...given: unknown[]) => Promise<unknown>;
  focusedCell?: { record?: { id: unknown } } | null;
  selectedRecords: Row[];
  collapse: (id: string) => Promise<unknown>;
  taskStore: {
    on: (event: string, hear: () => void) => unknown;
    allRecords: Row[];
    rootNode: Row;
    getById: (id: string) => Row | null;
    remove: (ids: unknown) => unknown;
  };
}

declare global {
  interface Window {
    page: Page;
    hacked?: number;
  }
}

const query = new URLSearchParams(location.search);
const PLANS: Record<string, () => PagePlan> = {
  small,
  times,
  big,
  empty: () => ({ ...small(), tasks: [], links: [], periods: [] }),
};
const COLUMNS: GanttColumn[] = [
  { key: 'number', label: 'No.' },
  { key: 'name', label: 'Task', width: 190, editor: 'text' },
  { key: 'start', label: 'Start', editor: 'date' },
  { key: 'end', label: 'End', editor: 'date' },
  { key: 'duration', label: 'Duration', editor: 'number' },
  {
    key: 'owner',
    label: 'Owner <b>',
    width: 100,
    editor: 'select',
    options: [
      { value: 'ada', label: 'Ada' },
      { value: 'grace', label: 'Grace <i>H.</i>' },
    ],
  },
  { key: 'cost', label: 'Cost', width: 80, editor: 'number' },
];
const columns = (count: number): GanttColumn[] =>
  count < 3
    ? COLUMNS.slice(1, 1 + count)
    : [
        ...COLUMNS.slice(0, count),
        ...Array.from({ length: Math.max(0, count - COLUMNS.length) }, (_, at): GanttColumn => {
          return { key: `field-${at + 1}`, label: `Field ${at + 1}`, editor: 'text' };
        }),
      ];
const DAY_MS = 86_400_000;

function make(plan: PagePlan, theme: string): OsGantt {
  const gantt = document.createElement('os-gantt');
  gantt.unit = plan.unit;
  gantt.today = plan.today;
  gantt.theme = theme;
  gantt.locale = query.get('locale') ?? 'en-GB';
  gantt.timeZone = 'Europe/Berlin';
  if (query.has('zoom')) gantt.zoom = query.get('zoom') as OsGantt['zoom'];
  gantt.readOnly = query.has('readonly');
  gantt.showCritical = query.has('critical');
  gantt.fixedOrder = query.has('fixed');
  if (query.has('columns')) gantt.columns = columns(Number(query.get('columns')) || COLUMNS.length);
  gantt.tasks = plan.tasks;
  gantt.links = plan.links;
  if (query.has('periods')) gantt.periods = plan.periods;
  return gantt;
}

const theme = query.get('theme') ?? 'light';
document.body.classList.toggle('dark', theme === 'dark');
const plan = (PLANS[query.get('plan') ?? 'small'] ?? small)();
const gantt = make(plan, theme);
const held: ((ok: boolean, message?: string) => void)[] = [];
const page: Page = {
  gantt,
  plan,
  events: [],
  mode: 'yes',
  menu: true,
  delay: 60,
  settle: (ok, message) => held.shift()?.(ok, message),
  columns,
  bryntum: () => {
    const { bryntum } = globalThis as unknown as {
      bryntum: { fromElement: (element: Element, type: string) => Widget };
    };
    return bryntum.fromElement(gantt.shadowRoot?.querySelector('.b-gantt-task-wrap') as Element, 'gantt');
  },
};
window.page = page;

const unit = plan.unit === 'day' ? DAY_MS : 60_000;

function later(start: string, duration: number): string {
  const moved = new Date(Date.parse(start) + duration * unit).toISOString();
  return plan.unit === 'day' ? moved.slice(0, 10) : moved.replace('.000Z', 'Z');
}

/** Answers as `page.mode` says; `accepted` is what the server changes then. */
function answer(done: GanttDone, accepted: () => GanttChanges): void {
  const settle = (ok: boolean, message?: string) => {
    if (!ok || page.mode === 'plain') return done(ok, message);
    let changes: GanttChanges;
    try {
      changes = accepted();
    } catch (error) {
      return done(false, String(error)); // the task was deleted meanwhile
    }
    gantt.apply(changes);
    done(true, message);
  };
  if (page.mode === 'hold') held.push(settle);
  else if (page.mode === 'no')
    setTimeout(settle, page.delay, false, 'Held by <b>Foundation</b>, which ends on 5 March.');
  else setTimeout(settle, page.delay, true);
}

function log(name: string, { done: _, ...detail }: Record<string, unknown>): void {
  page.events.push({ name, ...detail });
}

const find = (id: string): GanttTask => {
  const found = plan.tasks.find((task) => task.id === id);
  if (!found) throw new Error(`${id} is gone`);
  return found;
};
const keep = (task: GanttTask): GanttTask => {
  const at = plan.tasks.findIndex((one) => one.id === task.id);
  if (at < 0) plan.tasks.push(task);
  else plan.tasks[at] = task;
  return task;
};

gantt.addEventListener('os-gantt-place', ({ detail }) => {
  log('place', { ...detail });
  answer(detail.done, () => {
    const task = find(detail.id);
    const start = detail.start ?? task.start ?? '';
    const duration = detail.duration ?? task.duration;
    return { tasks: [keep({ ...task, start, duration, end: detail.end ?? later(start, duration) })] };
  });
});
gantt.addEventListener('os-gantt-draw', ({ detail }) => {
  const { name: title, ...drawn } = detail; // the log's `name` is the event's
  log('draw', { ...drawn, ...(title !== undefined && { title }) });
  answer(detail.done, () => {
    const { id, start, end, name = 'New task' } = detail;
    const made: GanttTask = {
      ...(small().tasks.find((task) => task.id === 'open') as GanttTask),
      parentId: null,
      name,
    };
    const task = id === null ? { ...made, id: `new${plan.tasks.length}` } : find(id);
    const duration = start && end ? (Date.parse(end) - Date.parse(start)) / unit : 1;
    return { tasks: [keep({ ...task, start, end, duration })] };
  });
});
gantt.addEventListener('os-gantt-link', ({ detail }) => {
  log('link', { ...detail });
  const { source, target, type } = detail;
  answer(detail.done, () => ({
    links: [{ id: `${source}>${target}`, source, target, type, lag: 0, broken: false }],
  }));
});
gantt.addEventListener('os-gantt-edit', ({ detail }) => {
  log('edit', { ...detail });
  answer(detail.done, () => {
    const { id, key, value } = detail;
    const task = { ...find(id) };
    if (key === 'name') task.name = String(value);
    else if (key === 'duration') {
      task.duration = Number(value);
      task.end = task.start && later(task.start, task.duration);
    } else if (key === 'start') {
      task.start = String(value);
      task.end = later(task.start, task.duration);
    } else if (key === 'progress') task.progress = Number(value);
    else if (key === 'deadline') task.deadline = value === null ? null : String(value);
    else if (key === 'end') {
      task.end = String(value);
      task.duration = task.start ? (Date.parse(task.end) - Date.parse(task.start)) / unit : task.duration;
    } else task.cells = { ...task.cells, [key]: value === null ? '' : String(value) };
    return { tasks: [keep(task)] };
  });
});
gantt.addEventListener('os-gantt-move', ({ detail }) => {
  log('move', { ...detail });
  const { id, parentId, afterId } = detail;
  answer(detail.done, () => {
    const task = { ...find(id), parentId };
    const siblings = plan.tasks.filter((one) => one.parentId === parentId && one.id !== id);
    siblings.splice(siblings.findIndex((one) => one.id === afterId) + 1, 0, task);
    return { tasks: siblings.map((one, position) => keep({ ...one, position })) };
  });
});
gantt.addEventListener('os-gantt-resize', ({ detail }) => log('resize', { ...detail }));
gantt.addEventListener('os-gantt-open', ({ detail }) => log('open', { ...detail }));
gantt.addEventListener('os-gantt-open-link', ({ detail }) => log('open-link', { ...detail }));
gantt.addEventListener('os-gantt-menu', (event) => {
  log('menu', { ...event.detail });
  if (page.menu) event.preventDefault();
});
gantt.addEventListener('os-gantt-delete', ({ detail }) => {
  log('delete', { ...detail });
  // With everything in a deleted group, and its links.
  const gone = new Set(detail.ids);
  for (const task of plan.tasks) if (task.parentId !== null && gone.has(task.parentId)) gone.add(task.id);
  plan.tasks = plan.tasks.filter((task) => !gone.has(task.id));
  plan.links = plan.links.filter((link) => !gone.has(link.source) && !gone.has(link.target));
  gantt.apply({ deletedTasks: detail.ids });
});

document.body.append(gantt);
if (query.has('two')) document.body.append(make(times(), 'dark'));
if (query.has('timeline')) {
  await import('@open-scheduler/elements');
  const timeline = document.createElement('os-timeline');
  timeline.setAttribute('api-base', '/scheduler');
  timeline.setAttribute('workspace', 'demo');
  timeline.setAttribute('theme', theme);
  document.body.append(timeline);
}
