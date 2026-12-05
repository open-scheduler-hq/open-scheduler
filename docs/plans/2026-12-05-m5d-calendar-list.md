# M5 Part D: Calendar and List Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Execution method chosen by the owner:** native (implemented in one session). Then a sub-agent on the Fable model
> reviews and tests the whole batch thoroughly, **before anything is committed**. The findings are fixed, and only then
> is the batch committed to `main` and pushed.

**Goal:** Part D of M5. The views share one edit path, moved out of `<os-timeline>` first. Two new views use it:
- `<os-calendar>`, on Bryntum Calendar Community, as its own entry `@open-scheduler/elements/calendar`;
- `<os-list>`, on Bryntum Grid Community, one row per booking, which is also the approvals inbox.

The server names people (`users`) and gains `include=allowed,users` on the booking list. Spec §1.4 done-when 11–13,
§2, §11, §12.

**Architecture:**

- **One edit path (spec §2.2, §22).** Before either view exists, the timeline's loading, editing and live code moves
  into `@open-scheduler/core` as `ViewSession`. It is headless and talks to its view through a small `SessionHost`
  interface. Its menu, tooltip, plugin, form-sheet and message code moves into shared modules under
  `js/elements/src/views/`. The timeline keeps what only a Scheduler has: the tree, grouping, presets, ranges,
  snapping, and its drag and drop hooks. Its whole end-to-end suite passes unchanged after the move.
- **The calendar.** `<os-calendar>` reads through the timeline read, like the timeline, and maps the same
  `SchedulerData` into Calendar's own stores (they are Calendar's subclasses; the models are compatible). Edits go
  through `ViewSession`:
  - moving and resizing go through Calendar Community's async `beforeDragMoveEnd`/`beforeDragResizeEnd`, which await
    our promise and keep the change or drop it;
  - drawing goes through `beforeDragCreateEnd`, and a double-click on an empty spot through `beforeAutoCreate`. Both
    open our form.
  Our toolbar row is the timeline's: navigation, view picker, resource picker, Filter and the plugins' buttons.
  Calendar's own toolbar is off.
- **The list.** `<os-list>` maps the read's bookings, or the inbox's pages of `GET /v1/bookings`, to grid rows. Its
  Community features: Sort, FilterBar, ColumnPicker, ColumnResize, Stripe, and CellMenu, which carries the shared
  booking menu. Live changes come through `ViewSession` too.
- **The server.** `users` (`{id, display_name}` from the `get_user` hook) in the timeline read and in
  `GET /v1/bookings?include=users`; `include=allowed` there too, as on the timeline. An unknown value is 422.

**Tech Stack:** TypeScript strict, Vitest (happy-dom), Playwright; Bryntum Core, Grid, Scheduler and **Calendar**
Community 8.0.2 (new: `@bryntum/calendar-community`, from the public npm registry); Python (FastAPI, SQLAlchemy),
pytest on SQLite and PostgreSQL.

**Spec:** `docs/specs/2026-12-05-m5-ui-depth.md`: §1.4 done-when 11–13, §2 (all), §6, §11, §12, §18 (D), §19 (D),
§20 (D), §21, §22.

## Global Constraints

- Bryntum Community only (`CLAUDE.md` §3). This covers the `-community` packages of core, grid, scheduler and
  calendar, all at exactly 8.0.2: no `-core` or `-enterprise` package, no paid feature (Calendar's
  `ResourceView`/`Sidebar` resource filter, Grid `Group`), and no paid-tier code copied.
- One copy of Bryntum on a page. The standalone bundle holds all four elements with one Bryntum. The calendar's
  package is an optional peer dependency (`peerDependenciesMeta.optional`) of `@open-scheduler/elements`, and only
  the `./calendar` entry imports it.
- `@bryntum` packages come from the public registry (`js/.npmrc` already routes the scope there).
- Privacy (M3 §4, spec §12.5):
  - `users` names only the creators and `booked_for` of bookings the read lists, never those of private blocks or
    other workspaces' bookings;
  - a private booking is a list row with its label and times only;
  - the list shows no busy blocks and no other workspaces' bookings.
- Hints never decide: the calendar's and list's filters only hide. Every change goes through the API, and the
  server's answer is what shows.
- The window limit: no read longer than `MAX_WINDOW_DAYS` (400).
- English and German for every new message, in `js/core/src/i18n/{en,de}.json` and in core's i18n test's code list.
- TypeScript: Biome and strict mode; Python: ruff and pyright strict. `just lint` is clean.
- Every server change gets tenant-isolation tests (SQLite and PostgreSQL) and privacy-sweep probes, and its types
  reach TypeScript through `just gen-client` (`openapi.json` committed; the drift test passes).
- Run the whole suite (`just test`) at each task's end, and `just e2e` after every element change. The timeline's
  end-to-end suite guards the move.
- Commits as tony158 (signed off), built after the review from per-task snapshots, as in parts A to C.
- `docs/bryntum.md` gets the spike's findings and the Calendar and Grid features we use.

## Decisions made while planning (ledgered as rulings in Task 1)

1. **The seam.** `ViewSession` in core owns:
   - the holds (`hold(id)`, `busyUntil()`, `busy`, `whenIdle()`);
   - the edits that wait for the server (`edit(send, finalize, {held})`, `changeStatus(action, id, ask)`,
     `remove(id, finalize)`);
   - deferred loads (`requestLoad(kind)` runs now, or once the view is idle);
   - the stream: `startLive()`, `stopLive()`, and resync once idle, with live reloads throttled to one a second.

   It reaches the view only through `SessionHost`: the controller, `load(kind)`, `put(rows)`, `remove(id)`,
   `offline(on)`, `refused(result)`, `saved(detail)`, `warned(warnings)` and `settled()`. `Throttle` and
   `endingProblem` move from `elements/live.ts` to core. The shared element modules take what they need as
   functions; they don't reach into each other. The coupling `form/os-booking-form.ts` → `os-timeline.ts`
   (`HeaderSource`) goes: the type moves to `options.ts`.
2. **The calendar's toolbar is ours.** The same row as the timeline's: Today, Back, Forward, the period's title, a view
   picker (day, week, month, year, agenda), the resource picker, the Filter button and the plugins' buttons.
   Calendar's `tbar` is off. So the three views look and act alike, `controls="off"` works the same, and the texts
   are our ICU messages.
3. **The agenda shows a month** (`range: 'month'`; Bryntum's default is a year). Back and Forward move it by a month.
   Its title is the month's.
4. **Resources in the calendar.** The `resources` attribute (comma-separated ids) and the picker choose which
   resources' bookings show; without either, all of the workspace's. A booking with several picked resources shows
   once. With exactly one resource picked, its busy blocks, its private blocks and other workspaces' bookings on it
   show as read-only "Busy" entries (spec §11.1). The picker is a popover with the workspace's tree (groups as
   headings, a search, a checkbox per bookable resource), built like the form's. A change dispatches
   `os-resources-change` with `{ resources }`, so a page can keep it.
5. **All-day entries.** A booking whose type is `day` shows as an all-day entry when the display zone is the
   workspace's, the same rule the timeline's tooltip uses for days. In another zone it shows with its times, since
   a Berlin day can't be named by dates elsewhere. `half_day` types show with their times.
6. **Drawing in the calendar.** `beforeDragCreateEnd` opens the form with the drawn range, and with the picked
   resource when exactly one is picked. The handler's promise stays open while the form is, so the drawn entry
   stays. It always resolves `false`, because the entry that stays is the server's booking, put into the store from
   the form's answer. A double-click on an empty spot (`beforeAutoCreate`) opens the form with one step of the first
   type's grid, and returns `false`.
7. **The list's window.** `from` and `to` are dates, and `to` is the last day included, as the form's day types
   name their end. The window is `[from 00:00, to + 1 day 00:00)` in the display zone. Without them it runs from
   today for 90 days. Back and Forward move it by its length. A window over 400 days is cut to 400, with one console
   warning.
8. **The list's rows.** They come from the timeline read: the workspace's listed bookings, plus private bookings as
   label-and-times rows.
   - **Resources:** names in tree order, each with its amount when that isn't the resource's full capacity:
     "Laptops (2)", or with the `capacity_unit` ("Bob (40 %)").
   - **For and Created by:** names from `users`; otherwise the id. A library id shows as it is.
   - **Custom field cells:** the option labels for selects, joined with ", " for lists, ✓/blank for booleans, and
     dates in the element's locale.
   - **Sort:** by Start at first.
   - **FilterBar:** each column's filter matches the text the cell shows (`filterable` is a function over the
     shown text).
9. **The §8 filter in the list.** A row shows when its booking would show on the timeline:
   - its type passes the type filter;
   - "Only mine" passes;
   - at least one of its resources passes the field filter;
   - the text is in its description or in one of its resources' names.

   The list has the Filter button, but no grouping.
10. **The approvals inbox (`status="requested"`).** One read of today through the timeline read gives the types, the
    tree, the user and the actions. Then the view reads `GET /v1/bookings?workspace_id=…&status=requested&
    include=allowed,users` in pages of 200, up to 1,000 rows. The controller then takes those bookings as its own,
    with no window, so a live change at any date applies. Past 1,000, a note says "Showing the first 1,000
    requests". No navigation shows. `status="confirmed"` narrows a windowed list.
11. **The list's menu** (`CellMenu`) is the shared booking menu: Edit, Approve, Decline, Cancel, Delete (the list's
    own item, sent through `ViewSession.remove`), then the plugins' items. Grid's own cell items are off. A
    double-click or Enter opens the form. While a row's menu or form is open, the row is held.
12. **`os-view-change` from the new views.** The calendar sends `{ view, date, start, end }` when its mode or range
    changes. The list sends `{ view: 'list', date: from, start, end }` when its window moves. `groupBy` is only the
    timeline's (optional in the event's type). Like the timeline, neither reports its first render.
13. **CSS.** The list uses the Scheduler CSS the elements already inline, which holds Grid's. The calendar's shadow
    root gets Calendar's CSS: `calendar.thin.css` on top of ours if the spike shows that's enough, otherwise
    `calendar.css`. The spike measures both, and the bundle carries the smaller that works.
14. **Locale.** Bryntum's locale is global to a page (`LocaleManager`), so all elements on a page share Bryntum's
    language, as two timelines already do. Our own texts follow each element's `locale`. This is a known limit,
    documented, not changed here.

## Review Focus

1. **The move keeps the timeline as it was:** drags, resizes and status actions while live changes arrive; a 412 that
   reloads; a resync while a form is open; plugins' items and lines; the offline mark. Expected: every timeline e2e
   test passes unchanged, and the session's unit tests pin holds, deferred loads and resync-when-idle.
2. **Calendar drags that the server refuses**, including a drag of a booking a live change has just moved, and a
   resize past the type's maximum. Expected: the entry snaps back, with the translated message in a toast, and the
   server's version shows after the hold ends.
3. **The inbox and live changes from elsewhere:**
   - approved in another window: the row leaves within two seconds;
   - a new request at a date a year out: it appears;
   - a request made private: the row shows its label only;
   - over 1,000 requests: the note shows.
4. **Day types and zones in the calendar:** Vacation's day bookings as all-day entries in Berlin; with
   `time-zone="America/New_York"`, timed entries at New York times; a drag of an all-day entry to another day saves
   whole days.
5. **Three filters at once in the list:** a FilterBar cell, the §8 filter and `status`, together. A live change to a
   row that one of them hides. Expected: a row shows only when all three keep it; the change applies when the row
   shows again.

Each line gets its test in the task that owns the code (Tasks 3, 4, 6, 7 and 9).

---

### Task 1: Spike, install, rulings and Bryntum findings

**Files:**
- Modify: `js/elements/package.json` (`@bryntum/calendar-community` 8.0.2 as a dev dependency and an optional peer
  dependency), `js/pnpm-lock.yaml`
- Create: a throwaway spike page and script in the scratchpad (not committed), driven by Playwright
- Modify: `docs/bryntum.md` (findings and the version), the ledger (the Decisions as rulings)

- [ ] **Step 1: Install** `@bryntum/calendar-community@8.0.2` in `js/elements` (dev dependency, optional peer
  dependency with `peerDependenciesMeta`). Check that `pnpm why @bryntum/scheduler-community` shows one version.
- [ ] **Step 2: Spike**, in a shadow root with our inlined CSS:
  1. Calendar Community in a shadow root:
     - which CSS file it needs on top of ours: `calendar.thin.css` or `calendar.css`;
     - the day, week, month, year and agenda modes;
     - `range: 'month'` on the agenda;
     - `weekStartDay`.
  2. `beforeDragMoveEnd` and `beforeDragResizeEnd` returning a promise that resolves `false` after 500 ms: does the
     entry snap back? With `true`, does it keep the proxy's dates until we put the server's version?
  3. `beforeDragCreateEnd` with a promise open for 10 s: does the drawn entry stay meanwhile? Is it gone after
     `false`? Does `beforeAutoCreate` returning `false` make nothing?
  4. An event assigned to two resources: does the week view show it once?
  5. `eventMenu` with our items and `processItems`; `eventTooltip` with a template.
  6. `allDay` events, and how a day-based event's dates read after a drag.
  7. `dateRangeChange`: when does it fire? Does it fire on the first render?
  8. Grid Community in a shadow root:
     - `cellMenu` with our items and its default items off;
     - `filterBar` with a `filterable` function;
     - `columnPicker` hiding and showing columns;
     - `sort` on a column whose renderer shows HTML (sorting by a `sortable` function).
- [ ] **Step 3: Record** each finding in `docs/bryntum.md` (a "Calendar and Grid in part D" section, and the log
  row). Record the fourteen Decisions plus any the spike forces as `Ruling:` lines in the ledger. **Whole suite,
  snapshot 1, ledger.**

---

### Task 2: The server names people, and the booking list includes more

**Files:**
- Create: `python/open-scheduler/src/open_scheduler/service/users.py` (`users_named(ctx, ids) -> list[UserOut]`: one
  `get_user` call per id; it skips the library's own ids and unknown users, and returns nothing without the hook)
- Modify:
  - `service/__init__.py` (`Scheduler.get_user` and `users_known` use it, unchanged in behaviour);
  - `service/timeline.py` (`users` from the listed bookings' `created_by` and `booked_for`);
  - `service/bookings.py` (`list` gains `include`: `allowed` as the timeline's `booking_actions`, `users` over the
    page's items);
  - `api/routes/bookings.py` (`include` through `included(include, ("allowed", "users"))`);
  - `api/schemas.py` (`BookingPage(Page[BookingOut])` with `allowed: dict[str, list[BookingAction]] | None` and
    `users: list[UserOut] | None`; `users: list[UserOut]` on the timeline read);
  - `data_out/csv_exports.py`, if the page type changes under it;
  - `openapi.json`, `js/core/src/api/schema.ts` (`just gen-client`)
- Test:
  - `python/open-scheduler/tests/api/test_users_names.py` (new);
  - `tests/api/test_bookings_include.py` (new);
  - `tests/api/test_tenant_isolation.py` (the include variants in `snapshot()` and in `@check("GET", "/bookings")`);
  - `tests/api/test_privacy_sweep.py` (`ZED`, named only in private data, appears in no `users`)

- [ ] **Step 1: Write the failing tests:**
  1. The timeline read's `users` names Bob and Alice (created_by and booked_for), once each, from the hook. It
     leaves out:
     - creators of private blocks;
     - other workspaces' bookings;
     - `open-scheduler` and `plugin:…` ids.
     Without the hook (`users_known` false) it is `[]`. A hook that raises for one id leaves that id out and logs it,
     as `get_user` does.
  2. `GET /v1/bookings?workspace_id=…&status=requested&include=allowed,users`:
     - `allowed` maps each listed id to the timeline's actions for it (Alice gets `approve`, Bob doesn't);
     - `users` names the page's people;
     - without `include`, both are absent;
     - `include=salary` is 422 `value.invalid` at `include` with `unknown_include`.
  3. The hook is called once per person per read (a counting hook).
  4. Isolation: another tenant's `users` and `allowed` never appear (SQLite and PostgreSQL). Privacy sweep: `ZED`
     never appears.
- [ ] **Step 2: Run** them (`cd python && uv run pytest -q open-scheduler/tests/api/test_users_names.py
  open-scheduler/tests/api/test_bookings_include.py`). Expected: FAIL (no `users`; `include` unknown).
- [ ] **Step 3: Implement** as listed above; `just gen-client`.
- [ ] **Step 4: Run** them, then `just test-pg open-scheduler/tests/api` and the whole suite. Expected: PASS; the
  drift test is green with the new `openapi.json`.
- [ ] **Step 5: Snapshot 2, ledger.**

---

### Task 3: `ViewSession`, the shared edit path (core)

**Files:**
- Create: `js/core/src/views/session.ts`, `js/core/src/views/index.ts` (exported from `js/core/src/index.ts`)
- Move: `Throttle` and `endingProblem` from `js/elements/src/live.ts` to `js/core/src/views/live.ts` (elements
  re-imports them)
- Modify: `js/core/src/timeline/controller.ts`:
  - `takeList(bookings, allowed, users)`, which takes listed bookings with no window, for the inbox;
  - `users`, the read's names;
  - `nameOf(id)`, the user's name or the id
- Test:
  - `js/core/test/session.test.ts` (new), with a fake controller and host;
  - `js/core/test/controller.test.ts` (`takeList`, `nameOf`, live ops outside any window after `takeList`)

**Interfaces:**
- Produces:
  ```ts
  export type LoadKind = 'range' | 'reload';
  export interface SessionHost {
    readonly controller: TimelineController | undefined;
    load(kind: LoadKind): Promise<boolean>;      // the view reads its window; false: superseded or failed
    put(rows: BookingRows): Promise<void>;        // the server's version takes the view's
    remove(id: string): void;                     // the booking leaves the view
    offline(on: boolean): void;
    refused(result: Refusal): void;               // a refusal or error: message, event, reload on 412/404
    saved(detail: BookingSavedDetail): void;      // os-booking-saved
    deleted(id: string): void;                    // os-booking-deleted
    warned(warnings: readonly Warning[]): void;
    failed(problem: Problem): void;               // os-error (the stream ended)
    settled(): void;                              // an edit was answered or a hold ended: a waiting filter applies
  }
  export class ViewSession {
    constructor(host: SessionHost, options?: { reloadEveryMs?: number });
    hold(id: string): () => void;
    holdAll(ids: readonly string[]): () => void;
    busyUntil(): () => void;
    get busy(): boolean;
    get editing(): boolean;                       // an edit waits for its answer
    whenIdle(): Promise<void>;
    requestLoad(kind: LoadKind): Promise<void>;  // now, or once idle (a reload wins over a range)
    edit(send: (c: TimelineController) => Promise<EditResult>, finalize: (ok: boolean) => void,
         options?: { held?: string }): Promise<void>;
    changeStatus(action: StatusAction, id: string, ask: () => Promise<{ comment?: string } | null>): Promise<void>;
    remove(id: string, finalize?: (ok: boolean) => void): Promise<void>;
    startLive(enabled: boolean, visible: boolean): void;
    stopLive(): void;
    reset(): void;                                // disconnected: releases waiters, stops the stream
  }
  ```
  - `TimelineController.takeList(page: { bookings: Booking[]; allowed: Record<string, BookingAction[]>; users:
    User[] }): void`
  - `get users(): readonly User[]`
  - `nameOf(id: string | null): string`

- [ ] **Step 1: Write the failing tests:**
  1. `edit`: a refusal finalizes `false` and calls `refused`. A success finalizes `true`, then `put`s the server's
     version, then `saved`. The held booking's live changes wait until the answer.
  2. `requestLoad` while busy waits, and a later `reload` wins over a waiting `range`. It runs once the last hold
     or edit ends.
  3. A resync waits until idle, then calls `load('reload')` and answers the new `lastSeq`. A resync for a replaced
     controller throws.
  4. Live: ops for a held booking wait for `release`; a `reload` op calls `load('reload')` at most once a second
     (fake timers).
  5. `changeStatus`:
     - `ask` answering null sends nothing;
     - a shown answer `put`s, a hidden one `remove`s;
     - both call `saved`.
  6. `remove` calls `deleted` on success and `refused` on a refusal.
  7. `takeList`: the bookings are known; live ops at any date apply (no window); `nameOf` gives the name or the id.
- [ ] **Step 2: Run** them (`pnpm -C js/core exec vitest run test/session.test.ts test/controller.test.ts`).
  Expected: FAIL (no module).
- [ ] **Step 3: Implement** them, moving the timeline's code as it is (`#edit`, `#settle`, `#busy`, `#loadIfIdle`,
  `#hold`, `#busyUntil`, `#startLive`, `#stopLive`, `#resync`, `#applyChange`, `#changeStatus`, the delete in
  `#onDelete`), with the timeline's comments.
- [ ] **Step 4: Run** them, then the whole suite. Expected: PASS.
- [ ] **Step 5: Snapshot 3, ledger.**

---

### Task 4: The timeline on the shared path (elements)

**Files:**
- Create in `js/elements/src/views/`:
  - `booking-menu.ts`: `bookingMenuEntries(record: MenuRecord, words, extras)` gives neutral entries `{ id, text,
    icon, weight, hidden, separator, onItem }`: Edit, the status items, the plugins' items. `MenuRecord` is
    `{ status, allowed, inert, creating }`.
  - `booking-tooltip.ts`: `bookingTooltip(record: TipRecord, deps)`, the timeline's `#tooltip`.
  - `view-plugins.ts`: `ViewPlugins`: the registry subscription, server plugins, texts version and translator sync,
    `viewContext`, `bookingContext`, `barLine`, `tooltipLines` and toolbar items.
  - `form-sheet.ts`: `FormSheet`: `#openForm` and `#formSaved`, with the session's holds.
  - `messages.ts`: `ViewMessages`: toasts, the offline mark, `refused`/`failed`/`warned` and their events.
  - `bryntum-rows.ts`: `putRows(stores, rows, words, provisional?)` and `removeRows(stores, id)` on an event and
    an assignment store, Scheduler's or Calendar's.
- Modify:
  - `js/elements/src/os-timeline.ts`: uses `ViewSession` and the modules above, and keeps its Scheduler code;
  - `js/elements/src/options.ts`: `HeaderSource` moves here;
  - `js/elements/src/form/os-booking-form.ts`: imports it from there;
  - `js/elements/src/live.ts`: re-exports from core, or goes
- Test:
  - `js/elements/test/booking-menu.test.ts` (new): the entries per status and `allowed`, and inert records get
    none;
  - `js/elements/test/booking-tooltip.test.ts` (new): busy, private, other workspace, day text, plugin lines;
  - the existing elements tests;
  - the whole e2e suite (105 tests), unchanged

- [ ] **Step 1: Write the failing unit tests** for the menu entries and the tooltip, from the timeline's current
  behaviour.
- [ ] **Step 2: Run** them. Expected: FAIL (no modules).
- [ ] **Step 3: Move the code**, one module at a time, running `pnpm -C js/elements typecheck` and the timeline's e2e
  specs that cover it after each:

  | Module | e2e specs to run after it |
  |---|---|
  | messages | `live`, `approvals` |
  | menu | `approvals`, `permissions`, `plugins` |
  | tooltip | `timeline`, `privacy` |
  | plugins | `plugins*` |
  | form sheet | `form-timeline` |
  | session | all |

  The timeline adapts its Scheduler hooks to the session's `edit(send, finalize)`.
- [ ] **Step 4: Run** the unit tests, the whole suite and the **whole e2e suite**. Expected: everything passes, and no
  e2e test changed.
- [ ] **Step 5: Snapshot 4, ledger** (with the lines moved and what stayed).

---

### Task 5: List rows, names and texts (core)

**Files:**
- Create: `js/core/src/views/list.ts`:
  - `listRows(read: Timeline, bookings, options) -> ListRow[]`, with `ListRow { id, kind: 'booking' | 'private',
    status, typeId, typeName, color, resources: string, start, end, endDay?, bookedFor, createdBy, description,
    fields: Record<string, string>, allowed, record facts for §8 }`;
  - `listColumns(read) -> ListColumn[]`: the custom field columns, keyed and labelled by the first type that has the
    key;
  - `listWindow(from, to, today, zone)`: Decision 7;
  - `listMatches(filter, row, read)`: Decision 9
- Create: `js/core/src/views/inbox.ts`: `readInbox(client, workspaceId, { limit: 1000, page: 200 })` gives
  `{ bookings, allowed, users, more }`
- Modify: `js/core/src/i18n/en.json`, `de.json` (column names, the inbox note, the resource picker's texts, "Busy",
  the list's title), `js/core/test/i18n.test.ts` (the codes)
- Test: `js/core/test/list.test.ts`, `js/core/test/inbox.test.ts` (with a fake fetch)

- [ ] **Step 1: Write the failing tests:**
  1. Rows:
     - resources in tree order with amounts ("Laptops (2)", "Bob (40 %)"), and no amount at full capacity;
     - a day type's end is its last day in the workspace's zone;
     - For and Created by from `users`, else the id;
     - the description's first line;
     - select labels, list joins, ✓ for true;
     - a private booking with its label and times only.
  2. Columns: one per custom key, labelled by the first type that has it, in the read's order.
  3. The window:
     - no `from` or `to`: today plus 90 days;
     - `to` is included;
     - over 400 days it is cut, with a flag for the warning;
     - Back and Forward move by its length.
  4. The §8 filter on rows (Decision 9), with a property test: a row shows only when the timeline would show its
     booking on some row.
  5. Inbox paging:
     - pages of 200 follow `next_cursor`;
     - it stops at 1,000 with `more: true`;
     - `allowed` and `users` are merged across pages;
     - a refused page throws the problem.
- [ ] **Step 2–4:** fail, implement, pass (`pnpm -C js/core exec vitest run test/list.test.ts test/inbox.test.ts`),
  then the whole suite.
- [ ] **Step 5: Snapshot 5, ledger.**

---

### Task 6: `<os-list>`

**Files:**
- Create: `js/elements/src/os-list.ts`, `js/elements/src/list-options.ts` (attributes: `api-base`, `workspace`,
  `locale`, `time-zone`, `credentials`, `live`, `from`, `to`, `status`, `mine`, `controls`)
- Modify:
  - `js/elements/src/index.ts`: `defineElements` defines `os-list`;
  - `js/elements/src/events.ts`: `OsListEventMap`; `os-view-change`'s `groupBy` becomes optional;
  - `js/elements/src/controls.ts`: the list's navigation (Back, Forward, Today, and the window's title); in the
    inbox, the title only
- Test: `js/elements/test/list-options.test.ts` (attributes, defaults, `mine`, `status`), and
  `js/elements/test/events.test.ts`

- [ ] **Step 1: Write the failing unit tests** for the options and the event map.
- [ ] **Step 2–3: Fail, then implement.** The element:
  - the properties `getHeaders`, `registry` and `filter`, and the methods `reload()` and `dialog()`, as the
    timeline has them;
  - Bryntum `Grid` (Community) in a shadow root, with the Scheduler CSS we inline;
  - features `sort` (Start ascending), `filterBar` (each column's `filterable` matches its shown text),
    `columnPicker`, `columnResize`, `stripe` and `cellMenu`; `cellEdit` off;
  - columns from `listColumns`: Created by, Description and the custom ones hidden at first;
  - the window read through the controller, or the inbox (Decision 10);
  - `ViewSession` for edits, live and holds, with `put`/`remove` on the grid's store;
  - the §8 filter as a store filter (id `os-filter`), `status` and `mine` as another (`os-status`), and FilterBar's
    own filters, all at once;
  - the menu from `bookingMenuEntries`, mapped onto `cellMenu`; Delete through `session.remove`;
  - double-click or Enter opens `FormSheet`;
  - the toolbar holds the plugins' buttons, the Filter button and the navigation;
  - `os-view-change` (Decision 12).
- [ ] **Step 4: Pass**, build, and look at it in the demo host (Task 8's page can come early as a scratch page).
  Then the whole suite and `just e2e`.
- [ ] **Step 5: Snapshot 6, ledger.**

---

### Task 7: `<os-calendar>` and its entry

**Files:**
- Create: `js/elements/src/calendar/os-calendar.ts`, `js/elements/src/calendar/index.ts` (`defineCalendar()`),
  `js/elements/src/calendar/assets.ts` (Calendar's CSS, Decision 13), `js/elements/src/resource-picker.ts` (the
  picker popover, plain HTML), `js/elements/src/calendar-options.ts` (`view`: `day`, `week`, `month`, `year` or
  `agenda`; `resources`)
- Modify:
  - `js/elements/package.json`: exports `"./calendar"`;
  - `js/elements/vite.config.ts`: library entries `index` and `calendar/index`; the standalone entry
    `src/standalone.ts` imports both;
  - `js/elements/src/events.ts`: `OsCalendarEventMap` with `os-resources-change`;
  - `js/elements/src/range.ts`: the agenda's step and title;
  - `js/elements/src/controls.ts`: the views a host shows, and the resource picker's button
- Test:
  - `js/elements/test/calendar-options.test.ts`;
  - `js/elements/test/resource-picker.test.ts` (happy-dom: search, groups as headings, checkboxes, the change event);
  - `js/elements/test/range.test.ts` (the agenda);
  - `js/elements/test/package-exports.test.ts` (new: `index` doesn't import the calendar; `./calendar` resolves)

- [ ] **Step 1: Write the failing unit tests** above.
- [ ] **Step 2–3: Fail, then implement.** The element:
  - the properties `getHeaders`, `registry` and `filter`, and the methods `reload()` and `dialog()`, as the
    timeline has them;
  - Bryntum `Calendar` (Community) with `tbar: null`, `eventEdit: false`, `weekStartDay` from the locale, the agenda
    at a month (Decision 3), and `date`/`mode` set from our controls;
  - stores from `SchedulerData` (`storeEvent`, `putRows` from `bryntum-rows.ts`), filtered by the picked resources
    (Decision 4) and by the §8 filter (the timeline's booking predicate);
  - all-day entries per Decision 5;
  - drags through `beforeDragMoveEnd`/`beforeDragResizeEnd`, returning `session.edit`'s outcome as a promise, with
    the times snapped to the type's grid before sending (the timeline's snapping);
  - drawing and double-click per Decision 6;
  - `eventMenu` and `eventTooltip` from the shared modules;
  - the toolbar as Decision 2;
  - under 600 px of its own width at the first render, the agenda;
  - `os-view-change` (Decision 12) and `os-resources-change`.
- [ ] **Step 4: Pass**, build both entries and the standalone file, and check that the standalone file holds one
  Bryntum (`grep -c "core8-0-2"` or Bryntum's own version check in the console). Then the whole suite and
  `just e2e`.
- [ ] **Step 5: Snapshot 7, ledger.**

---

### Task 8: The demo's pages

**Files:**
- Create:
  - `examples/fastapi/static/calendar.html`: workspace, locale, zone and resource choosers; Lab equipment with
    Microscope 1 picked at first;
  - `examples/fastapi/static/list.html`: workspace, locale, `from`/`to`, `status`;
  - `examples/fastapi/static/approvals.html`: Vacation, `status="requested"`; the user switcher shows Alice first
- Modify:
  - `examples/fastapi/src/demo_host/app.py`: the routes `/demo/calendar`, `/demo/list` and `/demo/approvals`
    (`/demo/inbox` is the webhook inbox);
  - the pages' links in `index.html` and `form.html`;
  - `examples/fastapi/tests/test_app.py`
- Test: `examples/fastapi/tests/test_app.py` (the three routes answer HTML with no-store)

- [ ] **Step 1–4: The failing route tests, the pages, pass.** Look at each page in the browser as Alice, Bob and
  Chris.
- [ ] **Step 5: Whole suite, snapshot 8, ledger.**

---

### Task 9: End-to-end tests

**Files:**
- Create: `js/e2e/tests/calendar.spec.ts`, `js/e2e/tests/list.spec.ts`, `js/e2e/tests/inbox.spec.ts`
- Modify: `js/e2e/tests/helpers.ts` (opening the new pages)

- [ ] **Step 1: Write the tests:**
  1. **Done-when 11:**
     - the calendar shows Microscope 1's week: its bookings, and "Busy" for Microscope 2's maintenance only when
       Microscope 2 alone is picked, and for the other workspaces' bookings on Microscope 1;
     - a drag onto a conflict snaps back with the message, and a drag to a free slot saves (`os-booking-saved`, and
       after a reload it's still there);
     - drawing opens the form with Microscope 1, and saving shows the booking;
     - in a 500 px page it starts in the agenda.
  2. **Calendar zones** (Review Focus 4): Vacation's day bookings are all-day entries; in New York they show
     timed.
  3. **Done-when 12:**
     - `/demo/approvals` as Alice lists Bob's requests;
     - "Approve" from the row's menu removes the row;
     - a second context as Chris, with `<os-list>` on Vacation's window, shows the booking confirmed within two
       seconds;
     - a request Bob makes in a third context appears in Alice's inbox within two seconds.
  4. **Done-when 13:**
     - sorting by Type, then by Start, descending;
     - FilterBar on Resources: "Microscope" keeps only those rows;
     - the column picker shows the "Ticket" column in Projects, with the demo's ticket values;
     - the §8 filter together with FilterBar (Review Focus 5).
  5. **The inbox's live corner cases** (Review Focus 3): a request at a date a year out appears; a request that
     turns private shows its label only.
- [ ] **Step 2: Run them**, fix what fails in the code (each fix with its cause in the ledger), then the whole e2e
  suite.
- [ ] **Step 3: Snapshot 9, ledger.**

---

### Task 10: Docs

**Files:**
- Modify:
  - `docs/getting-started.md`: §8's table gains the two elements; §16 gains "The calendar" and "The list and the
    approvals inbox" (attributes, properties, events, the `./calendar` entry and its optional peer, `include` and
    `users`);
  - `docs/bryntum.md`: the Calendar and Grid Community features we use, and why our form and toolbar;
  - `docs/roadmap.md`: M5 part D done, with the plan link;
  - `examples/fastapi/README.md`: the pages, and the walk-through for part D;
  - `docs/api.md` (or wherever the guide lists `include`): `include=allowed,users` on bookings
- Test: `python/open-scheduler/tests/test_docs.py` (`test_the_guide_tells_hosts_about_the_calendar_and_the_list`)

- [ ] **Step 1: The docs test (RED), the docs (GREEN), the whole suite, snapshot 10, ledger.**
