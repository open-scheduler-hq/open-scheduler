# M5 Part E: Utilization Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Execution method chosen by the owner:** native (implemented in one session). Then a sub-agent on the Fable model
> reviews and tests the whole batch thoroughly, **before anything is committed**. The findings are fixed, and only then
> is the batch committed to `main` and pushed.

**Goal:** Part E of M5. A new read, `GET /v1/workspaces/{id}/utilization`, measures how much of each resource's
capacity its shared bookings use, per day, week or month, from a plain-Python engine. `<os-timeline>` draws it as a
strip at the bottom of each row, with groups added up in the client. Spec §1.4 done-when 14, §13, §14.

**Architecture:**

- **The engine** (`engine/utilization.py`, spec §13.4) knows nothing of the database. For one resource it takes:
  - its capacity C and its working-time pieces (M2's `working_time`, or the whole window without a calendar);
  - its away loads (`everywhere` types) and its booked loads (`shared` types), as intervals with amounts;
  - the buckets.

  It cuts time at every change point. Between two change points, away and booked are constant. It integrates exactly
  (`Fraction`) and returns, per bucket: `state`, `present`, `available`, `booked` and `ratio` (§13.2). Buckets come
  from `utilization_buckets(start, end, step, zone, week_start)`: days, weeks or months in the workspace's zone,
  clipped to the window.
- **The service** (`service/utilization.py`):
  - it checks the window (the timeline's 400 days) and `workspace.view`;
  - it lists the workspace's resources in tree order, each once;
  - it gathers their calendar chains as the working-time rule does;
  - it reads their `requested`/`confirmed` bookings of `everywhere` and `shared` types in **any** workspace of the
    tenant, with each allocation's amount (null means the resource's capacity);
  - it hands everything to the engine and rounds to 4 decimals.
- **The core** (`core/src/timeline/utilization.ts`) holds:
  - the typed call;
  - the bucket per view: day for day, week and month; week from the locale's first day for year;
  - group aggregation (Σ booked ÷ Σ available over the working members a group shows);
  - the colour level;
  - the hover text;
  - `UtilizationFeed`, which reads again 500 ms after the last change that touches the window, latest answer wins.
- **The element:**
  - the strip is painted by `utilizationHtml` in the same `renderRow` layer as non-working time;
  - while the strip is on, `resourceMargin` is `{ start: 10, end: 18 }`, so bars stay above it;
  - group rows get their group's strip across the whole row;
  - the hover goes through the schedule tooltip's `getText` when the pointer is over the strip's band or a group row;
  - a `utilization` attribute and a toolbar toggle turn it on, and `os-view-change` reports it.

**Tech Stack:** Python (FastAPI, SQLAlchemy, Hypothesis), pytest on SQLite and PostgreSQL; TypeScript strict, Vitest
(happy-dom), Playwright; Bryntum Scheduler Community 8.0.2.

**Spec:** `docs/specs/2026-12-05-m5-ui-depth.md`: §1.4 done-when 14, §13, §14, §18 (E), §19 (E), §20 (E), §21, §22,
§23.

## Global Constraints

- Bryntum Community only (`CLAUDE.md` §3): no paid feature (`ResourceTimeRanges`, `Summary`, `NonWorkingTime`
  stay unused), no paid-tier code. The strip is our own rendering in our own layer.
- The window limit: no read longer than `MAX_WINDOW` (400 days); it bounds the buckets too.
- Privacy (§13.3): the response holds loads only. No booking, type, reason, description or person appears, and
  another workspace's private booking adds only its load.
- Tenancy: every query goes through the storage layer's tenant filter. Tenant-isolation tests (SQLite and PostgreSQL)
  and a privacy-sweep probe for the new route; `test_every_route_has_an_isolation_check` and
  `test_every_route_has_a_probe` stay green.
- Types reach TypeScript through `just gen-client` (`openapi.json` committed; the drift test passes). Never hand-write
  the response type.
- English and German for every new message, in `js/core/src/i18n/{en,de}.json`, and each new code and param in
  `js/core/test/i18n.test.ts` (`UI`, `SAMPLE_PARAMS`).
- TypeScript: Biome and strict mode; Python: ruff and pyright strict. `just lint` is clean.
- Run the whole suite (`just test`) at each task's end, and `just e2e` after every element change.
- Commits as tony158 (signed off), built after the review from per-task snapshots, as in parts A to D.
- `docs/bryntum.md` gets the spike's findings (`resourceMargin` with the strip's layer).

## Decisions made while planning (ledgered as rulings in Task 1)

1. **Exact arithmetic in the engine.** Integrals are `Fraction`s of capacity × seconds, so splitting a bucket adds up
   exactly (§13.4). The service turns them into hours, rounded to 4 decimals (`Number`). `ratio` is computed from the
   exact values, then rounded.
2. **Shares, not units.** `available` = ∫ available ÷ C over P and `booked` = ∫ booked ÷ C over P (§13.2), in hours. So
   a group adds values of resources with different units.
3. **`step` defaults to `day`, `week_start` to 1.** `step` is one of `day`, `week`, `month`; anything else, or a
   `week_start` outside 1–7, is 422 `value.invalid`.
4. **Bucket bounds in the response** carry the workspace zone's offset (`2027-01-04T00:00:00+01:00`), as §13.3 shows.
   The client draws each cell at its real instant in the display zone.
5. **Tree order.** `tree_order` (now in `data_out/csv_exports.py`) moves to `service/tree.py`, and both the CSV export
   and utilization use it. Resources reached twice through the tree appear once. A workspace resource that the tree
   doesn't reach comes last, by name.
6. **The client reads the time axis, not only the visible window.** Outside the year view the axis is wider than
   what's visible (infinite scroll). Cells are drawn across the whole axis. The read is clipped to 400 days around
   the visible start.
7. **Levels:** `calm` while ratio ≤ 0.8, `full` while ≤ 1.0, `over` above 1.0. `away` is hatched, `off` draws nothing.
   Exactly 80 % is calm, exactly 100 % is full.
8. **The cell's text** is the percentage, rounded to a whole number, in the locale's format (`Intl.NumberFormat`,
   `style: 'percent'`: "120%" in English, "120 %" in German). It shows when the cell is at least 36 px wide.
9. **The hover text.** For a person, `{name}, {period}: {booked} of {available} {unit} booked ({percent})`, where:
   - `booked` = booked ÷ present × C and `available` = available ÷ present × C, one decimal at most;
   - so "Alice, Wed, Dec 9: 120 of 100 % booked (120%)" and "Bob, week 50: 50 of 100 % booked (50%)".

   Away cells read `{name}, {period}: Away`. A group reads `{name}, {period}: {percent} booked`, since its members'
   units may differ. Off cells add nothing. `{period}` is the day ("Wed, Dec 9") or "week {week}", numbered with the
   locale's first day as the titles are (`weekNumber`).
10. **Group state.** A group is:
    - `working` in a bucket when any member it shows is working;
    - else `away` when any is away;
    - else `off`.

    "Members it shows" are the distinct resources of the bookable rows under it that the filter keeps. They're
    collected from Bryntum's tree, which skips filtered-out records.
11. **Turning it on.**
    - The `utilization` attribute turns the strip on, unless its value is `off` or `false`.
    - The toolbar's "Utilization" toggle (`aria-pressed`) flips it until the attribute changes again, as the grouping
      select does for `groupBy`.
    - `os-view-change`'s detail gains `utilization: boolean`.
    - The `utilization` property reads and sets it.
12. **Freshness.** `UtilizationFeed.show(window)` reads at once. Then it reads again 500 ms after the last change:
    - the event store's and assignment store's `change` events, which cover edits, snap-backs and live changes;
    - a reload.

    An answer for an older window or request never paints. A filter change regroups without reading. The read
    pauses while the strip is off.
13. **The demo.**
    - Bob's vacation: confirmed, Thursday and Friday of week 2 (`at(10)`–`at(12)`), inside his Apollo allocation.
    - Projects turns `utilization` on: the demo page sets the attribute when the chosen workspace is named
      "Projects", and keeps the toggle's choice in the address afterwards.

## Review Focus

1. **Zones and clock changes:**
   - a Berlin workspace viewed with `time-zone="America/New_York"`: each day cell starts at Berlin's midnight, shown
     at 6 PM New York time;
   - the day of a clock change counts 23 or 25 hours when the resource works around the clock;
   - a `week_start` of 7 starts weeks on Sundays.

   Expected: engine tests pin the hours; a core test pins the cells' positions in another display zone.
2. **Changes that touch the window:** a live change from another window, an edit, a drag the server refuses, and a
   burst of them. Expected: one read 500 ms after the last change; an answer that arrives after the window moved
   never paints; nothing reads while the strip is off.
3. **Groups under filters and grouping:** a group counts only the members the filter shows. Grouping by a field gives
   each field group its strip. A group whose shown members are all off draws nothing, and one with no shown members
   draws nothing. Expected: core tests for the aggregate, an e2e check of Engineering's cell, and the property that a
   group's ratio lies between its working members' smallest and largest.
4. **Loads at the edges:**
   - away at partial load (50 % away halves what's available);
   - an allocation without an amount (full capacity);
   - a booking that spans the window's start or end;
   - a booking in another workspace, private or not;
   - an on-call (`workspace`) booking, which counts for nothing;
   - a cancelled or declined booking, which counts for nothing;
   - a resource on two of a booking's allocations at once is impossible (unique), so it isn't a case.

   Expected: fixed engine cases and API tests.
5. **The strip and the bars share the row.** With the strip on, bars end 18 px above the row's bottom and the strip
   sits in that band. Turning it off gives the bars their old height. A row drawn while the read is pending shows no
   strip, not stale cells. A group row's strip covers the row. Expected: e2e checks of a bar's box and the strip's box.

Each line gets its test in the task that owns the code (Tasks 2, 3, 4, 5 and 7).

---

### Task 1: Spike, rulings and Bryntum findings

**Files:**
- Create: `.superpowers/sdd/2026-12-05-m5e-utilization/progress.md` (the ledger; git-ignored),
  `private/scripts/snapshot-m5e.sh` (a copy of part D's, for this workspace)
- Modify: `docs/bryntum.md` (the spike's findings)

- [ ] **Step 1: The ledger**, with the plan's identity line, the 13 decisions above as `Task 1: Ruling:` lines, and the
  pre-flight rows (Task 3 produces the response that Task 4 consumes; Task 4 produces what Task 5 paints).
- [ ] **Step 2: The spike**, a throwaway Playwright test against the demo, in the scratchpad:
  1. On the Projects timeline, set `scheduler.resourceMargin = { start: 10, end: 18 }` at runtime. Measure a bar's box
     in a row before and after: its bottom moves up by 8 px.
  2. Add a 14 px absolutely placed child at the bottom of the row's `.os-ranges` layer. It shows below the bars, and
     the layer still takes no pointer events: the schedule tooltip's `getText` still runs over it.
  3. Set `{ start: 10, end: 10 }` back: the bars return to their height, which `null` wouldn't do (research:
     `changeResourceMargin(null)` keeps the old value).
  4. On a group row (bookable false), the same layer exists, and a child with `inset-block: 0` covers the row.
- [ ] **Step 3: `docs/bryntum.md`**: a section "What the utilization strip uses": `resourceMargin` as `{ start, end }`
  at runtime and its `null` trap, the strip in our `renderRow` layer, the hover through `getText`, and a verification
  log row "M5 part E". Snapshot 1, ledger.

---

### Task 2: The engine

**Files:**
- Create: `python/open-scheduler/src/open_scheduler/engine/utilization.py`
- Test: `python/open-scheduler/tests/engine/test_utilization.py`, `tests/engine/test_utilization_properties.py`

**Interfaces:**
- Produces:
  - `class Step(StrEnum): DAY = "day"; WEEK = "week"; MONTH = "month"`
  - `@dataclass(frozen=True) class Load: start: datetime; end: datetime; amount: Decimal` (UTC, amount in capacity
    units; the service resolves null to C)
  - `@dataclass(frozen=True) class ResourceLoads: capacity: Decimal; working: Sequence[Interval]; away:
    Sequence[Load]; booked: Sequence[Load]`
  - `class State(StrEnum): OFF = "off"; AWAY = "away"; WORKING = "working"`
  - `@dataclass(frozen=True) class Measure: state: State; present: Fraction; available: Fraction; booked: Fraction`
    (hours) with `ratio -> Fraction | None` (`booked / available` when working)
  - `def utilization_buckets(start: datetime, end: datetime, step: Step, zone: ZoneInfo, week_start: int = 1) ->
    list[Interval]`
  - `def measure(loads: ResourceLoads, buckets: Sequence[Interval]) -> list[Measure]`

- [ ] **Step 1: Write the failing tests.**
  1. **Fixed cases (§20).** Each uses `calendar_helpers` (`week`, `level`, `resolve`, `FakeHolidays`) and
     `working_time`:
     - the demo's 60 % plus 60 %: a 9–17 day, two shared loads of 60 → present 8, available 8, booked 9.6, ratio 1.2;
     - a week with two days away: Mon–Fri 9–17, away 100 Thu+Fri, booked 50 all week → working, present 24,
       available 24, booked 12, ratio 0.5;
     - a part-time week (Mon–Wed): a week bucket has present 24; Thursday's day bucket is `off`;
     - a holiday: that day is `off`; its week's present drops by 8;
     - a clock change: a resource without a calendar has present 23 on Berlin's 2027-03-28 and 25 on 2027-10-31;
     - mixed units: capacity 8 (h/day) booked 4.8 and capacity 100 (%) booked 60 both give ratio 0.6, with
       `available` in hours of time in both;
     - a resource without a calendar works around the clock: a day is 24 h present;
     - away at partial load: capacity 100, away 50 all day, booked 25 → present 8, available 4, booked 2, ratio 0.5;
     - wholly away on a working day → `away`, present 0, ratio None;
     - a load that spans the bucket's bounds counts only its part inside;
     - booked with no working time (a weekend allocation) counts nothing: `off`.
  2. **Buckets:**
     - days across a clock change;
     - weeks with `week_start` 1 and 7;
     - months;
     - a window that cuts the first and last bucket (clipped);
     - a window of exactly one day;
     - `end <= start` gives `[]`.
  3. **Hypothesis properties (§13.4)**, with `test_usage_properties.py`'s strategies (`calendar_or_none`, zones with
     `NEAR` clock-change dates), `max_examples=300`, `deadline=None`:
     - splitting a bucket at any instant gives two measures whose `present`, `available` and `booked` add up to the
       whole's;
     - `available <= present`;
     - with no away loads, `available == present`;
     - `present` of a day without a calendar equals the day's real length in the zone.
- [ ] **Step 2: Run** (`cd python && uv run pytest -q open-scheduler/tests/engine/test_utilization*.py`). Expected:
  FAIL (no module).
- [ ] **Step 3: Implement.** For each bucket, take the working pieces ∩ bucket, cut them at every load's start and end,
  and for each piece sum away and booked. Then `available = max(0, C − away)`. When available > 0, add the piece's
  length to present, length × available ÷ C to available, and length × booked ÷ C to booked. Lengths are
  `Fraction(seconds, 3600)`. State: off when the bucket has no working time, away when present is 0, else working.
- [ ] **Step 4: Run** them, then `just test`. Expected: PASS. Snapshot 2, ledger.

---

### Task 3: The service and the route

**Files:**
- Create:
  - `python/open-scheduler/src/open_scheduler/service/utilization.py`
    (`build_utilization(ctx, workspace_id, *, start, end, step, week_start) -> UtilizationOut`);
  - `service/tree.py` (`tree_order`, moved from `data_out/csv_exports.py`, which imports it from there)
- Modify:
  - `service/__init__.py` (`SchedulerSession.utilization(...)`, method style like `timeline`);
  - `schemas.py` (`UtilizationValueOut`, `UtilizationBucketOut`, `ResourceUtilizationOut`, `UtilizationOut`;
    numbers as `Number`, bounds as zone-aware datetimes);
  - `api/routes/workspace_parts.py` (`utilization = make_router("utilization")`,
    `GET /workspaces/{workspace_id}/utilization` with `TimeFrom`, `TimeTo`, `step: Step = Step.DAY`,
    `week_start: Annotated[int, Query(ge=1, le=7)] = 1`, `responses=problems()`);
  - `api/app.py` (register the router);
  - `openapi.json`, `js/core/src/api/schema.ts` (`just gen-client`)
- Test:
  - `python/open-scheduler/tests/api/test_utilization.py` (new);
  - `tests/api/test_tenant_isolation.py` (`@check` and `snapshot()`);
  - `tests/api/test_privacy_sweep.py` (`@probe`)

- [ ] **Step 1: Write the failing tests** (SQLite and PostgreSQL through the `db` fixture):
  1. A workspace with Alice and Bob (Person, `%`, capacity 100, a Mon–Fri 9–17 calendar), two shared allocations of
     60 on Alice in one week, a confirmed `everywhere` vacation for Bob on Thu+Fri, and a shared 50 for Bob.
     `step=day` gives:
     - Alice's ratio 1.2 on the overlapping days;
     - Bob's Thursday and Friday `away`;
     - weekend days `off`.

     `step=week` gives Bob's week: present 24, booked 12, ratio 0.5. `capacity` and `capacity_unit` come from the
     resource and its type.
  2. Loads from another workspace of the tenant count (a shared allocation there adds to booked). A `workspace`-type
     booking counts nothing. A cancelled and a declined booking count nothing. A requested `everywhere` booking
     counts as away (§23).
  3. Order: tree order, each resource once, even when the tree reaches it twice.
  4. Validation:
     - a window over 400 days is 422 `time.window_too_large`;
     - `step=year` is 422;
     - `week_start=0` and `8` are 422;
     - `to <= from` is 422.
  5. Permission: a user refused `workspace.view` gets 403; an unknown workspace 404.
  6. Isolation: another tenant gets 404 (`@check`), and `snapshot()` holds the read.
  7. Privacy sweep: the response contains no marker (no description, type name, reason or person id).
- [ ] **Step 2: Run** them (`cd python && uv run pytest -q open-scheduler/tests/api/test_utilization.py`). Expected:
  FAIL (404 route).
- [ ] **Step 3: Implement** as listed above:
  - one query for the allocations, joining `BookingResource`, `Booking` and `BookingType`, with
    `Booking.status IN active`, `BookingType.blocks IN (everywhere, shared)`, the window overlap and
    `BookingResource.resource_id IN (the workspace's resources)`;
  - calendars through `resolved_calendars` and `resource_calendar_id`, clamped like the timeline's shading.

  Then `just gen-client`.
- [ ] **Step 4: Run** them, then `just test-pg open-scheduler/tests/api/test_utilization.py
  open-scheduler/tests/api/test_tenant_isolation.py`, and `just test`. Expected: PASS; the drift test is green.
  Snapshot 3, ledger.

---

### Task 4: The core

**Files:**
- Create: `js/core/src/timeline/utilization.ts`
- Modify:
  - `js/core/src/timeline/index.ts` and `js/core/src/index.ts` (exports);
  - `js/core/src/i18n/en.json`, `de.json` (`ui.utilization.button`, `ui.utilization.cell`, `ui.utilization.away`,
    `ui.utilization.group`, `ui.utilization.week`);
  - `js/core/test/i18n.test.ts` (the codes; params `booked`, `available`, `unit`, `percent`, `period`)
- Test: `js/core/test/utilization.test.ts`, `js/core/test/utilization-zones.test.ts` (in `test:zones`)

**Interfaces:**
- Consumes: `components['schemas']['UtilizationOut']` from `api/schema.ts`.
- Produces:
  - `type Utilization = UtilizationOut`; `type UtilizationValue = UtilizationOut['resources'][number]['values'][number]`
  - `utilizationStep(view: View): 'day' | 'week'`
  - `readUtilization(controller: TimelineController, window: { start: Date; end: Date }, step: 'day' | 'week',
    weekStart: number): Promise<Utilization>` (instants; `ProblemError` on failure)
  - `groupUtilization(members: readonly (readonly UtilizationValue[])[]): UtilizationValue[]`
  - `utilizationLevel(value: UtilizationValue): 'off' | 'away' | 'calm' | 'full' | 'over'`
  - `utilizationText(t: Translate, locale: string, subject: { name: string; capacity?: number; unit?: string },
    period: string, value: UtilizationValue): string` ('' for off)
  - `utilizationCells(data: Utilization, resourceId: string, toDisplay: (utc: Date) => Date):
    { start: Date; end: Date; value: UtilizationValue }[]`
  - `class UtilizationFeed { constructor(read: (window) => Promise<Utilization>, paint: (data: Utilization | null)
    => void, options?: { delay?: number }); show(window): void; changed(): void; stop(): void }`

- [ ] **Step 1: Write the failing tests:**
  1. `groupUtilization` sums booked and available over working members. It is `working` if any member is, `away` if
     none is working and any is away, else `off`. Present adds up over working members.
  2. **The group property (§20):** with fast-check, any members' values give a group ratio between the smallest and
     largest ratio of its working members.
  3. `utilizationLevel` at 0.8 → calm, 0.8001 → full, 1.0 → full, 1.2 → over; away; off.
  4. `utilizationText`:
     - "Alice, Wed, Dec 9: 120 of 100 % booked (120%)";
     - "Bob, week 50: 50 of 100 % booked (50%)";
     - for 8 h/day: "4.8 of 8 h/day booked (60%)";
     - "…: Away";
     - a group's "…: 85% booked";
     - German.
  5. `utilizationCells` in another display zone (`utilization-zones.test.ts`, `TZ` runs): a Berlin day bucket shows
     from 18:00 New York time the evening before.
  6. `UtilizationFeed` with fake timers:
     - `show` reads at once;
     - three `changed()` within 500 ms give one read, 500 ms after the last;
     - an answer to an older request never paints;
     - `stop()` cancels the timer and drops a pending answer.
  7. `utilizationStep`: year → week; day, week and month → day.
- [ ] **Step 2: Run** (`pnpm -C js/core exec vitest run test/utilization.test.ts`). Expected: FAIL (no module).
- [ ] **Step 3: Implement**, the texts in both languages.
- [ ] **Step 4: Run** them, `pnpm -C js/core test`, `just test`. Expected: PASS. Snapshot 4, ledger.

---

### Task 5: The strip in `<os-timeline>`

**Files:**
- Create: `js/elements/src/utilization.ts` (`utilizationHtml(cells, axis, x, options: { group: boolean; minText:
  number; text: (value) => string })`: `<div class="os-utilization">` with one
  `<div class="os-u os-u-{level}" data-state data-ratio style="left;width">` per cell that isn't off, the text inside
  when wide enough)
- Modify:
  - `js/elements/src/options.ts` (`utilization: boolean`; `ATTRIBUTES` gains it);
  - `js/elements/src/controls.ts` (`ControlsParts.utilization?`, `ControlsState.utilization?`,
    `ControlsHandlers.toggleUtilization?`, a `button('utilization', …)` with `aria-pressed`);
  - `js/elements/src/os-timeline.ts`:
    - the property;
    - `#utilizationOn()`;
    - the feed's window from the time axis (Decision 6);
    - `#paintLayer` appends the strip;
    - group rows' members through the tree;
    - `resourceMargin` on toggle;
    - the tooltip's `#rangeText` gives the strip's text over its band or a group row;
    - `changed()` from the stores' `change` events and after loads;
    - `os-view-change`'s `utilization`;
    - `disconnectedCallback` stops the feed;
  - `js/elements/src/styles.css` (`.os-utilization`, `.os-u-*`, `--os-utilization-calm|full|over|away`, the away
    hatch, group rows' full height)
- Test:
  - `js/elements/test/utilization.test.ts` (happy-dom, like `ranges.test.ts`);
  - `js/elements/test/options.test.ts` (the new key);
  - `js/elements/test/controls.test.ts` (the toggle)

- [ ] **Step 1: Write the failing tests:**
  1. `utilizationHtml`:
     - cells at their axis positions, clipped;
     - classes per level, and nothing drawn for off;
     - the text only at ≥ 36 px;
     - the group class.
  2. Options: `utilization` absent → false, `""` → true, `off`/`false` → false.
  3. Controls: the button shows only with the part, `aria-pressed` follows the state, a click calls the handler,
     and the text is "Utilization" / "Auslastung".
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement** as listed above.
- [ ] **Step 4: Run** them, `just build`, `just test`, `just e2e --reporter=line` (nothing else changes: the strip
  is off by default). Snapshot 5, ledger.

---

### Task 6: The demo

**Files:**
- Modify:
  - `examples/fastapi/src/demo_host/seed.py` (Bob's confirmed vacation, Thu+Fri of week 2);
  - `examples/fastapi/static/index.html` (Projects turns `utilization` on; the toggle's choice follows
    `os-view-change` into the address);
  - `examples/fastapi/README.md` (part E's walk-through);
  - `examples/fastapi/tests/test_seed.py` (the warning cases and leave balances the vacation changes)
- Test: `examples/fastapi/tests/test_seed.py`
  (`test_bob_takes_two_days_off_inside_his_apollo_allocation`)

- [ ] **Step 1: The failing seed test.** Bob's vacation exists on Thu+Fri of week 2 and is confirmed. Through the
  API, `GET …/utilization?step=week` gives Bob's week 2 ratio 0.5 and Alice's Wed–Fri of week 1 ratio 1.2 at
  `step=day`. Run it: FAIL.
- [ ] **Step 2: Seed it, update the demo page and README, fix the expectations it moves** (each in the ledger), and
  run `just test`. Snapshot 6, ledger.

---

### Task 7: End to end

**Files:**
- Create: `js/e2e/tests/utilization.spec.ts`
- Modify: `js/e2e/tests/helpers.ts` (`stripCell(page, row, day)`)

- [ ] **Step 1: Write the tests (done-when 14 and Review Focus 2, 3 and 5):**
  1. Projects with `utilization` on, the sample's week 1:
     - Alice's cells on Wed–Fri are `os-u-over` with "120%";
     - her Mon–Tue cells read 60% and are calm;
     - the hover over Wednesday's cell reads "Alice, …: 120 of 100 % booked (120%)".
  2. Week 2:
     - Bob's Thursday and Friday cells are `os-u-away`, and the hover reads "Away";
     - in the year view, Bob's week holds `data-ratio="0.5"`, and its hover reads "… 50 of 100 % booked (50%)".
  3. The Engineering group row:
     - its strip covers the row;
     - on week 1's Wednesday it reads (9.6 + 4) ÷ 16 = 85%;
     - with the filter's text "Alice" it reads Alice's 120%.
  4. The strip and the bars (Review Focus 5): a bar's bottom ends 18 px above the row's bottom with the strip on,
     and 10 px with it off (the toggle).
  5. Freshness (Review Focus 2):
     - a booking made through the API in a second context changes Bob's cell within 2 s;
     - only one utilization request follows a burst of three changes.
  6. Timing (§22): the year view's utilization read answers within 2 s with the demo's data.
- [ ] **Step 2: Run them**, fix what fails in the code (each fix with its cause in the ledger), then the whole e2e
  suite. Snapshot 7, ledger.

---

### Task 8: Docs

**Files:**
- Modify:
  - `docs/getting-started.md`: §16 gains "Utilization":
    - the attribute, the toggle, the property and `os-view-change`'s field;
    - the colors and their custom properties;
    - the REST read and what it measures;
  - `docs/roadmap.md`: M5 part E done, with the plan link;
  - `examples/fastapi/README.md` (if Task 6 left anything)
- Test: `python/open-scheduler/tests/test_docs.py` (`test_the_guide_tells_hosts_about_utilization`)

- [ ] **Step 1: The docs test (RED), the docs (GREEN), the whole suite, snapshot 8, ledger.**
