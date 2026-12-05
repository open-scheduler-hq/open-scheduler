# M5 Part C: Filtering, Grouping and Navigation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Execution method chosen by the owner:** native (implemented in one session). Then a sub-agent on the Fable model
> reviews and tests the whole batch thoroughly, **before anything is committed**. The findings are fixed, and only then
> is the batch committed to `main` and pushed.

**Goal:** Part C of M5: `<os-timeline>` gains a filter (search, resource fields, booking types, "Only mine"),
grouping (the workspace tree, a resource field, or none) with Expand all and Collapse all, the day and year views, and
a navigation bar (Today, Back, Forward, the period's title, the view picker), with the `filter` and `groupBy`
properties and the `os-filter-change` and `os-view-change` events (spec §1.4 done-when 8–10, §8–§10).

**Architecture:**

- **Headless logic (core).** `js/core/src/timeline/filter.ts` holds the `Filter` type and compiles it into two
  predicates over plain row and booking data: which bookings show and which resource rows show. `filterFields`
  lists the fields a filter or a grouping may use. `js/core/src/timeline/grouping.ts` builds the rows for a grouping:
  the workspace tree (as now), one group per option of a field, or a flat list. `toSchedulerData` takes the grouping,
  and the rows and bookings it makes carry what the predicates read (a row's fields and user; a booking's
  description, `booked_for`, `created_by`). No server change.
- **Navigation (elements, headless).** `range.ts` learns the day and year views, a step (Back and Forward), the period
  that holds a date (Today) and the period's title; `presets.ts` (new) holds the four view presets, the year's our
  own with day ticks at least 3 px wide.
- **Controls (elements, plain HTML).** `controls.ts` (new) draws the navigation bar, "Group by", Expand all,
  Collapse all and the Filter button in the toolbar row, before the plugins' buttons; `filter-panel.ts` (new) is the
  panel under the Filter button. Both are tested under happy-dom without Bryntum.
- **The timeline.** `<os-timeline>` applies the filter through the Community store API (`resourceStore.filter`,
  `eventStore.filter`, with `reapplyFilterOnAdd`/`reapplyFilterOnUpdate`), rebuilds its rows when the grouping
  changes, switches presets for the views, and dispatches the two events. Bryntum's paid `EventFilter`, `Group` and
  `TimeRanges` stay out.

**Tech Stack:** TypeScript strict, Vitest (happy-dom), Playwright; Bryntum Core, Grid and Scheduler Community 8.0.2;
the demo host in Python. No new dependency.

**Spec:** `docs/specs/2026-12-05-m5-ui-depth.md`: §1.4 done-when 8–10, §2.1, §8, §9, §10, §18 (C), §20 (C), §21.

## Global Constraints

- Bryntum Community only (`CLAUDE.md` §3): no `EventFilter`, Grid `Group`, `TimeRanges`, `HeaderZoom`; no
  `-core`/`-enterprise` package. Our own markup for the controls.
- Hints never decide: the filter only hides; it never changes what the server reads or allows.
- Privacy (M3 §4): private resource fields are never offered to filter or group by; busy, private and other
  workspaces' blocks follow their rows and never match a text.
- The read limit: no window longer than `MAX_WINDOW_DAYS` (400); the year view's window is its year plus the margin.
- English and German for every new message, in `js/core/src/i18n/{en,de}.json` and in core's i18n test's code list.
- TypeScript: Biome, strict. `just lint` clean. Python (demo seed): ruff, pyright strict.
- Run the whole suite (`just test`) at each task's end, and `just e2e` after the element changes.
- Commits as tony158 (signed off), built after the review from per-task snapshots, as in parts A and B.
- `docs/bryntum.md` gets the spike's findings.

## Decisions made while planning (ledgered as rulings in Task 1)

1. **Text** matches resource names and the descriptions of the workspace's bookings on the row that the type filter
   keeps, normalized to lower case without accents (`NFD`, combining marks removed). Busy, private and other
   workspaces' blocks have no text to match.
2. **Fields** a filter or grouping offers: the `select` fields (and `multi_select`, if the engine has it) of the
   resource types of the rows in the workspace's tree, without `private`; a key two types share is one entry with
   the first type's label and the union of options in order. The API's `fields` takes any key; a text field matches
   by containment, a value of a list by any element.
3. **"Only mine"** keeps the workspace's bookings whose `booked_for` or `created_by` is the user, or that are on a
   resource whose `user_id` is the user; a row shows when it holds one of them (after the type filter).
4. **The group rows of a field grouping** have ids `group:<key>:<value>` (`group:<key>:` for "No <label>") and are
   not bookable; the resource rows keep their resource ids, so assignments, ranges and live changes work unchanged.
   Non-working time and blocked periods are computed from the workspace tree whatever the grouping.
5. **Expanded state** is kept per grouping in the element (a set of collapsed group ids per `groupBy`), for the
   element's life; a load keeps it, as it keeps the tree's now.
6. **"No <label>"** is the ICU text `ui.group.no_value` with the field's label as given ("No Department",
   "Ohne Abteilung"); the done-when's "No department" is matched without case.
7. **Week title:** "Week {week}, {year}" with the ISO week number of the visible week's Thursday (the week that holds
   it, whatever the first day), until part F brings the locale's first day; the day title is the full date, the
   month "January 2027", the year "2027", each from `Intl.DateTimeFormat` in the element's locale.
8. **Back and Forward** move the view's period from the period that holds the visible start: a day, a week, a month,
   a year. Today shows the period that holds today. In the day, week and month views the title follows the visible
   start as the user scrolls.
9. **The toolbar always shows** now (the navigation bar is in it). A new attribute `controls="off"` hides our
   controls for a page that brings its own (using `view`, `date`, `filter`, `groupBy` and `os-view-change`); the
   plugins' buttons still show. Flexibility comes first, and it costs one attribute.
10. **`os-view-change`** is sent after the view, the grouping or the visible range changes, debounced with the range's
    200 ms, and once per change; not for the first render. Its `date` is the visible start's day.
11. **Drops:** while a drag or resize holds a bar, the filter isn't reapplied; it is after the drop settles.
12. **The panel** is a non-modal popover under the button: Escape or a click outside closes it, focus returns to the
    button, every change applies at once and dispatches `os-filter-change`.

## Review Focus

1. **Filter and live changes:** a booking that arrives live while "Only mine" or a type filter is set; a live change
   that moves a booking onto a filtered-out row; a resource renamed into the search text. Expected: the new booking
   follows the filter; the row shows once it holds a kept booking; the rename brings the row in.
2. **Group rows and drops:** dragging a bar onto a group row of a field grouping; drawing on a group row; a filter
   that hides the row being dropped on. Expected: refused as now for group rows; the drop saves, then the filter
   applies.
3. **Year view limits:** a year view in a 300 px wide element, and in a 4000 px one; Back across a year; a load
   window at the year's edge. Expected: ticks at least 3 px (the view scrolls); no request over 400 days; no
   infinite scroll.
4. **Zones and the title:** `time-zone="America/New_York"` on a Berlin workspace, Today at 23:30 local, the week
   title at the turn of the year (2026-12-28 to 2027-01-03 is ISO week 53 of 2026). Expected: Today is the display
   zone's day; the title names the ISO week and its year.
5. **Properties set early and grouping by a field no row has:** `filter` and `groupBy` set before the element is
   defined; `groupBy` a key that doesn't exist or a private field. Expected: applied once defined; an unknown or
   private key falls back to the tree, with a console warning once.

Each line gets its test in the task that owns the code (Tasks 2, 3, 4, 6 and 8).

---

### Task 1: Spike, rulings and Bryntum findings

**Files:**
- Create: a throwaway page under the scratchpad (not committed), driven with Playwright against the demo host
- Modify: `docs/bryntum.md` (findings), the ledger (the Decisions as rulings)

- [ ] **Step 1: Spike** in a throwaway page with the standalone bundle's Bryntum (the demo serves it):
  - `resourceStore.filter({ id, filterBy })` on a tree store: does a match keep its ancestors? Does
    `reapplyFilterOnAdd`/`reapplyFilterOnUpdate` reapply it on `loadInlineData`, an added and an updated record?
  - `eventStore.filter` during a drag: does an update to the dragged record refilter mid-drag?
  - A year preset with day ticks: can the bottom header be weeks while ticks are days (`timeResolution` day,
    `headers` month-year and week), or does a day header row have to exist? `tickWidth: 3` with
    `infiniteScroll: false`; can `infiniteScroll` change on a live scheduler, or must the scheduler be rebuilt?
  - `hourAndDay` for the day view, and switching `viewPreset` with `startDate`/`endDate` at once.
- [ ] **Step 2: Record** each finding in `docs/bryntum.md` (the APIs we rely on, with the version), and the twelve
  Decisions plus any the spike forces as `Ruling:` lines in the ledger.

---

### Task 2: The filter model (core)

**Files:**
- Create: `js/core/src/timeline/filter.ts`
- Modify: `js/core/src/timeline/mapping.ts` (`ResourceRow.fields`, `ResourceRow.userId`; `EventRow.bookedFor`,
  `EventRow.createdBy`), `js/core/src/index.ts`
- Test: `js/core/test/filter.test.ts` (new), `js/core/test/mapping.test.ts`

**Interfaces:**
- Produces:

```ts
export interface Filter {
  readonly text?: string;
  readonly fields?: Readonly<Record<string, readonly string[]>>;
  readonly bookingTypes?: readonly string[];
  readonly mine?: boolean;
}
export interface FilterField { readonly key: string; readonly label: string; readonly options: readonly { value: string; label: string }[] }
/** The non-private select fields of the tree's resource types (Decision 2). */
export function filterFields(timeline: Timeline): FilterField[];
/** How many parts are in use: the Filter button's count. */
export function filterParts(filter: Filter): number;
/** An empty filter: no part in use. */
export function isEmptyFilter(filter: Filter): boolean;
/** A filter read from a page (property or event), with unknown keys and wrong types dropped. */
export function cleanFilter(value: unknown): Filter;
export interface FilterBooking {
  readonly kind: 'booking' | 'block'; // block: busy, private or another workspace's: follows its row
  readonly bookingTypeId?: string;
  readonly description?: string | null;
  readonly bookedFor?: string | null;
  readonly createdBy?: string | null;
  readonly resourceUserIds: readonly (string | null)[];
}
export interface FilterRow { readonly name: string; readonly fields: Readonly<Record<string, unknown>>; readonly bookable: boolean }
export interface CompiledFilter {
  readonly active: boolean;
  bookingShown(booking: FilterBooking): boolean;
  /** A resource row; group rows are kept by the store when a row below them shows. */
  rowShown(row: FilterRow, bookings: readonly FilterBooking[]): boolean;
}
export function compileFilter(filter: Filter, context: { userId: string; textFields: ReadonlySet<string> }): CompiledFilter;
```

- [ ] **Step 1: Write the failing tests:** each part alone and together (text on a name, on a description, with
  accents and case: "Équipe" matches "equipe"; fields with "" for "None"; a text field by containment; a list
  value by any element; types; mine by `booked_for`, `created_by` and the resource's user); blocks never match a
  text and always follow their row; `filterParts` counts; `cleanFilter` drops junk (`{ text: 3, fields: { a: 'x' },
  bookingTypes: [1], mine: 'yes', other: 1 }` → `{}`); `filterFields` merges a shared key and leaves out private and
  non-select fields; mapping carries `fields`, `userId`, `bookedFor`, `createdBy`.
- [ ] **Step 2: Run them to see them fail:** `pnpm -C js/core exec vitest run test/filter.test.ts test/mapping.test.ts`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them, then the whole suite** (`just test`).
- [ ] **Step 5: Snapshot 2, ledger.**

---

### Task 3: Grouping (core)

**Files:**
- Create: `js/core/src/timeline/grouping.ts`
- Modify: `js/core/src/timeline/mapping.ts` (`MappingOptions.groupBy`, `MappingOptions.noValue`; ranges from the
  tree whatever the grouping), `js/core/src/timeline/controller.ts` (passes the options through `load`),
  `js/core/src/index.ts`, `js/core/src/i18n/{en,de}.json`, `js/core/test/i18n.test.ts`
- Test: `js/core/test/grouping.test.ts` (new), `js/core/test/mapping.test.ts`

**Interfaces:**
- Produces:

```ts
export type GroupBy = 'tree' | 'none' | string; // a field key
/** The grouping to use: `tree` for one that names no field of `filterFields` (Decision: fall back, warn once in the element). */
export function knownGrouping(groupBy: string, fields: readonly FilterField[]): GroupBy;
/** The rows for a grouping (Decision 4); `noValue(label)` names the group of rows without a value. */
export function groupRows(timeline: Timeline, groupBy: GroupBy, noValue: (label: string) => string): ResourceRow[];
```

- [ ] **Step 1: Write the failing tests:** `tree` equals today's rows; `none` lists each resource of the tree once,
  by name (locale compare), with no group row; a field gives one group per option in the field's order, then
  "No <label>", leaving out empty groups, each resource once (a resource the tree holds twice too); group ids per
  Decision 4; ranges for a resource are the same under each grouping (a blocked period on a tree group still reaches
  its resources); `knownGrouping` falls back for an unknown and a private key; the texts `ui.group.no_value`.
- [ ] **Step 2–4:** fail, implement, pass; then `just test`.
- [ ] **Step 5: Snapshot 3, ledger.**

---

### Task 4: Views and navigation (elements, headless)

**Files:**
- Create: `js/elements/src/presets.ts`
- Modify: `js/elements/src/options.ts` (`View = 'day' | 'week' | 'month' | 'year'`; `controls`), `js/elements/src/range.ts`
  (day and year ranges and margins; `step`, `periodOf`, `periodTitle`), `js/core/src/i18n/{en,de}.json`
- Test: `js/elements/test/range.test.ts`, `js/elements/test/options.test.ts`, `js/elements/test/presets.test.ts` (new)

**Interfaces:**
- Produces:

```ts
export type View = 'day' | 'week' | 'month' | 'year';
/** The period of `view` that holds `date`, starting on `weekStartDay` for a week. */
export function visibleRange(view: View, date: Date, weekStartDay: number): Range; // existing, extended
/** The period `count` periods after the one that holds `date` (Decision 8). */
export function step(view: View, date: Date, count: number, weekStartDay: number): Range;
/** "Tuesday, January 12, 2027", "Week 2, 2027", "January 2027", "2027" (Decision 7). */
export function periodTitle(view: View, range: Range, translator: Translator): string;
/** ISO week number and its year. */
export function isoWeek(date: Date): { week: number; year: number };
// presets.ts
export function viewPreset(view: View, timeAxisWidth: number): object; // a Bryntum ViewPreset config
export function yearTickWidth(timeAxisWidth: number, days: number): number; // ≥ 3
```

- [ ] **Step 1: Write the failing tests:** each view's range for dates near the turn of a month and year and across
  a clock change; `step` ±1 for each view; the year window within 400 days (`loadWindow`); `isoWeek` for
  2026-12-28 (53, 2026), 2027-01-04 (1, 2027), 2027-01-03 (53, 2026); titles in English and German; `view` and
  `controls` attributes read with defaults; `yearTickWidth(300, 365)` is 3, `(4000, 365)` is 10; presets name day
  ticks for the year and hours for the day view.
- [ ] **Step 2–4:** fail, implement, pass; then `just test`.
- [ ] **Step 5: Snapshot 4, ledger.**

---

### Task 5: The controls and the filter panel (elements, plain HTML)

**Files:**
- Create: `js/elements/src/controls.ts`, `js/elements/src/filter-panel.ts`
- Modify: `js/elements/src/toolbar.ts` (a slot for our controls before the plugins' buttons), `js/elements/src/styles.css`,
  `js/core/src/i18n/{en,de}.json`, `js/core/test/i18n.test.ts`
- Test: `js/elements/test/controls.test.ts`, `js/elements/test/filter-panel.test.ts` (new), `js/elements/test/toolbar.test.ts`

**Interfaces:**
- Produces:

```ts
export interface ControlsState {
  view: View; title: string; groupBy: GroupBy; groupings: readonly { value: GroupBy; label: string }[];
  filterCount: number; expandable: boolean;
}
export interface ControlsHandlers {
  today(): void; back(): void; forward(): void; view(view: View): void; groupBy(groupBy: GroupBy): void;
  expandAll(): void; collapseAll(): void; toggleFilter(anchor: HTMLElement): void;
}
export class Controls { constructor(parent: HTMLElement, handlers: ControlsHandlers, t: Translate); render(state: ControlsState): void; get filterButton(): HTMLButtonElement }
export class FilterPanel {
  constructor(root: ShadowRoot | HTMLElement, onChange: (filter: Filter) => void, t: Translate);
  open(anchor: HTMLElement, filter: Filter, choices: { fields: readonly FilterField[]; types: readonly BookingType[] }): void;
  close(): void; get isOpen(): boolean;
}
```

**Texts** (English; German alongside): `ui.nav.today` "Today", `ui.nav.back` "Back", `ui.nav.forward` "Forward",
`ui.nav.view` "View", `ui.view.day` "Day", `ui.view.week` "Week", `ui.view.month` "Month", `ui.view.year` "Year",
`ui.nav.week_title` "Week {week}, {year}", `ui.filter.button` "{count, plural, =0 {Filter} other {Filter (#)}}",
`ui.filter.title` "Filter", `ui.filter.search` "Search", `ui.filter.none` "None", `ui.filter.types` "Booking types",
`ui.filter.mine` "Only mine", `ui.filter.clear` "Clear", `ui.group.by` "Group by", `ui.group.tree` "Workspace tree",
`ui.group.none` "None", `ui.group.no_value` "No {label}", `ui.group.expand_all` "Expand all",
`ui.group.collapse_all` "Collapse all".

- [ ] **Step 1: Write the failing tests** (happy-dom): the controls' buttons call their handlers; the view and group
  selects show the state and call back; the Filter button shows the count and `aria-expanded`; Expand/Collapse
  hide when nothing is expandable; the panel shows a search box, one multi-select (checkbox list) per field with
  "None", the types with their colors, "Only mine" and "Clear"; each change calls `onChange` with the whole filter;
  Escape and a click outside close it and return focus; texts in German.
- [ ] **Step 2–4:** fail, implement, pass; then `just test`.
- [ ] **Step 5: Snapshot 5, ledger.**

---

### Task 6: The timeline applies them

**Files:**
- Modify: `js/elements/src/os-timeline.ts` (views and presets, the navigation and its title, `groupBy` and
  `filter` properties, Expand all and Collapse all, store filters with reapply, the drag hold of Decision 11,
  `controls`, `os-view-change`, `os-filter-change`), `js/elements/src/events.ts` (both events on the timeline's
  map), `js/elements/src/index.ts`
- Test: `js/elements/test/events.test.ts`, `js/elements/test/timeline-*.test.ts` where happy-dom reaches (the event
  types; the early properties); the rest in Task 8

- [ ] **Step 1: Write the failing tests** that happy-dom allows: the event map's new types; `filter` and `groupBy`
  set before definition are kept (`#upgrade`), and read back cleaned.
- [ ] **Step 2–4:** fail, implement, pass. Build the standalone bundle and look at the demo: Projects with the
  filter and grouping, Vacation's year view, Lab equipment's day view.
- [ ] **Step 5: Whole suite and `just e2e`** (the toolbar now always shows: earlier tests that assumed a hidden
  toolbar change with a ruling), snapshot 6, ledger.

---

### Task 7: The demo's data

**Files:**
- Modify: `examples/fastapi/src/demo_host/seed.py` (Projects' tree: Engineering (Alice, Bob), Design (Chris,
  "Designer (open)"); the Person "Designer (open)" without a department or a user), `examples/fastapi/tests/test_seed.py`,
  `examples/fastapi/static/index.html` (logs the two new events)

- [ ] **Step 1: Write the failing seed test** (the tree's groups and the open role), **Step 2–4:** fail, implement,
  pass; the e2e tests that count Projects' rows change with a ruling. **Step 5: Whole suite, snapshot 7, ledger.**

---

### Task 8: End-to-end tests

**Files:**
- Create: `js/e2e/tests/filter-group.spec.ts`, `js/e2e/tests/navigation.spec.ts`

- [ ] **Step 1: Write the tests:**
1. **Done-when 8:** in Projects, the department filter keeps Engineering's people, and the Engineering group row
   stays while Design's goes; hiding Allocation leaves no Allocation bar; "Only mine" as Alice keeps her rows and
   bookings; the Filter button counts the parts; `os-filter-change` reaches the page; Clear brings everything back.
2. **Live with a filter:** with "Only mine" as Bob, a booking for Bob made through the API shows within two
   seconds; one for Alice doesn't.
3. **Done-when 9:** grouping by Department shows Engineering, Design and "No Department" (with the open role);
   Collapse all and Expand all on that grouping and on the tree; a drop onto a group row is refused; `os-view-change`
   carries `groupBy`.
4. **Done-when 10:** Vacation's year view shows twelve months with day ticks (no request over 400 days); Lab
   equipment's day view shows hours; Today, Back and Forward move by the view's step and the title follows;
   `os-view-change` tells the page.
5. **Drop with a filter** (Review Focus 2): a search that matches only Microscope 1; drag its bar to Microscope 1's
   later slot saves; the filter still applies after.
6. **`controls="off"`** hides the navigation and filter; the plugins' buttons still show.
- [ ] **Step 2: Run them**, fix what fails in the code; then the whole e2e suite.
- [ ] **Step 3: Snapshot 8, ledger.**

---

### Task 9: Docs

**Files:**
- Modify: `docs/getting-started.md` (§16: the `view` values, `controls`, the `filter` and `groupBy` properties, the
  two events, the filter's shape and what it matches, grouping), `docs/bryntum.md` (if Task 6 taught more than the
  spike), `docs/roadmap.md` (M5: Part C done, with the plan link), `examples/fastapi/README.md` (the walk-through for
  part C)
- Test: `python/open-scheduler/tests/test_docs.py` (`test_the_guide_tells_hosts_about_filtering_and_views`)

- [ ] **Step 1: The docs test (RED), the docs (GREEN), the whole suite, snapshot 9, ledger.**
