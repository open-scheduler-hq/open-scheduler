# Bryntum Scheduler Community: what we know

Open Scheduler's UI is built on **Bryntum Scheduler Community**, the free MIT tier of Bryntum's components. This page
collects what we've checked about it, so nobody has to rediscover it. Add to the verification log at the bottom
whenever you confirm or disprove something.

Rules from [`CLAUDE.md`](../CLAUDE.md) §3: Community tier only; never the `-core` or `-enterprise` packages; never copy
paid-tier code; Bryntum is a peer dependency of our TypeScript packages.

## Packages and installing

| Package | Version checked | License | Notes |
|---|---|---|---|
| `@bryntum/scheduler-community` | 8.0.2 | MIT | What we use. Depends on the three below, each pinned to the same exact version. |
| `@bryntum/core-community` | 8.0.2 | MIT | Widgets, stores, `LocaleManager`, `Toast`, Font Awesome icons |
| `@bryntum/grid-community` | 8.0.2 | MIT | Grid features, including `Tree` and `TreeColumn` |
| `@bryntum/engine-community` | 8.0.2 | MIT | Scheduling engine used by the scheduler |
| `@bryntum/calendar-community` | 8.0.2 | MIT | For the calendar view in M5 |
| `@bryntum/*-core`, `@bryntum/*-enterprise` | | Commercial | **Never use.** |

- **Registry:** Bryntum 8 and newer is on the **public npm registry**. Older setups send the `@bryntum` scope to
  `npm.bryntum.com`, which answers 404 for 8.x packages. Our repository's `.npmrc` contains
  `@bryntum:registry=https://registry.npmjs.org/`. On the command line, the plain `--registry` flag doesn't override a
  scoped setting; use `--@bryntum:registry=https://registry.npmjs.org/`.
- **Each package exports only its own classes.** `Scheduler` comes from `@bryntum/scheduler-community`; `Store`,
  `LocaleManager`, `Toast` and the other widgets from `@bryntum/core-community`; `TreeColumn` from
  `@bryntum/grid-community`. Strict package managers (pnpm) only resolve declared dependencies, so declare every
  `@bryntum` package you import from, at the same version as the others.
- **One tier and one version per application.** Mixing tiers or versions installs two copies of the Bryntum core,
  which breaks themes, locales and shared state.
- Bryntum also publishes framework wrappers (`@bryntum/scheduler-react-community`, `-angular-community`,
  `-vue-community`). Consider them when building `@open-scheduler/react` in M5.

## CSS and themes

- The component renders nothing useful without its stylesheet: `scheduler.css` (the structural rules of Scheduler,
  Grid and Core) plus **exactly one** theme from the same package: `svalbard`, `stockholm`, `material3`, `fluent2`,
  `high-contrast` or `visby`, each also in `-light` and `-dark` variants. Two themes on one page fight over the same
  CSS variables.
- When combining several Bryntum products, use the `*.thin.css` files of each product instead, plus one theme.
- Sizes in 8.0.2: `scheduler.css` 362 KB, `svalbard.css` 11 KB. No theme loads web fonts from another host.
- **Bryntum's CSS check calls CDNs.** With `detectCSSCompatibilityIssues` on (the default), a widget that finds no
  Font Awesome face in `document.fonts`, or no structural CSS or theme, adds `<link>`s to cdnjs or Bryntum's CDN and
  logs a warning. A self-hosted product must never do that: we set `detectCSSCompatibilityIssues: false` and load
  everything ourselves.
- **Icons are Font Awesome 6 Free, solid only:** Bryntum's CSS uses `--b-widget-icon-font-family: "Font Awesome 6
  Free"` at weight 900. The face is `@bryntum/core-community/fontawesome/webfonts/fa-solid-900.woff2` (158 KB);
  `fontawesome.css` (the `.fa-*` classes, 84 KB) isn't needed for Bryntum's own icons. Browsers ignore `@font-face`
  inside a shadow root, so register the face on the document:
  `document.fonts.add(new FontFace('Font Awesome 6 Free', 'url(…) format("woff2")', { weight: '900' }))`.
- **Class names are kebab-case in 8.x:** `b-grid-sub-grid-locked` and `b-grid-sub-grid-normal` (not
  `b-grid-subgrid-*`), `b-event-editor` (not `b-eventeditor`). Rows carry `data-id`; bars carry `data-event-id` and
  `data-assignment-id`. A per-event `cls` lands on the inner `.b-sch-event`, not on the `.b-sch-event-wrap`.
- **Constructable stylesheets work:** `<os-timeline>` parses Bryntum's CSS once into a `CSSStyleSheet` and adopts it
  in every shadow root (`adoptedStyleSheets`); the theme's `:host(...)` selectors apply there.

## Community features

Included, and what we use them for:

| Feature / class | Used for |
|---|---|
| `EventDrag`, `EventResize`, `EventDragCreate` | moving, resizing and creating bookings |
| `EventEdit` | the built-in booking editor (M1) |
| `EventMenu`, `ScheduleMenu`, `ResourceMenu` | right-click menus (delete booking, …) |
| `EventTooltip`, `ScheduleTooltip`, `TimeAxisHeaderMenu` | tooltips and header menu |
| `Dependencies`, `ColumnLines` | not used yet |
| `EventStore`, `ResourceStore`, **`AssignmentStore`** | bookings, the resource tree, and bookings with several resources |
| Grid `Tree` feature, `TreeColumn`, `tree: true` on stores | the workspace tree |
| 45 locales, including `De` and `En` | our English and German UI |

Paid only, so **not available to us**: `NonWorkingTime`, `TimeRanges`, `ResourceTimeRanges`, `EventFilter`, Grid
`Group`, recurrence, time zones, undo, `Labels`, `Pan`, `StickyEvents`, `HeaderZoom`, `PdfExport`, `Print`,
`Summary`, and Bryntum's AI feature. We build our own versions where we need them (`CLAUDE.md` §3). A higher-tier
feature name is still known to Community, which reports it rather than failing on an unknown type, so check the
feature-availability guide before configuring one.

## APIs we rely on

**Edits the server must confirm (the snap-back).** The events `beforeEventDropFinalize`,
`beforeEventResizeFinalize` and `beforeDragCreateFinalize` receive a `context` with `async` and `finalize(valid)`.
Setting `context.async = true` makes Bryntum wait; `finalize(true)` keeps the change and `finalize(false)` reverts it:

```ts
scheduler.on('beforeEventDropFinalize', ({ context }) => {
  context.async = true;
  controller.update(/* … */).then((result) => context.finalize(result.ok));
});
```

- **Drop:** the context has `resourceRecord` (the row dragged from), `newResource` (the row dropped on),
  `assignmentRecords` (only the dragged assignment), `startDate` and `endDate`. After `finalize(true)` Bryntum moves the
  event's times on all of its rows and swaps only the dragged assignment's resource.
- **Resize:** the listener gets `context` (with `async` and `finalize`) and also top-level copies of its fields; use
  `context`.
- **Refusing rows while dragging:** `eventDrag.validatorFn({ newResource, … })` and
  `eventDragCreate.validatorFn({ resourceRecord, … })` returning `false` mark the drop invalid; the finalize events
  don't fire for it. Both also accept `{ valid: false, message }` (the drag-create typings say `boolean` only); the
  message goes into the drag tooltip **as HTML**, so encode it.
- **Bryntum refuses some drops by itself,** before the validator and before `beforeEventDropFinalize`: a drop on a
  resource the event is already assigned to (with its own tooltip text). `afterEventDrop` then fires with
  `valid: false`; its `context.newResource` is the row it was dropped on.
- **Ctrl-drag copies** by default (`copyKey: 'CTRL'`), creating events only in the browser. `eventDrag.copyKey: ''`
  turns copying off: Bryntum maps ordinary keys to `'no-special-key'`, never to `''`.
- **Infinite scroll:** with `infiniteScroll: true` the time axis moves as you scroll near its ends, rows are as wide as
  Bryntum's buffer (about 13,000 px at 100 px per day, mostly off-screen), and `visibleDateRangeChange` reports what's
  visible.

**The editor (`EventEdit`):** `items: { nameField: null, resourceField: null, myField: { type: 'combo', name:
'bookingTypeId', … } }` removes and adds fields; a field's `name` binds it to the event record's field of that name.
`beforeEventSave({ eventRecord, values, context })` takes `context.async = true` and `context.finalize(ok)`;
`finalize(false)` keeps the editor open. `values` holds the editor's values (dates as `Date`, plus `duration`).
Drag-create opens the editor on a provisional event (`eventRecord.isCreating`), which Cancel removes. Values set on
that event in `beforeDragCreateFinalize` (`eventRecord.set({ … })`, also data fields the model doesn't define, such as
our `amount`) show up in the editor's fields. A double click on an empty spot opens the editor on a provisional event
too: Bryntum fires `beforeAutoCreate` (preventable, with `resourceRecord`), then calls `createEvent` and `editEvent`.
Return `false` from `beforeAutoCreate` to create nothing. Vetoing later, in `beforeEventEdit`, would leave the new
event's assignment in the store, because `editEvent` makes it before firing that event. The editor is created once and
reused: `beforeEventEditShow` hands over `editor.widgetMap`, whose fields take listeners with `field.on('change', fn)`;
the `change` event carries `userAction: true` only when the user changed the value, not when the editor loads a record.

**Event menu items:** `editEvent`, `showDetails` (shown in 8.0.2 even for editable events, although the docs say
otherwise), `unassignEvent` (only for events with several assignments), `copyEvent`, `cutEvent`, `deleteEvent`; set
one to `false` to remove it. `processItems` returning `false` shows no menu. `beforeEventDelete`: return `false`, then
call `context.finalize(ok)` when the asynchronous decision is made; `finalize(true)` removes the event and its
assignments.

**Features that change data only in the browser,** which we turn off because every change must go through our API:
`cellEdit` (renames rows in the tree column), `cellMenu`, the schedule menu's `addEvent`, the event menu's
`unassignEvent`, `copyEvent` and `cutEvent`, and Ctrl-drag copying.

**Loading data:** `project.loadInlineData({ resources, events, assignments })`. The older `resourcesData`,
`eventsData` and `assignmentsData` keys still work in 8.x but log a deprecation warning (removed in 9.0).

**Busy blocks and other read-only bars:** per-event `draggable: false` and `resizable: false` fields, plus `cls` for
styling.

**HTML escaping:** tree cells and combo list items are escaped by Bryntum. Our own `eventRenderer` and tooltip
templates must escape with `StringHelper.encodeHtml` (from `@bryntum/core-community`).

**Shadow DOM:** widgets accept `rootElement?: ShadowRoot | HTMLElement`; inside a web component, set it to the shadow
root so floating widgets (tooltips, menus, the editor) render inside it. Load the CSS inside the shadow root too.

**Grid classes register on import.** Scheduler's entry doesn't import Grid's, so `TreeColumn` and the `Tree` feature
exist only once `@bryntum/grid-community` is imported (`import { Tree, TreeColumn } from '@bryntum/grid-community'`).
Without it: `Invalid type name "tree" passed to Column factory`.

**Locales:** for ES modules, import `@bryntum/scheduler-community/lib/Scheduler/localization/De.js` (it publishes
itself, together with Grid's and Engine's texts) and call `LocaleManager.applyLocale('De')` from
`@bryntum/core-community`. The files in `locales/` are UMD bundles for `<script>` tags. The locale is global to the
page.

**Ranges behind a row's bookings** (non-working time, blocked periods, the current-time line; M2). Community has no
`NonWorkingTime`, `TimeRanges` or `ResourceTimeRanges`, so we draw them ourselves:

- A `renderRow` listener puts a layer first in the row's time-axis cell (`row.getCell(scheduler.timeAxisColumn.id)`).
  The cell is `position: absolute`. The layer is absolutely positioned, with `pointer-events: none` and one element per
  range.
- Each range is clipped to `timeAxis.startDate` – `timeAxis.endDate` and placed with
  `getCoordinateFromDate(date, true)`. `true` asks for coordinates local to the time axis.
- Bookings render in a canvas in front of the rows, so they stay on top and keep their clicks. The ranges never take
  part in Bryntum's layout of overlapping bookings, and rows keep their height.
- Bryntum calls `renderRow` again whenever a row is recycled for another record (scrolling down), the infinite time
  axis shifts (scrolling sideways), the view preset changes, or a group is collapsed or expanded. The layer follows by
  itself.
- The first rows render before `scheduler.on(...)` runs. Attach the listener in the config's `listeners`, or call
  `refreshRows()` after `on`.
- The current-time line is a 2-pixel element in the same layer of every row. `refreshRows()` moves it; it repaints
  only the rendered rows, about 20.

**Snapping per drag.** `timeResolution` (`{ unit, increment }`) can be changed while the scheduler runs:

- Set it in `beforeEventDrag` and `beforeEventResize` from the dragged booking's type; that drag snaps to it.
- Set it back in `afterEventDrop`, `eventDragAbort` and `eventResizeEnd`.
- With `snap: true` the bar snaps while it moves, not only on the drop.
- Unit `hour` with increment 12 snaps to the browser's local midnight and noon; unit `day` snaps to local midnight.

**Not used:** `CrudManager` and `ProjectModel`'s load/sync protocol. Our REST API is the only contract
(`CLAUDE.md` §4.7).

## Where to look things up

- API docs: <https://bryntum.com/docs/> (for example
  [`Scheduler`](https://bryntum.com/docs/api/Scheduler/view/Scheduler) and
  [`AssignmentStore`](https://bryntum.com/docs/api/Scheduler/data/AssignmentStore)).
- Which tier has which feature: [feature availability](https://bryntum.com/docs/guide/Scheduler/basics/feature-availability).
  A plain-text copy for tools: <https://bryntum.com/products/scheduler/docs-llm/guide/Scheduler/basics/feature-availability.md>.
- Examples: <https://bryntum.com/products/scheduler/examples/>; plain JavaScript npm quick start:
  <https://bryntum.com/docs/guide/Scheduler/quick-start/javascript-npm>.
- Bryntum offers an MCP server (<https://mcp.bryntum.com/>) and agent skills (<https://github.com/bryntum/skills>) for
  version-specific API answers. They're not set up in this project.
- Inside the installed package: `scheduler.d.ts` (about 4 MB of typings; grep it to confirm a config or event exists in
  Community), `AGENTS.md` (usage notes), `licenses.md` (third-party licenses), `locales/`.
- Support forum: <https://forum.bryntum.com>.

## Verification log

| Date | Version | What | How | Result |
|---|---|---|---|---|
| 2026-12-02 | 8.0.2 | Package names, licenses, dependencies | npm registry metadata | Community packages are MIT; `-core` and `-enterprise` are Commercial; scheduler pins core, grid and engine at the same version |
| 2026-12-02 | 8.0.2 | `AssignmentStore`, Grid `Tree` and `TreeColumn`, async finalize on drop, resize and drag-create, `rootElement` for shadow roots, `De` locale, per-event `draggable` and `resizable` | grep of the typings and package files | All present in Community |
| 2026-12-02 | 8.0.2 | Feature tiers | Bryntum's feature-availability guide | Matches the lists above |
| 2026-12-02 | 8.0.2 | `<os-timeline>` (standalone bundle) against a fake API: tree, two-resource bookings, busy blocks, tooltip escaping, move with `If-Match`, conflict snap-back, a drop on a resource already in the booking, group rows, resource swap, delete, drag-create through the editor, a refused save, 412 reload, German, scrolling past the loaded window, `view` and `date` changes | Throwaway Playwright run, headless Chromium | **All pass**; no request to another host. Found: Bryntum refuses duplicate-assignment drops itself; `*Data` keys of `loadInlineData` are deprecated |
| 2026-12-02 | 8.0.2 | Runtime spike (spec §6.6): an event with two assignments on two tree rows; async finalize of drag, resize and drag-create (refused → unchanged, accepted → applied); a row swap changes only the dragged assignment; shadow DOM with the CSS, tooltip, menu and editor inside it; `validatorFn` on group rows; customized `EventEdit` with an async `beforeEventSave`; `De` locale; Font Awesome registered on `document.fonts` | Throwaway page, headless Chromium (Playwright 1.65) | **All pass.** Found on the way: Grid must be imported for `TreeColumn`; `StringHelper` is in core; the CSS check would load Font Awesome from cdnjs (we turn it off); class names are kebab-case |
| 2026-12-02 | 8.0.2 | M2 spike (M2 spec §10.5): ranges drawn in each row's time-axis cell from `renderRow`, in a shadow root, with 300 recycled rows, infinite scroll to February, presets `hourAndDay`, `dayAndWeek` and `weekAndMonth`, collapse and expand; a current-time line in every row; `timeResolution` set per drag in `beforeEventDrag` (30 minutes, 12 hours, 1 day) | Throwaway page, headless Chromium (Playwright 1.65), positions compared with `getCoordinateFromDate` | **All pass**: ranges within 0.01 px of the expected place after every step, each recycled row shows its own ranges, bookings stay on top, row heights unchanged, drops snapped to 09:30, 12:00 and midnight, no console errors |
