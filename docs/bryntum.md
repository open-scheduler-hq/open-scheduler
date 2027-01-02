# Bryntum Scheduler Community: what we know

Open Scheduler's UI is built on **Bryntum Scheduler Community**, the free MIT tier of Bryntum's components. This page
collects what we've checked about it, so nobody has to rediscover it. Add to the verification log at the bottom
whenever you confirm or disprove something.

Rules from [`CLAUDE.md`](../CLAUDE.md) §3: Community tier only; never the `-core` or `-enterprise` packages; never copy
paid-tier code; Bryntum is a peer dependency of our TypeScript packages.

## Packages and installing

| Package | Version checked | License | Notes |
|---|---|---|---|
| `@bryntum/scheduler-community` | 8.0.4 | MIT | What we use. Depends on the three below, each pinned to the same exact version. |
| `@bryntum/core-community` | 8.0.4 | MIT | Widgets, stores, `LocaleManager`, `Toast`, Font Awesome icons |
| `@bryntum/grid-community` | 8.0.4 | MIT | Grid features, including `Tree` and `TreeColumn` |
| `@bryntum/engine-community` | 8.0.4 | MIT | Scheduling engine used by the scheduler |
| `@bryntum/calendar-community` | 8.0.4 | MIT | `<os-calendar>` (M5 part D): an optional peer dependency, imported only by `@open-scheduler/elements/calendar`. Depends on core, grid, engine and scheduler at the same exact version, so a page with both views has one copy |
| `@bryntum/gantt-community` | 8.0.4 | MIT | `<os-gantt>` (M12): an optional peer dependency, imported only by `@open-scheduler/elements/gantt`. Depends on core, grid, engine and scheduler at the same exact version |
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
  which breaks themes, locales and shared state. Our packages take Bryntum as peer dependencies at `~8.0.2`, 8.0.2 or
  a later 8.0 patch, so a host on another patch installs without a conflict. The workspace installs and tests one
  patch exactly, 8.0.4 today. The peers' lowest patch rises only when our code needs a later one.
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
| `EventEdit` | the built-in booking editor in M1–M4; off since M5 part A, when the views open our form instead |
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

**Our form instead of `EventEdit` (M5).** The views configure `eventEdit: false` and open `<os-booking-form>` in
their dialog. The same form then serves every view and pages without one, checks each change with the server as the
user edits, takes plugins' field editors, and lays out what the booking type asks for (days, half days, a grid of
times). With the feature off:

- **Drawing and double clicks** still create a provisional event: Bryntum keeps it in the store and fires
  `eventAutoCreated({ eventRecord, resourceRecord })` for both. Only a double click fires `beforeAutoCreate` first, and
  only drawing fires `beforeDragCreate`, so a flag set in each tells them apart. `beforeDragCreateFinalize` still runs
  for drawing, and `finalize(false)` there (on group rows) creates nothing. We open the form from `eventAutoCreated`;
  closing it unsaved removes the event.
- **A double click's start** is the pointer's time floored to the time axis resolution (`autoCreate.snapType`), so a
  click a pixel before the hour starts at the hour before. At 100 px a day an hour is 4 px: tests click at half past.
- **Enter on a focused bar** does nothing by itself: `EventNavigation` calls `onEventEnterKey`, which only
  `EventEdit` chains. We listen to `eventKeyDown` (fired for keys while bars are selected; a click selects and focuses
  a bar) and open the form for `resolveEventRecord(event)`, the focused bar.
- **The event menu's `editEvent` item** comes from `EventEdit`, so it goes too; we add our own (`editBooking`) in
  `eventMenu.items`, with an `onItem` handler, and hide it where the user may not update. `eventDblClick` opens the
  form on a bar.
- **A removed event fades out** for about 200 ms (the bar gets `b-removing`). A drag started on the fading bar does
  nothing, as after any removal, so a test waits for the class to go.

What follows about the editor is what we learned while the views used it, kept for reference.

**The editor (`EventEdit`, M1–M4, no longer used by the views):** `items: { nameField: null, resourceField: null, myField: { type: 'combo', name:
'bookingTypeId', … } }` removes and adds fields; a field's `name` binds it to the event record's field of that name.
`beforeEventSave({ eventRecord, values, context })` takes `context.async = true` and `context.finalize(ok)`;
`finalize(false)` keeps the editor open. `values` holds the editor's values (dates as `Date`, plus `duration`).
Drag-create opens the editor on a provisional event (`eventRecord.isCreating`), which Cancel removes. Values set on
that event in `beforeDragCreateFinalize` (`eventRecord.set({ … })`, also data fields the model doesn't define, such as
our `amount`) show up in the editor's fields. A double click on an empty spot opens the editor on a provisional event
too: Bryntum fires `beforeAutoCreate` (preventable, with `resourceRecord`), then calls `createEvent` and `editEvent`.
Return `false` from `beforeAutoCreate` to create nothing (we do on group rows, and when the user may not book in the
workspace). A feature turns off and on at runtime through its `disabled` property: we configure
`eventDragCreate: { disabled: true }` and set `scheduler.features.eventDragCreate.disabled` after each load, from
whether the user may book (M3). Vetoing later, in `beforeEventEdit`, would leave the new
event's assignment in the store, because `editEvent` makes it before firing that event. The editor is created once and
reused: `beforeEventEditShow` hands over `editor.widgetMap`, whose fields take listeners with `field.on('change', fn)`;
the `change` event carries `userAction: true` only when the user changed the value, not when the editor loads a record.

**The editor's date and time fields** (M2–M4; most of it holds for the widgets on their own, below):

- `widgetMap` has `startDateField`, `startTimeField`, `endDateField` and `endTimeField`. Each date field is partnered
  with the time field of the same `name` (`startDate`, `endDate`); the pair holds one full `Date`.
- Changing the start moves the end to keep the duration, and sets `endDateField.min` and `endTimeField.min` to the
  start; changing the end recomputes the duration. Set the start first, then the end.
- A partnered date field keeps its current time when the user picks or types a date; setting `value` in code takes the
  given `Date`'s time. It's invalid only when `value < min` (equal is fine), compared as full date and time.
- `values` keeps a date whose time field alone is hidden: it drops a name only when every field with that name is
  hidden.
- Bryntum sets the time fields' `step` from `scheduler.timeAxisViewModel.timeResolution` (units hour and minute only)
  right after `editor.show()`, which is after `beforeEventEditShow`. A step set in that listener gets overwritten. The
  show runs synchronously (except for drawer editors), so set it in a `queueMicrotask` from the listener.
- `TimeField` (8.0.2) renders `<bry-time>`, a custom element with an `<input>` each for the hour and the minute and an
  AM/PM `<button>`. Its `value` attribute holds what it shows, after the partnered date field's text
  (`01/18/2027 9:00 AM`): the simplest thing for an end-to-end test to read. `Shift+ArrowUp` and `Shift+ArrowDown`,
  like the step triggers (`b-step-trigger`), step the whole value by `step`; plain arrows change the focused segment,
  by the step's magnitude when the step's unit is that segment's.
- A `DateField`'s `Shift+ArrowUp` and `Shift+ArrowDown` step a day even without a `step`; its step triggers show only
  with one.
- Every widget with a `ref` carries it on its element as `data-ref`, such as `[data-ref="startTimeField"]`.
- `save()` checks `editor.isValid` before it fires `beforeEventSave`. At `finalize(true)` Bryntum reads the fields
  again and writes them to the event, `duration` included (`updateRecord` → `record.set(values)`).

**Event menu items:** `editEvent`, `showDetails` (shown in 8.0.2 even for editable events, although the docs say
otherwise), `unassignEvent` (only for events with several assignments), `copyEvent`, `cutEvent`, `deleteEvent`; set
one to `false` to remove it. `processItems` returning `false` shows no menu. `beforeEventDelete`: return `false`, then
call `context.finalize(ok)` when the asynchronous decision is made; `finalize(true)` removes the event and its
assignments.

**Our own menu items** (approve, decline, cancel): a new key in `eventMenu.items`, `{ text, icon, weight, onItem({
eventRecord }) }`, adds an item. Edit sits at weight 100 and Delete at 500 (with a separator), so ours use 200–220.
`processItems({ eventRecord, items })` gets the items for this one showing as `MenuItemEntry` values (a config object,
`true`, `false` or `null`). Setting `item.text` and `item.hidden` there changes only that showing, so we set both every
time: the text follows the element's language and `hidden` follows the booking's `status` and what the user may do
with it (M3). Bryntum shows no menu when none of its items is visible (`ContextMenuBase.hasActiveMenuItems`), so
hiding every item is enough; `processItems` returning `false` skips the menu outright. Bryntum's own icon font has
`b-icon b-icon-check`, `b-icon-close`, `b-icon-remove-circle` and `b-icon-trash` (Delete's).

**Plugins' menu items** (M4 part C): `processItems` may also add items, as new keys of `items` (ours are `osPlugin0`,
…), with `{ text, weight, separator, onItem }`. They sit at weight 600 and up, after Delete, and the first has
`separator: true`. Bryntum draws a separator only above an item that isn't the first visible one
(`.b-separator:not(.b-first-visible-child)`), so a viewer's menu of plugin items alone starts without a line. A string
`text` is encoded by `MenuItem` itself ("The text is automatically HTML encoded"); an object `text` would be DOM
config. So a plugin's label goes in as a plain string, encoded once.

**Features that change data only in the browser,** which we turn off because every change must go through our API:
`cellEdit` (renames rows in the tree column), `cellMenu`, the schedule menu's `addEvent`, the event menu's
`unassignEvent`, `copyEvent` and `cutEvent`, and Ctrl-drag copying.

**Loading data:** `project.loadInlineData({ resources, events, assignments })`. The older `resourcesData`,
`eventsData` and `assignmentsData` keys still work in 8.x but log a deprecation warning (removed in 9.0).

**Busy blocks and other read-only bars:** per-event `draggable: false` and `resizable: false` fields, plus `cls` for
styling. A per-event `readOnly: true` does more (read in the 8.0.2 sources): drags and resizes don't start, the Delete
key skips the event, the editor opens read-only (titled "Information", its buttons hidden), the event menu hides Edit
but only *disables* Delete, and the bar gets the class `b-read-only`. `readOnly` is about the UI only: `record.set()`
still changes the record. A booking the user may not update (M3) is read-only this way, and our `processItems` also
hides Delete without the `delete` permission.

**Bars that are no booking of the user's (M3 part B):** busy blocks, private blocks (`cls: 'os-private'`) and other
workspaces' bookings (`cls: 'os-other'`) carry `readOnly`, `draggable: false` and `resizable: false`, and our own
`kind` field (`private` or `other`; busy blocks keep `busy`). On top of what `readOnly` does, our listeners refuse them
everywhere: `beforeEventEdit` returns false (so no read-only editor either), `processItems` returns false (no menu),
the drop, Delete and status handlers skip them. A private block's id is the server's name-based block id; another
workspace's booking keeps its own id, and gets assignments only on this tree's rows, since Bryntum has no row for its
other resources. Our stylesheet in the shadow root styles them (`.b-sch-event.os-private`, `.b-sch-event.os-other`,
since `cls` lands on `.b-sch-event`). A host page's CSS can't reach in, but custom properties inherit through the
shadow boundary, so hosts restyle them with `--os-private-color`, `--os-private-border-color`,
`--os-private-text-color`, `--os-other-opacity` and `--os-other-text-color` (checked end to end in `privacy.spec.ts`).
Another workspace's bar fades its fill only, not the bar (`opacity` faded its text too, to about 3:1 in dark mode): our
own `background-color` from `--b-primary` and `--b-mix`, as the tonal style's, and a text of its own. Calendar's entry
(`.b-cal-event-wrap.os-other`) does the same in each view: it makes the day view's `.b-cal-event-body` transparent so
the fill shows through it, and has the all-day bar's `.b-cal-event-desc` inherit the text color.

**Text contrast of the workspace's own entries:** Bryntum's text for them is 60 % or more of the type's color, which
reads at about 3:1 on a very light or very dark one, and Calendar fades every all-day bar to 0.8. Our stylesheets set
the text through Bryntum's own properties, as the type's color mixed 45 % into black or white (`--b-opposite`):
`--b-sch-event-color` on `.b-sch-event-wrap.b-style-tonal`, and `--b-calendar-solid-bar-color` and
`--b-day-view-event-color` on Calendar's `.b-colorize` elements. Calendar's `--b-calendar-solid-bar-opacity` is 1, and a
request (`os-pending`) isn't faded as a whole either. Selected, a bar or block keeps that text on a tint of half the
type's color (38 % in dark mode): `--b-sch-event-selected-background`, `--b-calendar-solid-bar-selected-background`
and `-color`, `--b-day-view-event-selected-body-background` and `-color` (Bryntum's white on the type's color read at
about 3:1 for yellow). That holds 4.5:1 for any type color, light and dark, at rest, waiting and selected
(`test/other-bars.test.ts`); hovered, only a white type on a dark timeline falls short (4.4:1).

**A timed entry's block in the day and week views:** Bryntum paints its body (`.b-cal-event-body`) opaque over
`.b-cal-event`, so a background image on `.b-cal-event` doesn't show there. A request's and a tentative booking's hatch
go on the body for the workspace's own entries; another workspace's body is transparent, and its entry's hatch shows
through.

**Per-event classes and our own fields:** an event's `cls` is a `DomClassList`; Bryntum copies it (`internalCls`) into
each render, onto `.b-sch-event`. A booking that waits for approval has `cls: 'os-pending'`, and after it's approved
`record.set({ cls: '' })` takes the class off again (checked end to end in `approvals.spec.ts`). Several classes go
in one string, separated by spaces: a pending occurrence of a series has `cls: 'os-pending os-occurrence'`, and each
lands on `.b-sch-event` (checked end to end in `series.spec.ts`). Fields the model
doesn't define, such as `status`, `busy`, `kind` or `bookingTypeId`, are stored by `set()` and read with `get()`.

**The event tooltip after a drop:** `DragBase` turns `eventTooltip` off at the end of every drop, ours included after
its async finalize, and back on 200 ms later. A pointer that stayed on the bar gets no tooltip until it leaves and
comes back, so an end-to-end test that hovers right after a drop retries the hover (`expect(...).toPass()`).

**A focused bar's tip:** Bryntum turns a focus from the keyboard into a `pointerover` (`pointerType: 'focus'`), which
shows the tip, but no blur into a `pointerout`: the tip stays until the pointer crosses the schedule. We hide it on
`focusout`, unless the pointer is on the bar (`#leftBar`, checked in `tips.spec.ts`).

**A tip that fades still caught the pointer:** as a drag starts, Bryntum hides the bar's own tip, which fades for 0.3 s
over the row above. `Widget.hide` means it to let the pointer through (`b-hiding`), but its rule for
`.b-float-root > .b-floating` wins, and `EventDrag` takes a pointer over the tip for one outside the timeline: a bar
dropped one row up in that time went back without a word. It happened where the tip was already there as the bar was
pressed: after a moment on the bar, or right after a resize that asked first, whose bar gets the focus back, and with it
a tip that follows the pointer at once. Our rule in `styles.css` lets the pointer through (checked in `tips.spec.ts`).

**Days in the tips:** every tip writes a time with the preset's `displayDateFormat`, so a day reads "Dec 21, 2026
12 AM", and a bar over whole days ends at the next midnight. A format without hours isn't enough: the tips of drag,
resize and draw would each treat the end differently (`getFormattedEndDate` in `DragBase` alone takes a day off). Where
the time resolution is a day or half a day, we make the text ourselves: `generateTipContent` of `scheduleTooltip`, and
`tooltipTemplate` of `eventDrag`, `eventResize` and `eventDragCreate`, whose `startClockHtml` then names the whole span
(`#sayDays`). `.b-sch-clock-text` is `nowrap` in a tip of a fixed width: we let it wrap.

**A dragged bar's end:** a drag adds the bar's length to its new start in milliseconds of the browser's own zone
(8.0.3 sources; Calendar's too). In a browser whose clocks change on the way, a bar from 10:00 to 11:00 the next day
would end at 12:00, and in a browser elsewhere at 11:00. We send the end by the workspace's clock instead, whatever zone
is shown (`TimelineController.draggedEnd`), and the drag's tip says that one; `getFormattedEndDate` writes it, which
isn't in the typings. A resize sends what the user let go of.

**HTML escaping:** tree cells and combo list items are escaped by Bryntum, also when the tree column's `renderer`
returns a list of strings and elements (a long name on a narrow timeline, `syllables.ts`). Our own `eventRenderer`
and tooltip templates must escape with `StringHelper.encodeHtml` (from `@bryntum/core-community`). A string the
`eventRenderer` returns is HTML, so markup of our own can go around the escaped text: an occurrence's bar is
`<span class="os-repeat" aria-hidden="true">↻</span>` and then its name.

**A second line on a bar** (a plugin's `barText`, M4 part C): `.b-sch-event-content` is a flex row
(`display: flex; align-items: center; gap: 0.5em`), so markup after the name becomes a column beside it. A bar with a
plugin's line puts the name and the line in a flex column of our own (`.os-bar-lines`), which Bryntum centers
vertically; both lines fit the default bar height. `scheduler.refreshRows()` renders the rows on screen and their bars
again, through `eventRenderer`: the element calls it when the registry or the server's plugins change, and waits while
a bar is dragged or resized or the editor is open.

**The toolbar** (M4 part C) is our own markup before the scheduler's container, not Bryntum's `tbar`: a row of buttons
whose texts go in with `textContent`, hidden when it has none, so a page without plugins looks as before. The two share
a flex column of our own inside the shadow root (`.os-frame`, `height: 100%`), where the scheduler's container takes the
rest (`flex: 1 1 auto; min-height: 0`), so the timeline shrinks to make room. The column isn't `:host` itself: a page's
`display` on the element wins over the shadow root's, and with `display: block` the timeline then overflowed the element
by the toolbar's height (with `grid`, the toolbar stretched).

**The column needs `min-width: 0`.** With `infiniteScroll`, Bryntum sets the time axis's whole width on each row and its
time axis cell as an inline style: 12,800 px in the demo's week view, many screens wide, clipped by the scroller. When a
page makes the element `display: grid` or `flex`, `.os-frame` is a grid or flex item, and such an item is at least as
wide as its content's min-content width by default (`min-width: auto`). The column then grew to 13,021 px and the
time axis with it; under `flex` it kept growing, to 141,038 px. The timeline was no longer inside the element, and it
showed some other weeks than the one asked for. `min-width: 0` lets the column be as wide as the element, as under
`block`. CI found it after part C's fixes: locally, the wide view still happened to include the week asked for, and
the test then checked only heights; it checks the sides now, under `block`, `inline-block`, `grid` and `flex`. Bryntum also
gives the scheduler an inline `min-height: 10em` (140 px), so in an element shorter than the toolbar and 10em, the
timeline reaches below it, whatever the `display`.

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
- The event's `source` is the grid's row manager, not the scheduler: `renderRow` is relayed from it without replacing
  `source`. Reach the scheduler through your own reference. Rows that render while the scheduler is being built hold no
  data yet; loading the data renders them again.
- The current-time line is a 2-pixel element in the same layer of every row. `refreshRows()` moves it; it repaints
  only the rendered rows, about 20. `<os-timeline>` repaints just its own layers every minute instead, so a bar being
  dragged is never rendered again mid-drag.

**Hover text for ranges** (the `scheduleTooltip` feature, over empty schedule):

- `getText(date, domEvent, resourceRecord)` returns a message that shows under the default time text. It goes in as
  **HTML**, so encode it. `ScheduleTooltipConfig`'s typings lack it; we assign it on the feature instance.
- `date` is rounded down to the time resolution; `scheduler.getDateFromDomEvent(domEvent)` (no rounding method) gives
  the time under the pointer.
- The tip's content is generated again only when the rounded date or the resource changes.
- The tip's element has the class `b-sch-schedule-tip` (`ScheduleTooltip`'s `cls`), inside the element's shadow root;
  an end-to-end test finds it as `os-timeline .b-sch-schedule-tip`.

**Snapping per drag.** `timeResolution` (`{ unit, increment }`) can be changed while the scheduler runs:

- Set it in `beforeEventDrag` and `beforeEventResize` from the dragged booking's type; that drag snaps to it.
- Set it back in `afterEventDrop`, `eventDragAbort` and `eventResizeEnd`.
- With `snap: true` the bar snaps while it moves, not only on the drop.
- Unit `hour` with increment 12 snaps to the browser's local midnight and noon; unit `day` snaps to local midnight.
  `TimeAxis.roundDate` rounds relative to the axis start, which is local midnight for day-based presets; unit `day`
  counts calendar days across daylight-saving changes.
- A view preset change resets `timeResolution` to the preset's own (`scheduler.viewPreset.timeResolution`). Listen to
  `presetChange` to set yours again. `beforeDragCreate` fires before drawing starts, in time to set the resolution for
  drawing.
- Typings: `scheduler.timeResolution` is a getter and setter for `{ unit, increment }` or a number;
  `beforeEventDrag` and `beforeEventResize` carry `eventRecord`; `Row.getCell(columnId)` (from
  `@bryntum/grid-community`) returns the cell element.

**Setting an event's times (the engine).** Community's scheduling engine holds changes to `startDate`, `endDate`
and `duration` as pending until `project.commitAsync()` works them out, and the commit starts with `await delay(0)`.
So a `set` right after `finalize(true)` of the editor, a drop or a resize joins Bryntum's own pending change:

- When all three are pending, the engine computes `endDate = startDate + duration`. The editor's save makes all three
  pending (its values carry `duration`), and `Model.set` compares a new value with the committed one, not the pending
  one. A server version set right after an editor save therefore lost its end to the editor's duration: a day type's
  booking ended on its last day.
- A start that is pending by itself keeps the duration, so the end moves with it, unless it was proposed with
  `keepDuration` false (`setStartDate(date, false)`). `set({ startDate, endDate })` fills in the duration between the
  two (`TimeSpan.inSetNormalize`).
- What Bryntum writes on its own: a drop sets `startDate` (keeping the duration) and commits; a resize calls
  `setStartDate` or `setEndDate` with `keepDuration` false and commits; the editor sets its values, as above.
- `putTimes` (`js/elements/src/times.ts`) waits for `project.commitAsync()`, then calls `setStartDate(start, false)`
  and `setEndDate(end, false)`, and commits. Its tests run Bryntum's own `ProjectModel` under happy-dom.
- `suspendRefresh()` and `resumeRefresh(true)` stack, and the editor's save uses them too. A pair around
  `finalize(true)` and `putTimes` makes the bar redraw once, with the server's times, instead of first showing the
  editor's.

**Data that changes while the user works (live updates, M3 spec §6.6).** `<os-timeline>` puts other people's changes
into the stores as they come, the way it puts the server's answer to an edit: `eventStore.add` and `remove`,
`record.set(fields)`, `putTimes` for the times, and assignments added and removed by id. A bar whose changes would
fight the user's is held until the user is done. These are the events that tell when (8.0.2 sources):

- **Drags:** `eventDragStart` fires once a drag has started (past the drag threshold), with `eventRecords`; a press
  that never moves fires nothing. A started drag ends in `afterEventDrop` (valid or not; after an async finalize, once
  `finalize` was called), `eventDragAbort` (Escape, a lost focus) or `eventDragReset` (the drag helper resets after a
  started drag). We hold on the first and let go on whichever end comes first.
- **Resizes:** `eventResizeStart` (with `eventRecord`) and `eventResizeEnd` (with `changed`). Its `cleanup` is
  "always called on drop or abort", so every resize that started ends in `eventResizeEnd`, after an async finalize.
- **A new width in the middle of one** (8.0.3 sources): on every move Bryntum reads the date under the pointer off the
  axis as it is at that moment, and a drag's length is that date less the one under the pointer when it began. When
  the axis got another scale meanwhile, or another place on the page, the bar jumps, by months in a year. So the days
  of a week and a year, which share the width, get a new one only once the bar is let go. Nothing in Bryntum guards
  against it. We end the gesture (`src/gesture.ts`): `features.eventDrag.drag` is a `DragHelper`, and
  `features.eventResize.dragging` and `features.eventDragCreate.dragging` are a `DragContext` while one is on; both
  have a documented `abort()`, which does what Escape does. How far a drag is (`drag.context.started`, `.finalizing`,
  `.aborted`) isn't in the typings; Bryntum's own abort on a lost focus reads the same. An aborted drag slides back to
  the **pixels** it came from, so `refresh()` right after puts it on its days. We look when the axis gets a new width
  (a `ResizeObserver` runs after Bryntum took the width over, measured for a narrower window and a narrower element),
  and on every `pointermove` before Bryntum does, since a timeline the page moves keeps its width. A drop without
  another move is right as it is: Bryntum takes the days its last move showed.
- **The editor:** its popup fires `hide` however it closes: save, delete, cancel, `editor.close()`, Escape or a click
  outside (EventEdit itself listens to it, `onEditorHide`). `afterEventEdit` fires only for the save, delete and cancel
  buttons, so we listen to `hide`.
- Bryntum expects data to change during a drag: after an invalid drop it redraws by itself "if underlying data was
  changed while drag was ongoing (e.g. web socket push)" (`DragBase.triggerAfterDrop`). We hold the dragged bar anyway,
  so its record doesn't change under the drag or its finalize.
- `record.set(fields)` keeps the fields the new values leave out. A bar that changes kind (a booking that turns
  private) is therefore removed and added again, so no `kind`, `label` or class of the old kind stays.

**Widgets on their own (`<os-booking-form>`, M5).** The spike built the form from Core's widgets (`Container`,
`DateField`, `TimeField`, `Combo`, `NumberField`, `Checkbox`, `TextAreaField`) in its own shadow root, which may sit
inside a modal `<dialog>` in another element's shadow root. The form as built uses only `DateField` and `TimeField`, so
dates and times follow the locale, and native controls for the rest, which keeps it light and easy for hosts and tests
to drive:

- **Floating parts** (the date picker, a combo's list) go to a `.b-float-root` Bryntum creates inside the widget's own
  shadow root, not in `document.body`. So they're in the dialog's top layer, above it, and take clicks; nothing needs
  `floatRoot` or `rootElement`.
- **Escape** closes an open picker and not the `<dialog>`, when the picker has the focus (opened from its trigger).
  Opened from the keyboard (ArrowDown in the field), the focus stays in the field, and the Escape reaches the
  `<dialog>`, which closes. The form therefore catches Escape in the capture phase on its shadow root while a field
  has `b-open` (its picker is showing), calls `hidePicker()` and prevents the default; Chromium then fires no
  `cancel` on the dialog.
- **Widgets added and destroyed** (the custom fields when the type changes) leave nothing behind in Bryntum's widget
  registry.
- **A multi-select `Combo`** (chip view) opens from its trigger (`.b-icon-picker`), not from a click in its input.
  Selectors for tests: `.b-date-field .b-icon-calendar` opens the date picker; its days are `[role=gridcell]`; a
  combo's options are `.b-list-item`.
- **The time axis's name for screen readers** (8.0.3): `TimeAxisColumn.updateHeaderAriaLabel()` writes "Time axis showing
  … to …" on the first paint, before an infinitely scrolling view is where it opens, and again only on another locale or
  as a cell of the axis gets the focus, in the preset's `displayDateFormat` (`HH:mm` in our year). We put our own in its
  place on the column and call it whenever the days on screen change, with Bryntum's words for each language. The
  column's listener for another locale keeps Bryntum's method, so ours is called again after a change of language.
- **Name a field through its `ariaLabel` config.** A `DateField` renders its `<input>` again when its value changes,
  which drops attributes set on the element (`input.setAttribute('aria-label', …)` lasts until the first change).
  `TimeField` puts `ariaLabel` on `<bry-time>` and adds its own text: "Start 9:00 AM.", and "Start 9:00 AM - hour."
  while the hour has focus. That text can lag a change, so a test checks only the name at its start.
- **A read-only `TimeField`** ignores typing and arrows, although `<bry-time>`'s inner inputs aren't `disabled`.
- **`TimeField` steps** from its triggers (`.b-icon-angle-left`, `.b-icon-angle-right`) by its `step`; `ArrowUp` in
  the hour input adds an hour.
- **Not under happy-dom:** constructing a widget there throws (`Right-hand side of 'instanceof' is not an object`).
  The form's logic is therefore a headless model tested in Node, and its widgets are tested in Chromium.

**Filtering a tree store** (M5 part C, the filter). `store.filter({ id, filterBy })` on the resource store, a tree:

- `filterBy` is asked for every node, group rows too. A node shows when it matches or when any node below it does,
  so a match keeps its path and a group whose rows all fail goes. Our group rows answer false and live by their rows.
- `reapplyFilterOnAdd` and `reapplyFilterOnUpdate` (off by default) make an added record, an updated one and a new
  `data` load refilter; without them only `store.filter()` (no arguments) reapplies. A row filter that reads the
  row's bookings needs that call after the bookings change, since those changes are the event store's.
- **During a drag** the event store doesn't change: nothing until the drop's finalize, and nothing for an aborted
  drag. A filter therefore applies after the drop, once the server answered.
- **Filtered-out records are still there:** `getById` finds them, `allRecords` lists them (`records` doesn't), and
  `traverse(fn, undefined, false, { includeFilteredOutRecords: true })` visits them. We read a row's bookings from the
  assignment store's `allRecords`, so a filter reads what's hidden too.
- **The filter function is kept and reapplied by Bryntum** on an add or an update. Ours closes over the bookings by
  row as they were when we set it, so we set it again (same `id`, which replaces it) after each change of the event or
  assignment store, in a microtask, so one live change refilters once.

**Regrouping the rows** (M5 part C, "Group by"). `resourceStore.loadDataAsync(rows)` swaps the tree's rows and keeps
the event and assignment stores: assignments point at resource ids, so the bars follow their resources into any tree.
A group row needs an id of its own, and a resource keeps its id as its row's. The expanded state of each node comes
from the data's `expanded`, so we keep each grouping's collapsed group ids ourselves and put them in the rows we load.
`expandAll()` and `collapseAll()` come with the Grid's Tree feature, which a tree store turns on.

**A bar that loses its last row goes.** The event store's `removeUnassignedEvent` (on by default) removes an event
when its last assignment is removed. A booking moved to another resource elsewhere arrives as a new assignment and a
stale one, so removing the stale one first loses the bar. Adding the new one first doesn't work either: a drag moves
its assignment to the new resource in place, keeping the old id, and a second assignment of the event to the same
resource throws `Duplicate assignment`. So we turn the flag off while a bar's rows change (Bryntum reads it at each
removal; it isn't in the TypeScript types), remove the stale rows, add the server's, and turn it back on.

**The day and year views.** `hourAndDay` gives 24 hour ticks for a day's span. For a year we build our own preset:

```ts
{ id: 'os-year', tickWidth: 3, mainHeaderLevel: 0, shiftUnit: 'year', shiftIncrement: 1,
  timeResolution: { unit: 'day', increment: 1 },
  headers: [{ unit: 'month', dateFormat: 'MMM YYYY' }, { unit: 'week', dateFormat: 'WW' }, { unit: 'day', dateFormat: ' ' }] }
```

- **The week's header is ours** (`weekHeader`): `dayAndWeek` writes "w." in German too, and where weeks start on Monday
  it takes the month from a date worked out from the ISO week, "w.01 Dez 2027" over the week from January 4, 2027.
- **The lowest header row sets the tick**: with weeks at the bottom the ticks are weeks, whatever `timeResolution`
  says. Day ticks need a day row (`b-lowest`), which we keep empty.
- **The span is rounded to the main header row's unit** (`mainHeaderLevel`, by default the middle row): with weeks
  main, a year from January 1 starts on the Sunday before. With the month row main it's January 1 to January 1,
  365 ticks.
- **Ticks narrower than the view stretch** to fill it (3 px asked, 3.09 px drawn on a 1,145 px axis); wider ones
  scroll (`tickSize = 10` gave a 3,710 px scroll width). With `infiniteScroll` nothing is stretched, so a year's days
  (`yearDay`), and a week's that share the axis (`weekDay`), are given their width by `scheduler.tickSize`, on every
  resize.
- **A scroll to a day lands up to 1.4 px beside it**, and `visibleDateRange` says so: a few minutes before midnight.
  `os-view-change` takes an edge within 2 px of a midnight for that midnight (`midnightNear`), so a page can ask whether
  a day is on screen.
- **Bryntum zooms by itself**: the wheel with Ctrl (a trackpad's pinch sends the same) and a double press on a head of
  the axis change the tick's width and the preset, while our toolbar still names the view. Both are off
  (`zoomOnMouseWheel`, `zoomOnTimeAxisDoubleClick`). The first also kept the wheel from the browser's own zoom.
- **Fitting also gives each step of `timeResolution` a pixel** (`TimeAxisViewModel.calculateTickSize`): with a
  resolution of a minute, a day is 1,440 px at the next layout. `suppressFit` switches all fitting off, which every
  view wants: a drag sets the resolution to its type's, and with a type booked by the minute, a fitted year of 1,205 px
  was 525,600 px wide for a moment when the window's width changed while the bar was held.
- **`infiniteScroll` builds its span from the width** (about five times it on either side of the date): made 1 px wide,
  as in a tab in the background, it holds a few days, and the axis stands somewhere else once the element gets its
  width. `checkTimeAxisScroll` moves the span once less than one width is left on a side (`bufferCoef` ×
  `bufferThreshold`), so an axis that gets three times as wide is near its end all at once, and `maintainVisibleStart`
  then scrolls to a place the elements aren't long enough for yet: the view lands months away. Our `SteadyScheduler`
  answers both settings by the screen's size, which stays as a window is dragged, so another width never moves the span.
  A window moved to another screen changes that size too, so every screen counts as at least 3,840 px wide. Beyond
  10,000 ticks Bryntum logs "Configured date range will result in a too long time axis…": five such screens of the
  year's 3 px days are more, so the screens ready are cut to what 9,000 ticks take. It says so only on the next change,
  as it counts the ticks it has before it makes new ones; and `calculateInfiniteScrollingDateRange` runs for a new
  preset while the scheduler still has the old one, so ours counts by the preset it's given. As a class
  of its own it isn't found by `bryntum.query('scheduler')`; `bryntum.query('scheduler', true)` takes subclasses too.
- **A scheduler made while its element is hidden** (`display: none`) has one tick, stretched to the axis's width once
  it's shown (`tickSize` 1,105 px where the preset asks for 40), until the first `scrollToDate`.
- **Hidden in the middle of a `scrollToDate`** and shown again, the axis has its scroll position back, but Bryntum
  still draws the place it computed at position 0: the header is empty, `visibleDateRange` is weeks off, and another
  `scrollToDate` to the same day does nothing, since the position is right. A pixel's scroll before it helps. We scroll
  again whenever the axis gets its width back before the view was placed.
- **Its scrollbar under the days doesn't follow the system's in a shadow root.** Where scrollbars take no room (a Mac
  with a trackpad, or a tab opened in the background, where nothing can be measured), Bryntum lays its own over the
  rows (`b-overlay-scrollbar`), out of the pointer's reach but for 1.5 s after a scroll. When that changes, it looks for
  that class with `document.querySelectorAll`, which doesn't find ours: the bar was there and couldn't be pressed.
  `styles.css` gives it a look and a place of its own instead (`tests/scrollbar.spec.ts`).
- **`infiniteScroll` can change on a live scheduler.** With it on, `setTimeSpan` widens the span to a buffer of
  years (4,207 days asked for one year); off, the span is the one set. Switching back on and to `dayAndWeek` works.

**Not used:** `CrudManager` and `ProjectModel`'s load/sync protocol. Our REST API is the only contract
(`CLAUDE.md` §4.7).

## Calendar and Grid (M5 part D)

What the part D spike found in 8.0.2 (a throwaway page, both widgets in a shadow root, driven by Playwright):

- **CSS:** Calendar renders the same with `scheduler.css`, `calendar.thin.css` (95 KB) and one theme as with
  `calendar.css` (457 KB), which repeats the Scheduler's rules. The calendar adds the thin file to what the elements
  already inline. The theme files of both packages are byte for byte the same.
- **Calendar's stores are its own** (`EventStore`, `ResourceStore` and `AssignmentStore` are exported by the
  calendar's package). The models take the same data as the Scheduler's, assignments included.
- **An event with two assignments shows once** in the day, week and month views.
- **The async veto works:**
  - `beforeDragMoveEnd` and `beforeDragResizeEnd` are awaited (`CalendarDrag.js`, `await client.trigger(...)`).
  - While the promise is open, the entry stays where it was dropped.
  - `false` puts it back. `true` sets the dates on the real record.
  - The event has `eventRecord` (the real record, not yet changed), `proxyEventRecord`, `newStartDate` and
    `newEndDate`. `resourceRecord` is empty outside resource views, which are paid.
- **Drawing:**
  - `beforeDragCreateEnd` is awaited too. While its promise is open, the drawn entry stays in the view, though not
    in the store. `false` removes it.
  - **The drawn entry is rendered once**, at the drag's first move, so changing its record in `beforeDragCreateEnd`
    shows nothing. `features.drag.newName` can be a function: it's called with the record just before that render, and
    what it returns is the name; a color it sets on the record shows too. Unset, the name is the locale's "New event".
    Later changes are ours to draw: `<os-calendar>` writes the name, color and label of the type picked in the form
    into the entry's element (`.b-cal-tentative-event`).
  - **`beforeAutoCreate` fires for a drag-create too**: at its start, with `domEvent.type` `mousemove`, and
    `startDate` equal to `endDate`. Returning `false` there stops the drawing.
  - A double-click fires it with `dblclick` and a one-hour range (`autoCreate.duration`). So we veto only
    `dblclick`, and open our form instead.
- **All-day entries:** dragging one gives local midnights, with the end exclusive, and keeps `allDay`.
- **`dateRangeChange` fires on the first render.** The ranges are week-aligned from the locale's `weekStartDay`:
  - week: 7 days;
  - month: 6 weeks;
  - year: 54 weeks, under the 400-day limit;
  - agenda with `range: 'month'`: the calendar month (the default `range` is `year`).
- **The event tooltip opens on a click** by default (`showOn: 'click'`). We set `showOn: 'hover'`, as on the
  timeline.
- **`eventMenu`:** items set to `false` don't show. `processItems` returning `false` shows no menu.
- **`tbar: null`** removes Calendar's own toolbar (navigation and mode picker); ours takes its place.
- **Grid:**
  - `sort: 'start'` sorts at first. `filterBar`'s fields can use a `filterable` function, and combine with our own
    store filter, which has its own id. Clearing a field leaves ours.
  - `cellMenu` shows only our items when Grid's own (`removeRow`, `cut`, `copy`, `paste`) are `false`.
  - The header menu has Columns, which is the column picker, plus hide, resize and sort.
  - **Store filters don't apply to rows added or changed later**, unless the store has `reapplyFilterOnAdd` and
    `reapplyFilterOnUpdate`, as on the Scheduler.

### What `<os-calendar>` and `<os-list>` use

What we use of Calendar Community, and what building the two elements found beyond the spike:

- **Calendar's config:** `mode` (one of the five), `date`, `weekStartDay` from the locale (0 in English, 1 in German;
  it's not in the typings, so it goes through a cast), `modes.agenda.range: 'month'`, `tbar: null`,
  `sidebar: false`, and the event store's `reapplyFilterOnAdd` and `reapplyFilterOnUpdate`. Our filter is one store
  filter with its own id, as on the timeline.
- **Entries:** `eventRenderer` is a setting of each mode, so it goes in `modeDefaults`. A string it returns is
  HTML-encoded unless the record's name looks like HTML, so we return a DomConfig, `{ class, html }`, with the name
  encoded by `StringHelper.encodeHtml` and the plugins' line under it.
- **Classes Calendar puts on entries:** `b-past-event` fades an entry that has ended, `b-read-only` marks a read-only
  one, and `b-all-day` an all-day or multi-day one, which sits in the all-day row. The type's colour comes through
  `--b-primary`.
- **All-day:** an event's `allDay` field puts it in the all-day row. We set it when an entry runs from midnight to
  midnight in the workspace's zone (always for a `day` type), since Calendar shows a timed entry of whole days as a
  tall block in each day.
- **A day's head:** the filled circle is `.b-selected-date`'s, the day the calendar is on; `.b-today` has a thin ring.
  After Forward that is the new week's first day, which looks like today, so `calendar.css` gives today the circle and
  the other the ring.
- **The tooltip:** `features.eventTooltip` takes `renderer` (not `template`, as the Scheduler's does) and
  `titleRenderer`. Its tip has an Edit and a **Delete** tool; Delete removes the record from the store without asking
  anyone, so we turn both off with `tooltip: { tools: { edit: false, delete: false } }`.
- **The agenda's gear** is `listRangeMenu`, which offers Day, Week, Month, Year and Decade; `modes.agenda.listRangeMenu:
  null` removes it, so the agenda stays a month, as the reads expect.
- **The menu:** `eventMenu`'s `editEvent`, `deleteEvent` and `duplicate` are `false`; `processItems` puts in the shared
  booking menu (the timeline's), or returns `false` for no menu. `scheduleMenu` is off.
- **Keys:** Calendar's own `keyMap` has Enter, Escape, `p`, `n`, `t`, `g` and the mode keys, but its views also have
  the Scheduler's `EventNavigation`: **Delete and Backspace on an entry remove it from the store** (`enableDeleteKey`
  is on). They fire `beforeEventDelete` with `context.finalize`, as on the timeline, so the user is asked, then the
  server, and the entry goes only when both agree. Enter on an entry opens our form, through `eventKeyDown`.
- **Edits:** `features.drag.creatable` follows whether the user may book. `beforeDragMoveEnd` and
  `beforeDragResizeEnd` return the server's answer as a promise; `beforeDragCreateEnd` returns one that the form
  settles; `beforeAutoCreate` is vetoed for a double click, which opens our form instead.
- **`dateRangeChange`** reports each move, with the range; `activeItemChange` a mode change. Both fire on the first
  render, which we don't report to the page.
- **Themes:** Calendar's `svalbard-light.css` is byte for byte the Scheduler's, so the calendar's sheet is
  `scheduler.css`, `calendar.thin.css`, that theme, and ours.
- **Driving it in tests:** a day's column in the day and week views is
  `.b-day-view-day-detail[data-date="YYYY-MM-DD"]`, and its box covers the whole day, so an hour h is at
  `y + h × height / 24`; the all-day row's cells are `.b-day-view-all-day[data-date=…]`. An entry is
  `.b-cal-event-wrap[data-event-id=…]`, with an `aria-label` such as "Booking,10 AM to 11 AM." or
  "Allocation,Monday 30th November to Friday 11th December.". The agenda is `.b-agenda-view`. A drag past the visible
  hours scrolls the view rather than moving the entry.
- **Closed hours** (`calendar/closed.ts`), with one resource picked: `dayCellRenderer`, a setting of each mode. In the
  day and week views it gets the config of a day's column and returns it: we put a layer of our own before its
  `children`, and set the class `b-non-working-day` to `false`, since Bryntum's weekend is the locale's, not the
  resource's. In the month it changes the cell it gets: `isNonWorking` decides about that class, after the renderer ran,
  and what the renderer returns would replace the day's number. The layer clips with `overflow: clip`; `hidden` would
  make it the scroller that its names stick to. (`coreHours` has the same hours each week and no names.)
- **An entry's label** starts with its record's name, whatever `eventRenderer` returns. `onEventDataGenerated`, which
  Calendar's features chain into, gets the finished config: `<os-calendar>` wraps it and puts there what the entry says.
- **The late scroll to 7 AM.** A day or week view scrolls to `visibleStartTime` (7 AM by default; hours are 42 px)
  once, at its first layout (`DayView.scrollToVisibleStartTime`). When the view can't scroll that far (its hours fit
  in about 714 to 1008 px), it waits up to 2 s for the event store's first refresh, then up to 500 ms for the all-day
  row's height, and only then scrolls as far as it can (`doScrollToVisibleStartTime`, `block: 'start'`, clamped to the
  bottom). On a page about 1030 to 1280 px tall the view jumps that way half a second after the bookings come, under
  whatever the user is doing: on CI a drag that had started dropped its entry three hours late. `<os-calendar>` wraps
  each view's `doScrollToVisibleStartTime` and skips it once the user has pressed, scrolled, touched or typed in the
  view; nothing else calls it. Tests that drag in the day or week view use a page tall enough for the whole day, and
  check that the view has nothing to scroll (`.b-day-view-day-content`'s `scrollHeight` against its `clientHeight`).

And of Grid Community, for `<os-list>`:

- **Imported by its module path,** `lib/Grid/view/Grid.js`, like Calendar's `lib/Calendar/view/Calendar.js`: the
  packages' entries re-export every class, with their side effects.
- **Features:** `sort` (by start at first), `filterBar` (a field per column, its `filterable` functions comparing what
  the cells show), `cellMenu` with Grid's `removeRow`, `cut`, `copy` and `paste` off and the shared booking menu put in
  by `processItems`, the header menu's Columns as the column picker, `columnResize` and `stripe`. `cellEdit` is off.
- **The store** has `reapplyFilterOnAdd` and `reapplyFilterOnUpdate`, so the FilterBar's filters and ours apply to rows
  that come in or change live, and `reapplySortersOnAdd` and `reapplySortersOnUpdate`, so those rows take their place
  in the sort too (without them they're appended, or stay where they were).
- **Enter** on a row opens our form through a keydown on the grid's element, not Grid's `keyMap`.

**Why our own form and toolbar.** Both views open `<os-booking-form>`, as the timeline does, instead of Calendar's
editor or Grid's cell editing: the form knows the booking types' grids, the custom fields and their editors, several
resources with amounts, the server's dry run and the approval buttons, and it's the same in every view. The toolbar is
ours for the same reason: one set of controls (Today, Back and Forward, the title, the view, the filter, the plugins'
buttons) across the three views, with our texts, and the resource picker Calendar's Community tier doesn't have (its
`ResourceView` and the sidebar's resource filter are paid).

## The utilization strip (M5 part E)

`<os-timeline>` draws utilization as a strip at the bottom of each row (Community has no `Summary` row, and an extra
tree row would change the tree that drops and filters work on). It uses only what the ranges already use:

- **The layer.** The strip is part of the row's `.os-ranges` layer that `renderRow` paints (above), so it scrolls,
  virtualizes and repaints with the row. Every row has the layer, group rows (`bookable: false`) included, and the
  layer covers the row (`inset: 0`) with `pointer-events: none`. Anything added to the layer by hand is gone at the
  next `refreshRows()`, since the layer's HTML is written again: the strip is part of that HTML.
- **`resourceMargin` as `{ start, end }`** (Community, `TimelineEventRendering`) can be set while the scheduler runs,
  and lays the bars out again: with `{ start: 10, end: 18 }` a bar keeps its top and loses 8 px of height, so a 14 px
  strip 2 px above the row's bottom stays clear of it; in a larger text both are higher. **Setting it to `null` keeps
  the old value** (`changeResourceMargin` falls back to it): to turn the strip off, set `{ start: 10, end: 10 }`, which
  gives the bars back their height.
- **Screen readers.** A cell is `role="img"` with an `aria-label`, inside Bryntum's `gridcell`. Chromium's
  accessibility tree (`Accessibility.getFullAXTree`) has every drawn cell as an image, not ignored, and the grid cell's
  own name is those names in a row. A name is made for each cell at each repaint, so it uses a cached percent format
  and the period's name made once per answer.
- **The hover.** The layer takes no pointer events, so the schedule tooltip's `getText` still runs over the strip,
  with the time-axis cell as the event's target, and over group rows. Because the tip's content is made again only
  when the rounded date or the resource changes, it can't tell the strip's band from the rest of the row: with the
  strip on, the text over any free space of a row adds the bucket's line, and a group row's text is its group's.
- **Making the tip's text again.** The feature compares the pointer's time, floored to the time resolution, and the
  row with the last ones (`lastTime`, `lastResourceId`), so a bucket or range that ends inside one resolution step
  (Berlin's midnight is 6 PM in New York, inside a day-resolution step) kept the old text. Its `hoverTip`, made at the
  first paint, looks up `getHtml` on itself at every pointer move (`updateContentOnMouseMove`): `<os-timeline>` wraps
  it, and when the row, range or bucket under the pointer changes it sets `lastResourceId` to `undefined`, which makes
  the text again. `lastTime` stays, since the clock in the tip reads it.
- **Rows are wider than the viewport.** A row's element spans the whole time axis (with infinite scroll, thousands of
  pixels to the left): positions come from `getCoordinateFromDate`, as for the ranges, never from the row's box.

## Language, phones, touch and themes (M5 part F)

- **Bryntum's locales for English:** `En` (weeks from Sunday, month before day) and `EnGb` (Monday, day before month)
  ship in Community, for core, grid, scheduler and calendar. A locale's `weekStartDay` is only its default: Bryntum
  knows three first days, so `<os-timeline>`, `<os-calendar>` and every `DateField` picker get the tag's own
  (`en-IN` writes the day first but starts on Sunday). Other languages read English texts, so we pick `EnGb` for any
  tag that writes the day first (`fr`, `pt-BR`, `ar-EG`) and `En` for the rest (`ja`, `zh-CN`): Bryntum's date fields
  parse typed dates in their locale's order.
- **Changing the first day at runtime.** A Scheduler hands its `weekStartDay` to its time axis when it makes it, and the
  axis keeps its own after: a later `scheduler.weekStartDay = 0` leaves the year view's week row on Monday. Set
  `timeAxis.weekStartDay` too and rebuild the axis (`timeAxis.reconfigure({ autoAdjust: false })`, then put
  `autoAdjust` back), as Bryntum's own locale change does. A Calendar takes a new `weekStartDay` at once and passes
  it to every mode; a `DateField` passes its own to its picker. Bryntum 8's classes have hyphens: `b-date-field`,
  `b-field-trigger`, `b-date-picker`, and the picker's weekday names are `.b-calendar-day-header`.
- **What `Intl` says in Chromium:** `Intl.Locale('en-GB').getWeekInfo().firstDay` is 1, `en-IN` and `en` 7,
  `en-US-u-fw-mon` 1. The pseudo-locale `en-XA` is the world's default, 1, and formats dates as plain `en`. Firefox has
  neither `getWeekInfo()` nor `weekInfo`, hence our table.
- **Touch, in a shadow root (Playwright, 390 × 844, `hasTouch`, CDP touch events):**

  | Gesture | What Bryntum does |
  |---|---|
  | Tap on a bar | `pointerdown`/`pointerup` and a `click` whose `pointerType` is `touch`: `eventClick`, and the bar is selected. No `dblclick` |
  | Tap on an empty spot | no `click` at all, so nothing happens |
  | Hold 700 ms (`EventHelper.longPressTime`) | a synthesized `contextmenu` on the touched element: `eventContextMenu`, then the booking menu |
  | Hold 200 ms (`DragHelper.touchStartDelay`), then move | a drag: `beforeEventDrag`, `eventDragStart`, `eventDrop` on release |
  | Move at once | the view scrolls |

  Calendar's `eventClick` (its `domEvent`) and Grid's `cellClick` (its `event`) say `pointerType: 'touch'` the same
  way, so the timeline, the calendar and the list open a booking on a tap, as on a double click.
  In Playwright's WebKit (27.2, as an iPhone) the click after a tap says `pointerType: 'mouse'`, though its
  `pointerdown` says `touch`, so a tap opened nothing. Bryntum hands its listeners a proxy that reads through to the
  browser's event, so `watchTaps` (`touch.ts`) pins `pointerType` to the click in a capture listener on the shadow root,
  when a finger's `pointerdown` came before it. Not checked on a real iPhone. The holds aren't tested in WebKit:
  Playwright can only tap there.
  The synthesized `contextmenu` isn't `composed`: it never reaches the page's `document`, so listen inside the shadow
  root. Bryntum sets its touch listeners on every document root (the shadow root and the page). A probe right after
  other touches once saw neither the menu nor the drag, and a fresh page saw both: tests start each gesture on a quiet
  page.
- **A menu from a held finger or the keyboard closed as it opened, in a shadow root** (found by a CI flake after M5
  part F). Bryntum dispatches a `contextmenu` of its own from script: for a finger held
  700 ms, from a timer, and for Space or Shift+F10 on a focused booking. `ContextMenuBase.showContextMenu` awaits
  `processItems`, which resumes only after the dispatch has ended, and then `menu.showBy({ target: domEvent })` aligns
  to the event: `Widget.alignTo` → `getEventTarget` reads `offsetX`/`offsetY`. The browser works those out when first
  read, against the event's target, and the event isn't composed, so its target in a shadow tree is cleared at the end
  of the dispatch (DOM standard). They then come out as `clientX`/`clientY` (Firefox: `pageX`/`pageY`). The point lies
  outside the booking: if it's outside the view, `DomHelper.isInView` answers false and `alignTo` hides the menu at
  once (it shows at (0, 0) and fades out); if not, the menu shows far from the booking. Chromium and WebKit keep values
  read during the dispatch and Firefox doesn't, so a capture listener on the shadow root works both out while the event
  is on its way and pins them to the event with `Object.defineProperties`, for events that aren't `isTrusted`
  (`keepMenuPoint`, `views/booking-menu.ts`, used by the timeline, the calendar and the list). A right click and the
  menu key aren't affected: the browser dispatches those, so the await resumes during the dispatch. A test that checks
  the menu right after the finger lifts or the key is pressed passes anyway (it fades for about 150 ms): check it half
  a second later (`touch.spec.ts`, `menu-keys.spec.ts`). Only Chromium was run (CI runs Chromium); Firefox's behavior
  is from a probe.
- **Tab stops at what scrolls, in Chromium.** `DomHelper.scrollBarWidth` measures with a small scroller it leaves on
  `<html>` at `top: -9999em` (`.b-scrollbar-measure-element`): Tab stopped there, out of sight, on every page that had
  shown a view. `scroll-measure.ts` gives it `tabindex="-1"`. A day view's hours (`.b-day-view-day-content`) are a stop
  too, a useful one, but Bryntum sets `outline: none` on them: `calendar.css` draws the ring.
- **A focused booking has no ring in a shadow root.** `b-using-keyboard`, below which Scheduler draws it, goes on the
  root's own `.b-outer` children; ours is the frame around the toolbar and the widget. `styles.css` draws the ring for
  `:focus-visible`.
- **Themes.** `svalbard-light.css` and `svalbard-dark.css` set fixed colors and `--b-widget-color-scheme` (`light`,
  `dark`). `svalbard.css` uses `light-dark()` pairs and doesn't set it, and `.b-widget` takes `color-scheme:
  var(--b-widget-color-scheme)`. So with `svalbard.css` alone a widget inherits the page's `color-scheme` (`normal`
  means light), whatever the system says. With `:host { color-scheme: var(--b-widget-color-scheme, light dark) }`
  it follows `prefers-color-scheme` both ways. Each file scopes its variables to `:root, :host`, so two elements on
  one page can show two themes. Swapping the theme's sheet in `adoptedStyleSheets` repaints at once, with no refresh.
  Our own colors don't follow by themselves: they need dark values of their own.
- **`light-dark()` and the build.** Vite 8 minifies CSS with Lightning CSS, which rewrites `light-dark()` for browsers
  without it into `var(--lightningcss-light, a) var(--lightningcss-dark, b)`, switched by a literal `color-scheme`
  rule. Bryntum's `svalbard.css` and our colors take the scheme through `var(--b-widget-color-scheme, …)`, so the
  rewrite shows both colors at once (a custom property reads `#1f1f1f#e8e8e8`) and `auto` stops following the
  system. `build.cssTarget` is therefore the floor Svalbard needs anyway: Chrome and Edge 123, Firefox 120, Safari 17.5.
  The dark files set their variables on `:root:not(.b-nothing), :host(:not(.b-nothing))`; ours sit on a plain
  `:host`, so they never compete. In the dark theme an element paints its own background (`--os-background`), since a
  page's text color and background would otherwise show through; a page's own rule on the element still wins.
- **What a bar can't do, and what we do instead** (`styles.css`). A bar is at least 6 px wide
  (`--b-sch-event-min-size`). `EventTooltip` looks for `.b-sch-event`, not its wrap, so ground that belongs to a narrow
  bar (`--os-bar-reach`) is a pseudo-element of the bar itself, whose `overflow: clip` is lifted for it; Bryntum draws
  its resize handles on the same `::before` and `::after` while the bar is hovered. A name that stays in view is plain
  `position: sticky`: neither the bar nor its content is a scroll container (`overflow: clip`), so the time axis is the
  one it sticks to. Two of our bars side by side can't cover each other's ground by `z-index`, as each wrap is a
  stacking context (`contain: layout`), so `reach.ts` works out how much is free.
- **A page's own look.** The optional properties (`--os-radius`, `--os-bar-tint`, …; M11 spec §4) reach Bryntum's parts
  through its own properties, without copying its defaults: `--b-text-field-input-height: var(--os-control-height,
  inherit)`, on an element inside the one the theme sets it on, is the theme's value until the page gives one. A row's
  height can't come this way: Scheduler's `rowHeight` (60) is a config that is written inline as
  `--b-grid-row-height`, and bars are laid out from it in pixels. So `row-height.ts` measures a hidden element as high
  as `--os-row-height` and sets `rowHeight`, on creation and whenever it changes. Grid's 45 px come from its CSS. The
  name column's `width` is measured the same way, so both grow with a reader's larger text; so does the text itself,
  which the utilization strip's height and `resourceMargin` follow.
- **A name on two lines.** The tree column's text is one line in a flex box (`b-text-value`); ours is a
  `-webkit-box` of two lines while the row holds them. What a plugin says under a name is watched with a
  `ResizeObserver`, as its own lines decide whether the name has a second. Observing an element again does nothing in
  Chromium, so a row drawn again first stops watching it.
- **Narrow elements.** Grid's `TreeColumn` sets `minWidth: 150`, so a `width` under it is ignored: the timeline's
  name column sets `minWidth` to its narrow width (120 px). A `ResizeObserver` on the shadow root's frame switches
  the column width, the toolbar and the list's columns; CSS container queries would do the CSS part, but
  `container-type: inline-size` gives a shrink-to-fit host a width of 0. Bryntum draws only the bars in view, and a
  week at 100 px a day shows about two days on a phone, so a test that needs a bar scrolls one into view first
  (`scheduler.scrollEventIntoView(record, { animate: false })`).
- **React.** `@open-scheduler/react` wraps our elements, never Bryntum's React wrappers (`@bryntum/*-react`), which
  wrap Bryntum's widgets and would bypass our API path. Bryntum can't be imported outside a browser, so a component
  imports its element in an effect, and server rendering writes the bare tag. In `examples/react` the elements and
  Bryntum make one lazily loaded chunk of about 2.9 MB (930 KB gzipped), fetched when the first component mounts;
  Vite's dev server and its build both leave one Bryntum on the page (one `bryntum` global), since pnpm's links
  resolve to the same files.

## Gantt Community (M12)

`@bryntum/gantt-community` is MIT like the others. `<os-gantt>` is built on it: our server calculates the plan, and the
chart only shows it and asks ([M12 spec](specs/2027-01-01-m12-gantt.md) §5).

- **Free:** TaskDrag, TaskResize (a bar's end only), TaskDragCreate (on rows without dates), Dependencies, CellEdit,
  BasicTaskEdit (named `basicTaskEdit`), TaskMenu, Tree, `indent()` and `outdent()`.
- **Paid:** RowReorder, Labels, Indicators, TaskEdit, TaskCopyPaste, ProgressLine, ParentArea, ProjectLines,
  ScrollButtons, CriticalPaths, Baselines, Rollups, PdfExport, Print. Moving rows, names beside the bars, deadlines,
  the today line, colors for critical tasks and pulling a bar's ends are our own code.

### The plan isn't Bryntum's

- **`manuallyScheduled: true`** stops its engine from moving a task or a group, whatever links or children say.
- **Give `startDate` and `endDate`, never `duration`:** with all three, the end is recalculated from the duration.
- **A changed date reaches `record.data` only with the project's commit,** while `set()` compares with `record.data`.
  Before new dates are set, await `project.commitAsync()`, or a way back to the old ones counts as no change.
- **`dependencyStore.isValidDependencyToCreate`** refuses links without a word, such as circles. Ours lets all through
  but a link to itself, and the server says what's wrong.

### Gestures

- `beforeTaskDropFinalize`, `beforeTaskResizeFinalize` and `beforeDragCreateFinalize` take `context.async = true` and
  later `context.finalize(boolean)`; meanwhile no other drag starts. So a dragged bar doesn't use it: it stays where it
  was dropped, paler, until the host answers. `beforeDependencyCreateFinalize` and `beforeFinishCellEdit` may return a
  promise of a boolean.
- **Neither may be answered once the widget is destroyed:** `finalize` and the link's promise then throw.
- **After a drop Bryntum still needs its widget** for a few steps; `afterTaskDrop` is the last.
- **Escape doesn't end a TaskResize** (it throws for want of an event), and no drag at all once a bar or a cell has the
  focus: the widget's key map handles the key before the drag's listeners, at the shadow root and the document, hear it.
- **TaskDragCreate fails if the row's new bar isn't drawn yet,** and leaves the record in a batch: from then on nothing
  is drawn any more. `beforeDragCreate` is the place to refuse.
- **A bar gripped while it still glides back** from the drag before, and let go without a change, stays where it was
  gripped. Put it back at `taskDragReset` and `taskDragAbortFinalized`.
- A view preset's `timeResolution` decides what a drag snaps to, whatever the ticks are.
- **Bryntum makes `contextmenu` events of its own,** after Shift+F10 and a held finger. They aren't `composed`, a
  browser's are. `<os-gantt>` asks for a row's menu itself at the key and the hold, and stops Bryntum's (`menu.ts`).

### The time axis

- **With `snap`, a step of `timeResolution` under a pixel widens the ticks** (`calculateTickSize`), and `zoomTo` then
  doesn't scroll to its `centerDate`, as it takes the ticks for stretched: 5 minutes at 40 px a day made days of 288 px and an
  empty view. `zoom.ts` gives each zoom a step of at least a pixel. `snapRelativeToEventStartDate` keeps the time of day;
  it does nothing for the unit `week`, which goes to the week's first day, so a week is 7 days.
- **A feature's methods are copied onto the widget** (`pluginConfig.assign`, bound when it is made). Replacing
  `features.cellEdit.startEditing` later leaves `gantt.startEditing` the old one: letters typed while rows were drawn were
  lost that way. `typing.ts` opens each editor itself.
- **A link pulled within 200 ms of the one before** can go to a bar's wrong end. `DependencyCreation` removes the old
  line by a timer, also in the middle of the new pull, and without a line `onOverNewTargetWhileCreating` passes over the
  next thing the pointer enters. We take the old line away when the next pull begins (`hands.ts`).
- **`gantt.getCoordinateFromDate(date, true)` is where a bar stands;** `timeAxisViewModel.getPositionFromDate` differs
  in quarters, whose days aren't equally wide.
- **`zoomTo({ preset })` with an object does nothing and says nothing,** as smooth zoom, on by default, looks it up by
  id. Give the widget its `presets`, and `zoomTo` the record (`presets.getById(id)`). An id alone fails too where every
  preset has `useForSmoothZoom: false`.
- **Dates drawn on a row count the steps from the start of the axis,** dragged ones with `snapRelativeToEventStartDate`
  from where the bar is, both by the clock on the wall. Our own gestures do the same (`stepped` in `zoom.ts`).
- **The header can hold something of ours.** `.b-grid-headers-normal` is what scrolls sideways there, `position: sticky`
  works in it, and its content is made only once. The names of marked periods are a strip at its foot, which its
  `padding-bottom` makes room for (`overlay.ts`); a stretch of it that is wider than the axis would let the header
  scroll further than the rows.
- **A new axis moves everything of ours that stands on it:** place it again at `timeAxisViewModel`'s `update`
  (`Chart.pin`). Bars that Bryntum holds for an answer (`context.async`) it places itself.
- **An axis that grows to the left moves the view,** also with `setTimeSpan`'s `maintainVisibleStart`: it scrolls while
  the chart is as wide as it was, so often not far enough. `Chart.#setAxis` sets `scrollLeft` afterwards.
- Dependency lines are drawn a moment after the bars. Their arrowheads use `context-stroke`, which WebKit doesn't know.

### The table

- Without a column of `type: 'name'`, the chart adds one of its own. `leafIconCls: null` takes the bullets away.
- **Rows drawn anew under an open editor** select all of its text. Rows that are added, removed or moved meanwhile lose
  what was typed and leave a row half drawn, also while an editor is only just opening or closing: all its steps
  (`startEditing`, `finishEditing`, Tab's `finishAndEditNextCell`) are async. `<os-gantt>` waits for them, closes the
  editor, changes the rows and opens it again with the same in it (`typing.ts`).
- **`finishEditing` needs the chart in the page:** it does nothing once its editor can't be seen, and takes several
  steps before `finalizeCellEdit`. Where the element leaves the page we read the editor's own `inputField.value`.
- **What an editor wrote comes back late.** Bryntum puts it on the record, and the store says so only once the engine is
  ready: an editor opened on the same cell by then gets the old text back. We turn `CellEdit`'s `onStoreUpdate` off, as
  our cells don't read the record.
- **A number's editor refuses letters at `keydown`,** so the one it is opened by, pressed on the cell, gets in. We ask
  the editor at `beforeinput`.
- **When a row goes, the next one counts as focused before the keyboard is there** (`focusedCell`): an Enter or Delete
  pressed in between would be for that one, so `<os-gantt>` drops it (`Chart.focusGoes`). The element with the focus
  says nothing either: it's another row's as soon as the rows are drawn anew.
- **Bryntum moves the keyboard by itself in two places:** to the last row when rows at the end go (`matchRowCount`), and
  to the column's header when its row is scrolled away (`onFocusedRowDerender`). `<os-gantt>` wraps both: any other move
  while a change is drawn is the reader's or the page's, and is left alone (`Chart.stays`).
- **A task's name begins before its group's:** a leaf gets the indent of its level, but no room for the arrow it doesn't
  have. `gantt.css` adds that room (`--osg-arrow`), and an editor stands where the name does.
- **An editor left with an invalid value** stays open for good, without the keyboard: cancel it when the focus leaves.
- **A row that is folded away stays in `gantt.selectedRecords`,** where nobody sees it: take only those that are still in
  `taskStore.records` before doing something with the chosen ones (`Chart.selected`).
- **Escape never closes a combo's cell editor** unless the column has `revertOnEscape: false`.
- While `finalizeCellEdit` is pending, the next editor waits, and what is typed is lost: return `true` at once.
- **A DateField takes 30 February for 2 March, and "19 Feb" for 19 January,** also with `strictParsing`. Its picker
  throws for the year 202, which everybody types on the way to 2027. `<os-gantt>` reads dates itself (`day-field.ts`).
- **Only the cells of the columns in view are in the DOM,** and after a scroll those that come are drawn on the scroll
  event. To put the focus on one, await `scrollColumnIntoView` and then call `subGrid.header.syncIntersections()`.
- **A table as wide as all its columns leaves no chart:** Bryntum gives a sub-grid the width it's told, up to all of the
  widget's. Ours gets at most 60 % of the box, and again when the box gets wider or narrower; not while either half is
  folded (`subGrid.collapsed`), whose width Bryntum keeps itself.
- `position: sticky` has no effect down the time axis, as each half of the grid is a scroller of its own.

### Taking it away

`gantt.destroy()` leaves much behind, and each of these keeps a removed element in memory:

- **The project and its stores,** unless the widget has `destroyStores: true`.
- **The cell editors:** one for each column that was typed into, at `column.data.cellEditor`.
- **What Bryntum makes once for a shadow root:** the focus listeners, which it gives back only once no widget is left on
  the whole page (`GlobalEvents.detachFocusListeners(root)`), the shared tooltips in `root.bryntum`, and
  `root.floatRoot`, which `Widget.removeFloatRoot` forgets. `leave-root.ts` does all three once the last widget of the
  root is gone; the next one there gets new ones. Bryntum's own `WidgetTag` clears away the tooltips and the float root.

### Styles

- WebKit sometimes reports "ResizeObserver loop completed with undelivered notifications" as a page error. It comes
  from Bryntum's own resize monitor, and does no harm.
- The chart's svalbard themes are byte-identical to the scheduler's; beside `scheduler.css`, `gantt.thin.css` (10.7 KB)
  is enough.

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
| 2026-12-02 | 8.0.2 | `<os-timeline>` with display zones, ranges and per-type snapping: M1's end-to-end suite; the engine's handling of pending times | Playwright against the demo host, headless Chromium; unit tests on Bryntum's `ProjectModel` under happy-dom | **All pass.** Found: `renderRow`'s `source` is the row manager (our first build failed every row after the first); the engine mixes a set made right after `finalize(true)` with Bryntum's pending change (see "Setting an event's times") |
| 2026-12-02 | 8.0.2 | M2 part A end to end: shading and holiday names on hover, the current-time line under Playwright's fixed clock, refusals snapping back, half-day snapping, a warning drop, the `time-zone` attribute, and a browser in `America/New_York` across Berlin's clock change | Playwright against the demo host, headless Chromium | **All pass.** Found: the schedule tooltip's class is `b-sch-schedule-tip`. |
| 2026-12-03 | 8.0.2 | M3 part A: per-event `readOnly` (drag, resize and the Delete key refused; the editor opens read-only; `editEvent` hidden but `deleteEvent` only disabled, so we hide it ourselves); `hasActiveMenuItems` showing no menu when every item is hidden; `features.eventDragCreate.disabled` configured and toggled at runtime | Read in the 8.0.2 sources (DragBase, EventNavigation, EventEdit, EventMenu, ContextMenuBase); Playwright against the demo host, headless Chromium, signed in as a viewer, a member and the owner | **All pass.** A viewer's bars can't be moved and drawing sends nothing; Approve and Decline show only where the server allows them |
| 2026-12-03 | 8.0.2 | M3 part C: live updates in `<os-timeline>`: bars put, replaced and removed while the user works; bars kept as they are while dragged, resized or in the editor; the offline mark | Read in the 8.0.2 sources (EventDrag, DragBase, EventResize, EventEdit, Model `set`); Playwright against the demo host, headless Chromium, Alice and Chris in two browser contexts | **All pass.** Alice's move of a sick leave reaches Chris's "Absent" block, and her approval his bar, within two seconds; with his stream cut off he sees "Offline", and once it's back, the booking made meanwhile. Found: `eventDragStart` fires only for a drag that started, `eventResizeEnd` after every resize, the editor's `hide` however it closes |
| 2026-12-04 | 8.0.2 | M4 part C: plugin items added in the event menu's `processItems` (a string `text` encoded by `MenuItem`; no separator line above the first visible item); a second line on bars; plugin lines in the tooltip; `refreshRows()` after the registry changes; the toolbar above the scheduler | Read in the 8.0.2 sources and CSS (`MenuItem`, `.b-sch-event-content`, `.b-separator`); Playwright against the demo host, headless Chromium, with screenshots | **All pass.** Found: the bar's content is a flex row, so a second line needs a column of its own; the toolbar's column goes inside the shadow root, since a page's `display` on the element wins over `:host`; the column needs `min-width: 0`, or under `grid` and `flex` it grows to the rows' inline width (12,800 px, infinite scroll), found by CI |
| 2026-12-05 | 8.0.2 | M5 spike: Core widgets (`DateField`, `TimeField`, a multi-select `Combo`, `NumberField`, `Checkbox`, `TextAreaField`) in a custom element's shadow root inside a modal `<dialog>` in another shadow root; 50 fields added and destroyed; the same widgets under happy-dom | Throwaway page, headless Chromium (Playwright 1.65); a throwaway Vitest file | **All pass in Chromium**: the picker and the list open in a `.b-float-root` inside the form's shadow root, above the dialog, and take clicks; Escape closes the picker, not the dialog; the widget count is unchanged after the 50 fields. **Under happy-dom widgets can't be built** |
| 2026-12-05 | 8.0.2 | M5 part A: `eventEdit: false` with drawing and double clicks opening our form from `eventAutoCreated`, our Edit menu item, the provisional event removed on close; `DateField` and `TimeField` in the form (labels, steps, read-only) | Playwright against the demo host and the end-to-end suite, headless Chromium | **All pass.** Found: a `DateField` drops attributes set on its input when its value changes (we use `ariaLabel`); a removed bar fades for ~200 ms and takes no drag meanwhile; a double click's start is floored to the resolution |
| 2026-12-05 | 8.0.2 | M5 part C spike: a tree store's `filterBy` with matches deep in it; `reapplyFilterOnAdd`/`reapplyFilterOnUpdate` on add, update and a data load; the event store during a drag and an aborted drag; a year preset with week and day bottom rows, `mainHeaderLevel`, tick widths of 3 and 10 px; `hourAndDay` for a day; `infiniteScroll` switched off and on at runtime | A throwaway Vitest file under happy-dom (stores only, with a `matchMedia` stub); Playwright against the demo host through `globalThis.bryntum.query`, headless Chromium | **All as above.** Ancestors of a match stay; the flags reapply on add, update and load; no store change mid-drag; the year needs a day row and `mainHeaderLevel: 0` for 365 day ticks from January 1 |
| 2026-12-05 | 8.0.2 | M5 part C: regrouping with `resourceStore.loadDataAsync`; the filter reapplied after live changes; filtered-out records in `getById`, `allRecords` and `traverse`; `expandAll`/`collapseAll`; a live move of a booking to another resource | Playwright against the demo host (`globalThis.bryntum.query`) and the end-to-end suite, headless Chromium | **All pass.** Found: `removeUnassignedEvent` removed a booking moved to another resource in other windows when its stale assignment went first (since M3); adding the new one first throws `Duplicate assignment` after a drag, so the flag is off while a bar's rows change |
| 2026-12-05 | 8.0.2 | M5 part D spike: Calendar Community in a shadow root with thin and full CSS; day, week, month, year and agenda (`range: 'month'`); async `beforeDragMoveEnd`, `beforeDragResizeEnd` and `beforeDragCreateEnd`; `beforeAutoCreate` from a drag and a double-click; an event with two assignments; all-day drags; `eventMenu`, `eventTooltip`; Grid Community's `sort`, `filterBar` with `filterable` functions beside a store filter, `cellMenu`, the header menu, filters on added and changed rows | Throwaway page built with Vite from the installed packages, headless Chromium (Playwright 1.65) | **All as in "Calendar and Grid (M5 part D)".** Found: `beforeAutoCreate` also starts a drag-create, and vetoing it stops drawing; Calendar's tooltip shows on click; Grid's filters skip added and changed rows unless told to reapply |
| 2026-12-05 | 8.0.2 | M5 part D: `<os-calendar>` and `<os-list>` in the demo; Calendar's `eventRenderer` in `modeDefaults` returning a DomConfig, `eventTooltip`'s `renderer` and tools, `listRangeMenu: null`, `allDay` for whole days, `weekStartDay`; Grid's FilterBar with our filter and live rows; drags refused and accepted, drawing, a change during a drag (412) | Playwright against the demo host and the end-to-end suite, headless Chromium | **All pass.** Found: a returned string is HTML-encoded; the tooltip's Delete removes the record without the server; the agenda's gear changes its range; a timed entry of whole days shows as a block in each day |
| 2026-12-05 | 8.0.2 | M5 part E spike: `resourceMargin` set to `{ start: 10, end: 18 }`, `null` and `{ start: 10, end: 10 }` at runtime; a 14 px child at the bottom of every row's `.os-ranges` layer, group rows included; the schedule tooltip's `getText` over it and over a group row; `refreshRows()` after it | Playwright against the demo host through `globalThis.bryntum.query`, headless Chromium | **All as in "The utilization strip (M5 part E)".** Found: `null` keeps the old margin; the tip's text isn't asked again within a row unless the time changes |
| 2026-12-05 | 8.0.2 | M5 part E: the schedule tooltip's `hoverTip.getHtml` wrapped per pointer move; `lastResourceId` reset when the strip's bucket or the range under the pointer changes | Playwright against the e2e host, `zone=America/New_York` (`utilization.spec.ts`) | **As in "Making the tip's text again".** The tip's text follows the bucket inside one resolution step |
| 2026-12-05 | 8.0.2 | M5 part F spike: touch gestures on `<os-timeline>` (tap, tap on empty, hold, hold and move, swipe) in a 390 px page with touch; `svalbard.css`, `svalbard-dark.css` and a `color-scheme` rule adopted at runtime under `emulateMedia`; `Intl` week data and the `en-XA` format | Throwaway Playwright script against the demo host, headless Chromium, CDP touch events; listeners on the scheduler through `globalThis.bryntum.query` | **As above.** Found: the long-press `contextmenu` isn't composed; `svalbard.css` needs a `color-scheme` from us to follow the system |
| 2026-12-23 | 8.0.3 | The update from 8.0.2: what changed in the packages, and everything we build on | The two versions' sources and CSS compared; the end-to-end suites on Playwright 1.66 (Chromium and WebKit) and the unit tests | **All pass, nothing to change on our side.** `EventDrag`'s changes are about copies and recurring events, which we don't use. Floating widgets now set their `z-index` with `!important`; ours never override it. A widget's tooltip becomes its `aria-label`, and `ariaDescription` an attribute instead of an element: we use neither |
| 2026-12-24 | 8.0.3 | The width changing while a bar is dragged, resized or drawn, in the week, month and year views | Read in the 8.0.3 sources (DragBase, EventResize, DragCreateBase, DragHelper, DragContext); Playwright against the demo host, headless Chromium (`drag-width.spec.ts`) | **A bar held in a year lands months away without our guard**, as in "A new width in the middle of one"; `abort()` ends all three, and the next gesture works as any other |
| 2026-12-31 | 8.0.4 | The update from 8.0.3: what changed in the packages, and what we build on | The two versions' sources of Core, Grid and Scheduler and their CSS compared; the end-to-end suites on Playwright 1.66 (Chromium and WebKit) and the unit tests | **All pass, nothing to change on our side.** Bryntum now HTML-encodes server messages and checks a tree row's `href`; we show our own messages and set no `href`. A tree cell's string is written as the column's `htmlEncode` says, on by default and in ours. `Scroller` waits for a synced scroll's own event; an event's `resources` names each resource once |
| 2027-01-01 | 8.0.4 | M12: Gantt Community in a shadow root: dragging, drawing dates, links, cell editing, zooming, keys, other people's changes during all of them; 1,000 tasks with 1,500 links | Read in the 8.0.4 sources; `gantt.spec.ts` on a plain page, and random sessions of gestures, typing and changes, in Chromium, Firefox and WebKit | The faults listed under Gantt Community, each worked around and tested. 300 of 1,000 tasks change on screen in about 40 to 65 ms |
| 2027-01-02 | 8.0.4 | M12: bands of our own behind the bars and a strip of names in the header; letting the chart scroll while bars wait for their answer; keys pressed while rows change, pressed again afterwards | Read in the 8.0.4 sources (CellEdit, NumberField, `timeAxis.roundDate`); `gantt.spec.ts` in Chromium, Firefox and WebKit | **All as above.** Found: the store's late word of what an editor wrote, the letter a number's editor lets in, the focus that goes on before the keyboard does |
| 2027-01-02 | 8.0.4 | M12: what a destroyed Gantt leaves in memory; the axis growing to the left; a table narrower than its columns | Read in the 8.0.4 sources (Widget, WidgetTag, Tooltip, GlobalEvents, SubGrid, GridNavigation); heap snapshots after 20 swapped elements (Chromium); `gantt.spec.ts` in Chromium, Firefox and WebKit | **Nothing of a removed `<os-gantt>` stays** once we clean up as in "Taking it away". Without that every one did |
