# @open-scheduler/elements

Framework-free web components for [Open Scheduler](https://github.com/open-scheduler-hq/open-scheduler), built on
Bryntum Community (MIT):

| Element             | Shows                                                                                            |
| ------------------- | ------------------------------------------------------------------------------------------------ |
| `<os-timeline>`     | a workspace's resources as rows and its bookings as bars                                         |
| `<os-booking-form>` | one booking, new or existing, or a series                                                        |
| `<os-calendar>`     | bookings by day, week, month or year, or as an agenda (from `@open-scheduler/elements/calendar`) |
| `<os-gantt>`        | a plan's tasks as a table and a Gantt chart (from `@open-scheduler/elements/gantt`)              |
| `<os-list>`         | bookings as a list, or the requests to approve                                                   |
| `<os-balances>`     | quota balances, and bridge days                                                                  |

```sh
npm install @open-scheduler/elements \
  @bryntum/core-community @bryntum/grid-community @bryntum/scheduler-community
# for <os-calendar>:
npm install @bryntum/calendar-community
# for <os-gantt>:
npm install @bryntum/gantt-community
```

```ts
import '@open-scheduler/elements';
```

```html
<os-timeline api-base="/scheduler" workspace="WORKSPACE-ID" locale="de" view="week"></os-timeline>
```

Bryntum's Community packages (`@bryntum/core-community`, `@bryntum/grid-community` and `@bryntum/scheduler-community`,
8.0.2 or a later 8.0 patch, all at one version; `@bryntum/calendar-community` for `<os-calendar>`,
`@bryntum/gantt-community` for `<os-gantt>`) are peer dependencies, so a page has one copy of Bryntum.
`dist/standalone/os-elements.js` is a single file with Bryntum inside, for a page without a bundler.

An element's messages, such as why a change was refused, lie over its lower corner for some seconds. They are seen even
while your page hides the element with `visibility: hidden`, to show a text in its place. With `display: none` they
aren't.

## `<os-gantt>`

The other elements talk to the scheduler's API. `<os-gantt>` doesn't: it shows the tasks it's given, and asks the page
about everything the user does. It never calculates a date.

```ts
import '@open-scheduler/elements/gantt';
import type { GanttTask } from '@open-scheduler/elements/gantt';

const day = (from: string, days: number) => new Date(Date.parse(from) + days * 86_400_000).toISOString().slice(0, 10);

const task = (id: string, name: string, start: string, duration: number, cost: string): GanttTask => ({
  ...{ id, name, start, duration, end: day(start, duration), cells: { cost } },
  ...{ parentId: null, milestone: false, group: false, progress: 0, deadline: null, color: null },
  ...{ critical: false, late: false, parked: false, editable: true },
});
const tasks = [task('dig', 'Dig', '2027-03-01', 5, '2400'), task('pour', 'Pour', '2027-03-06', 3, '3100')];
const plan = new Map(tasks.map((each) => [each.id, each]));

const gantt = document.createElement('os-gantt');
gantt.style.height = '400px';
gantt.columns = [
  { key: 'name', label: 'Task', width: 200, editor: 'text' },
  { key: 'start', label: 'Start', editor: 'date' },
  { key: 'cost', label: 'Cost', editor: 'number' }, // a column of your own shows `cells.cost`
];
gantt.tasks = tasks;
gantt.links = [{ id: 'l1', source: 'dig', target: 'pour', type: 'fs', lag: 0, broken: false }];
gantt.periods = [{ id: 'fair', name: 'Trade fair', color: null, start: '2027-03-09', end: '2027-03-12' }];

// A bar was dragged or pulled. Yours may ask a server, which knows what the links move; this one takes it as it is.
gantt.addEventListener('os-gantt-place', ({ detail }) => {
  const before = plan.get(detail.id);
  if (!before?.start) return detail.done(false, 'This task is gone.');
  const { start = before.start, duration = before.duration } = detail; // a drag gives the start only
  const moved = { ...before, start, duration, end: day(start, duration) };
  plan.set(moved.id, moved);
  gantt.apply({ tasks: [moved] }); // first every task that moved, then the yes
  detail.done(true);
});
document.body.append(gantt);
```

- **Dates:** a plan in days (`unit="day"`) has dates, and `end` is the day after the last. A plan in times
  (`unit="time"`) has UTC instants (`2027-03-27T18:30:00Z`), shown in `time-zone`; its durations are minutes.
- **Events that ask** bring `done(ok, message?)`: `os-gantt-place`, `-link`, `-edit`, `-move` and `-draw`. Until it's
  called the bar waits, paler, and changes from `apply` wait with it. After a no it goes back and the message is shown;
  without an answer that happens after 30 seconds. `os-gantt-draw` with the `id` null is a new task: drawn, with `start`
  and `end`, or typed into the last row, with a `name` and no dates.
- **Events that tell:** `os-gantt-shown` (`start`, `end`: the first and the last day in view, or a time plan's moments;
  after every scroll and zoom, for the name of the period in a toolbar of yours), `os-gantt-resize` (`key`, `width`: a
  column was pulled; keep it, and give it back with `columns` another time), `os-gantt-open`, `os-gantt-open-link` and
  `os-gantt-delete` (`ids`; the tasks go when you `apply` `deletedTasks`).
- **A menu of yours:** `os-gantt-menu` (`id`, `ids`, `x`, `y`) says that somebody asked for one on a task's row or bar:
  with the right button, the menu key, Shift+F10 or a finger held there; not on a `heading`. `ids` are the chosen tasks
  if `id` is one of them, without those folded away, and `x` and `y` are the place in the window. Call
  `event.preventDefault()` if you show a menu; otherwise the browser shows its own. It also comes with `read-only`. A
  `contextmenu` event that you send into the chart yourself counts only with `composed: true`, as a browser's has it:
  one without is Bryntum's own, and is stopped.
- **`os-gantt-edit`:** `value` is what was typed, null for an emptied cell. As in a task, an `end` is exclusive (the day
  after the one the cell shows). So is the `start` of a milestone at a day's end: `value` is its moment, the day after
  the one typed. It also comes while somebody still types, before that cell or the chart goes: you deleted the task or
  show it no longer, gave other `columns`, `words` or another `locale`, set `read-only`, or took the element out of the
  page. So a `key` may be of a column you have no more. Say with `done` what came of it; without a message from you the
  chart says what wasn't saved, as it does for what a column can't take.
- **`periods`** marks times behind the bars, such as a trade fair: `{ id, name, color, start, end }`, with `end`
  exclusive and `color` a CSS color, or null for the chart's own. Each is a band over all rows, with its name under the
  dates. Where more than three overlap, a name may be cut off. They change nothing in the plan, and clicks go through
  them. Screen readers get them as a list before the chart.
- **`fixed-order`** is for rows in an order of yours, as in a filtered or sorted plan: no row can be moved, and there's
  no last row to type a new task into and no drawing one below it. Bars are dragged and cells edited as ever. A group
  that is only shown for what is in it gets `dimmed: true`: it's greyed, and opens like any other. With `unfolded: true`
  a group is open even if the reader had folded it, and folded again once it comes without.
- **`label`** in a task is the text beside its bar, in place of its name; **`milestoneAt`** says whether a milestone in
  a plan in days stands at the `end` of its day, as they do by default, or at its `start`; **`position`** is its place
  among its siblings, without which they come as in the list.
- **`number`** in a task is what the `number` column shows for it. Without one it's the row's place, which with a filter
  isn't the task's place in the plan: 2.3 would become 1.1.
- **`heading`** in a task makes its row a heading over the tasks in it, as in a plan grouped by status: only its name
  shows, and it folds. Nothing about it can be changed, and no event tells of it.
- **`words`** is what you call a task, one and several: `{ task: 'step', tasks: 'steps' }`, written as in the middle of
  a sentence. The last row is "Add step" then, and what is read out speaks of steps.
- **`locked`** in a task names the columns whose cells can't be typed into in that one, such as `locked: ['cost']` for a
  group's sum. They look and behave like any cell without an editor.
- **Steps:** bars and their ends move by the zoom's step: a day in a plan in days; in a plan in times 5 minutes in
  `hour`, an hour in `day`, two in `week` and a day in `month` and `quarter`. In `year` it's a week for both. They count
  from where the bar is, so one that starts at 8:30 still does on another day.
- **Attributes:** `unit`, `time-zone`, `locale`, `theme`, `zoom` (`hour`, `day`, `week`, `month`, `quarter`, `year`),
  `today`, `read-only`, `fixed-order` and `show-critical`. **Properties:** `tasks`, `links`, `periods`, `columns`,
  `words` and `tooltip`. **Methods:** `apply`, `scrollToTask`, `scrollToDate` (a day or a moment, into the middle of the
  chart), `scrollByPage` (1: almost a screen later, -1: earlier, also past the plan's ends), `focusTask` and
  `finishEditing`. That one asks for what is being typed at once. Call it before you take the element away if your
  listeners go first, as with React; it returns a sentence to show if the text was nothing its column takes. The `tasks`
  and `links` getters give what was last set, not what `apply` changed since; `editing` says whether a cell is being
  typed in, `rows` which tasks have a row now, from the top down, and `selected` which of them are selected.
- **Columns:** `number`, `name`, `start`, `end`, `duration`, `progress` and `deadline` show the task; any other `key`
  shows its `cells[key]`. A `duration` with an editor takes what people write, in English and German: "5", "2 weeks",
  "1:30", "90 min"; a plain number is days, or hours in a plan in times.
- **The table's width** is its columns', and at most 60 % of the element's: the other columns are scrolled to. Where the
  reader pulls the splitter it stays, whatever columns, tasks or width come next. In an element under 600 px the table
  starts at 148 px.
- **Keys:** arrows go from cell to cell and bar to bar, Enter edits a cell or opens a bar's task, F2 edits, typing on a
  cell writes into it, Space folds a group, Alt+←/→ moves a task by a day (5 minutes in a plan in times),
  Alt+Shift+arrows move its row, Delete deletes.
- **Colors:** `--os-gantt-task`, `-group`, `-critical`, `-late`, `-broken`, `-deadline`, `-link`, `-today` and
  `-period`, beside the `--os-*` properties all elements take.

Known limits:

- In a plan in times, a task that lies inside the hour the clocks repeat in autumn is drawn without length.
- A change of `columns` (of more than a `width`), of `words` or of the language closes an open editor. What was typed in
  it is asked for first.

The package bundles Bryntum's styles and Font Awesome Free's icon font (the standalone file all of Bryntum): their
licenses are in `THIRD_PARTY_NOTICES.md`.

See [Getting
started](https://github.com/open-scheduler-hq/open-scheduler/blob/main/docs/getting-started.md), sections 8 and 16.

MIT licensed.
