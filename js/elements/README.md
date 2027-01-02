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

## `<os-gantt>`

The other elements talk to the scheduler's API. `<os-gantt>` doesn't: it shows the tasks it's given, and asks the page
about everything the user does. It never calculates a date.

```ts
import '@open-scheduler/elements/gantt';

const gantt = document.querySelector('os-gantt')!;
gantt.tasks = [
  {
    id: 'dig',
    parentId: null,
    name: 'Dig',
    start: '2027-03-01',
    end: '2027-03-06',
    duration: 5,
    progress: 40,
    milestone: false,
    group: false,
    critical: true,
    late: false,
    parked: false,
    editable: true,
    color: null,
    deadline: null,
  },
];
gantt.links = [];

gantt.addEventListener('os-gantt-place', async ({ detail }) => {
  const { id, start, end, duration, done } = detail; // what changed: a drag gives the start only
  const answer = await save(id, { start, end, duration });
  if (answer.ok) gantt.apply({ tasks: answer.tasks }); // first every task that moved, then the yes
  done(answer.ok, answer.message);
});
```

- **Dates:** a plan in days (`unit="day"`) has dates, and `end` is the day after the last. A plan in times
  (`unit="time"`) has UTC instants (`2027-03-27T18:30:00Z`), shown in `time-zone`; its durations are minutes.
- **Events that ask** bring `done(ok, message?)`: `os-gantt-place`, `-link`, `-edit`, `-move` and `-draw`. Until it's
  called the bar waits, paler, and changes from `apply` wait with it. After a no it goes back and the message is
  shown; without an answer that happens after 30 seconds. `os-gantt-draw` with the `id` null is a new task: drawn, with
  `start` and `end`, or typed into the last row, with a `name` and no dates.
- **Events that tell:** `os-gantt-shown` (`start`, `end`: the first and the last day in view, or a time plan's moments;
  after every scroll and zoom, for the name of the period in a toolbar of yours), `os-gantt-open`, `os-gantt-open-link`
  and `os-gantt-delete` (`ids`; the tasks go when you `apply` `deletedTasks`).
- **`os-gantt-edit`:** `value` is what was typed, null for an emptied cell. As in a task, an `end` is exclusive (the
  day after the one the cell shows). So is the `start` of a milestone at a day's end: `value` is its moment, the day
  after the one typed.
- **Attributes:** `unit`, `time-zone`, `locale`, `theme`, `zoom` (`hour`, `day`, `week`, `month`, `quarter`, `year`),
  `today`, `read-only` and `show-critical`. **Properties:** `tasks`, `links`, `columns` and `tooltip`. **Methods:**
  `apply`, `scrollToTask`, `scrollToDate` (a day or a moment, into the middle of the chart), `scrollByPage` (1: almost a
  screen later, -1: earlier, also past the plan's ends) and `focusTask`. The `tasks` and `links` getters give what was
  last set, not what `apply` changed since; `editing` says whether a cell is being typed in.
- **Columns:** `number`, `name`, `start`, `end`, `duration`, `progress` and `deadline` show the task; any other `key`
  shows its `cells[key]`. A `duration` with an editor takes what people write, in English and German: "5", "2 weeks",
  "1:30", "90 min"; a plain number is days, or hours in a plan in times.
- **Keys:** arrows go from cell to cell and bar to bar, Enter edits a cell or opens a bar's task, F2 edits, typing on a
  cell writes into it, Space folds a group, Alt+←/→ moves a task by a day (5 minutes in a plan in times),
  Alt+Shift+arrows move its row, Delete deletes.
- **Colors:** `--os-gantt-task`, `-group`, `-critical`, `-late`, `-broken`, `-deadline`, `-link` and `-today`, beside
  the `--os-*` properties all elements take.

Known limits:

- In a plan in times, a task that lies inside the hour the clocks repeat in autumn is drawn without length.
- A change of `columns` or of the language closes an open editor.

The package bundles Bryntum's styles and Font Awesome Free's icon font (the standalone file all of Bryntum): their
licenses are in `THIRD_PARTY_NOTICES.md`.

See [Getting
started](https://github.com/open-scheduler-hq/open-scheduler/blob/main/docs/getting-started.md), sections 8 and 16.

MIT licensed.
