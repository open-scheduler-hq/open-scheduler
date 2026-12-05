# M5 Part B: Repeating Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Execution method chosen by the owner:** native (implemented in one session). Then a sub-agent on the Fable model
> reviews and tests the whole batch thoroughly, **before anything is committed**. The findings are fixed, and only then
> is the batch committed to `main` and pushed.

**Goal:** Part B of M5: series in `<os-booking-form>`: a Repeat section for new bookings, editing a series, the
series buttons, occurrences that point to their series, and the server's dry runs and `series_allowed` that the form
needs (spec §1.4 done-when 6–7, §7).

**Architecture:**

- **Server (§7.1).** `SeriesService.create` and `update` take `dry_run` and pass it to `ctx.write(dry_run=…)`, which
  already rolls back everything (rows, events, jobs), as for bookings. The routes take `?dry_run=true` (200, no
  `ETag`). The timeline read gains `series_allowed: dict[UUID, list[SeriesAction]]`, asked on each series' template
  draft, the way `SeriesService._find` authorizes, for every series with an occurrence in `bookings`.
- **Headless logic (core).** `js/core/src/form/repeat.ts` turns the repeat choices into an RRULE and back, and anything
  the choices can't say into a `rule` choice that keeps the text. `js/core/src/form/series.ts` builds the series'
  input and the patch of what changed, and splits a patch into template and schedule. `TimelineController` gains the
  series calls (`createSeries`, `updateSeries`, `getSeries`, `removeSeries`, `approveSeries`, `declineSeries`,
  `cancelSeries`) and `seriesAllowed(id)`.
- **The form (elements).** `FormModel` gains a target: a booking (part A) or a series. A new booking that repeats
  checks and saves against `/v1/series`; a series loads from `GET /v1/series/{id}`, locks its type, and sends only
  what changed; an occurrence shows a note and "Edit the series", which reloads the same form with the series. The
  Repeat section, the series' check lines and the series buttons live in the element; their logic stays in the
  model and in `feedback.ts`, where Vitest reaches it.
- **The timeline.** The sheet passes `os-series-saved` and `os-series-deleted` through: the timeline reloads its window
  (a series write adds and removes occurrences the answer doesn't list) and dispatches its own.

**Tech Stack:** Python 3.11+, FastAPI, SQLAlchemy 2, Pydantic 2; TypeScript strict, Vitest (happy-dom), Playwright;
Bryntum Core and Scheduler Community 8.0.2. No new dependency.

**Spec:** `docs/specs/2026-12-05-m5-ui-depth.md`: §1.4 done-when 6–7, §7, §19 (B), §20 (B), §21. Earlier: M2 spec
§7 (series), M3 spec §4 (privacy).

## Global Constraints

- Bryntum Community only (`CLAUDE.md` §3): Core Community widgets (the `DateField` the times rows use); no
  `-core`/`-enterprise` package.
- The REST API is the only contract (`CLAUDE.md` §4.7): the form writes series through `/v1/series` alone.
- Hints never decide (spec §3.2): `series_allowed` only hides buttons; every write is still checked by the services.
- Privacy (M3 §4): the series form follows the booking form's rules for private fields (`view_private` from the
  template's type; never send a private value the user couldn't read).
- Tenancy: the dry runs and `series_allowed` get tenant-isolation entries, on SQLite and PostgreSQL.
- English and German for every new message, in `js/core/src/i18n/{en,de}.json` and in core's i18n test's code list.
- Python: ruff, pyright strict. TypeScript: Biome, strict. `just lint` clean; `just gen-client` regenerated with the
  server change.
- Run the whole suite (`just test`) at each task's end, not only the named files.
- Commits as tony158 (signed off), built after the review from per-task snapshots, as in part A.

## Decisions made while planning (ledgered as rulings in Task 1)

1. `series_allowed` lists the series of the occurrences in `bookings` only: the user can't open the others' or the
   private ones in the form.
2. `SeriesAction = Literal["update", "delete", "cancel", "approve"]`, asked as `booking.<action>` on the template's
   draft, as the series routes authorize.
3. "Monthly on day D" has no interval (spec §7.2's table): a monthly rule with `INTERVAL` is a rule the choices can't
   show. A weekly or monthly rule without `BYDAY`/`BYMONTHDAY` reads as the start's weekday or day, as the server
   expands it.
4. Weekday boxes run Monday to Sunday until part F brings the locale's first day.
5. A new repeat starts with every 1, the start's weekday (weekly) or day of the month (monthly), and ends after 10
   times.
6. After a series write the timeline reloads its window, because a schedule change, a cancel or a delete removes
   occurrences that the answer doesn't list.
7. A series made or rescheduled since the last load gets its maker's rights (`update`, `delete`, `cancel`) until the
   next load, as bookings do in part A.
8. "Confirm now" is offered for a new series (`status: confirmed` for every occurrence) and not when editing one:
   `SeriesPatch` has no status; Approve does that.
9. The check lists at most 12 dates, then "and N more"; skipped and rejected dates likewise, each with its reason.
10. The form dispatches `os-series-deleted` (`{ id }`) as well as `os-series-saved`; spec §7.3 names only the second,
    and a page needs to hear a delete.

## Review Focus

1. **Zones:** a weekly series in a Berlin workspace with `time-zone="America/New_York"`, across a clock change, and a
   `day` type. Expected: `BYDAY` from the start's weekday in the series' zone; `UNTIL` the last local day; the listed
   dates in the display zone.
2. **Rules the form can't show:** `FREQ=YEARLY`, `BYSETPOS`, `BYDAY=1MO`, a monthly `INTERVAL=2`, lower case, parts out
   of order. Expected: a text box with the rule; saving without editing it sends no `rule`; a canonical rule in another
   order still reads as its choice.
3. **One edit that changes both template and schedule** (description and rule). Expected: the note before saving;
   the answer is the new series, which the form then holds, with the description changed; the old occurrences that
   haven't started are gone from the timeline after the reload.
4. **Stale and racing:** a 412 on a series save, approve, cancel or delete; a series dry run answering after the user
   chose "Doesn't repeat". Expected: the input survives a 412 and the next try sends the new version; only the newest
   check shows, and none after "Doesn't repeat".
5. **Rights:** a series without `update` in `series_allowed` (Dana); an occurrence whose series the user may approve
   (Alice) but whose occurrence is already confirmed. Expected: the series form read-only with only the buttons
   allowed; "Edit the series" is offered on any occurrence and opens what the user may see.

Each line gets its test in the task that owns the code (Tasks 2, 4, 5 and 7).

---

### Task 1: Dry runs on series and `series_allowed`

**Files:**
- Modify: `python/open-scheduler/src/open_scheduler/service/series.py` (`create(data, *, dry_run=False)`,
  `update(…, dry_run=False)`)
- Modify: `python/open-scheduler/src/open_scheduler/api/routes/series.py` (`dry_run: DryRun = False` on POST and PATCH,
  200 and no `ETag` on a dry run, the `_DRY_RUN` response note as on bookings)
- Modify: `python/open-scheduler/src/open_scheduler/schemas.py` (`SeriesAction`, `TimelineOut.series_allowed`)
- Modify: `python/open-scheduler/src/open_scheduler/service/timeline.py` (`series_actions`, the read's map)
- Regenerate: `js/core/src/api/schema.ts` (`just gen-client`); `js/core/src/api/types.ts` exports `Series`,
  `SeriesWrite`, `SeriesInput`, `SeriesPatch`, `SeriesAction`, `RejectedOccurrence`
- Test: `tests/api/test_series_dry_run.py` (new), `tests/api/test_timeline.py`,
  `tests/service/test_timeline_permissions.py`, `tests/api/test_tenant_isolation.py`

**Interfaces:**
- Produces (Python): `SeriesAction = Literal["update", "delete", "cancel", "approve"]`;
  `TimelineOut.series_allowed: dict[uuid.UUID, list[SeriesAction]]`;
  `series_actions(ctx, draft: BookingOut) -> list[SeriesAction]`.
- Produces (TS, generated): `Timeline['series_allowed']`, the series types above.

- [ ] **Step 1: Write the failing tests**

`tests/api/test_series_dry_run.py` (both databases, with the suite's `client` fixture and the M2 series helpers):
- `POST /v1/series?dry_run=true` answers 200 with the series and its `bookings`, no `ETag`; afterwards
  `GET /v1/series?workspace_id=` and `GET /v1/bookings?workspace_id=` list nothing new, the event log's `last_seq` is
  unchanged, and no webhook delivery or job was queued.
- A dry run with one colliding occurrence: `fail` → 409 `series.rejected` with that one in `occurrences`; `skip` → 200
  with it in `skipped`; nothing kept either way.
- `PATCH /v1/series/{id}?dry_run=true` with a new description answers the changed template and keeps the stored
  one (`GET` shows the old description and version); with a new rule it answers the new series (another id) and
  leaves the old series' rule, occurrences and version as they were.
- `If-Match` still counts on a dry run: a stale version is 412 `series.stale`.
- A dry run checks permissions like the write: Dana (viewer) gets 403.

`tests/api/test_timeline.py`: `series_allowed` has one entry per series with an occurrence in `bookings`, none for a
plain booking, none for a series whose occurrences are all outside the window; Alice gets all four actions.

`tests/service/test_timeline_permissions.py`: a recording hook that refuses `booking.update` on the template of
Bob's series: `series_allowed[series]` lacks `update` and keeps the others; Dana's lists nothing she may not do.

`tests/api/test_tenant_isolation.py`: the two dry-run routes join the isolation table (another tenant's series id on
PATCH is 404, a dry run in tenant B leaves tenant A's counts alone).

- [ ] **Step 2: Run them to see them fail**

Run: `cd python/open-scheduler && uv run pytest -q tests/api/test_series_dry_run.py tests/api/test_timeline.py
tests/service/test_timeline_permissions.py -k "series"`
Expected: FAIL (`dry_run` is ignored: the dry run saves; no `series_allowed` key).

- [ ] **Step 3: Implement**

- `SeriesService.create(self, data, *, dry_run=False)`: `with self._ctx.write(dry_run=dry_run) as s:`; same for
  `update`. Docstrings: "`dry_run`: every check runs and nothing is kept (M5 spec §7.1)".
- Routes: as `create_booking`/`update_booking`: `response.status_code = 200` and no `set_etag` on a dry run.
- `series_actions(ctx, draft)`: `[name for name in ("update", "delete", "cancel", "approve") if
  ctx.allowed(f"booking.{name}", draft)]`.
- The timeline read: the distinct `series_id`s of `listed`, their `BookingSeries` rows in one query, and
  `series_allowed={s.id: series_actions(ctx, _template(s, ctx.plugins.field_types).draft()) for s in rows}` (move
  `_template` where both modules can import it, or import it from `service.series`).
- `just gen-client`; export the new types from `js/core/src/api/types.ts` and `js/core/src/index.ts`.

- [ ] **Step 4: Run the tests, then the whole suite and PostgreSQL 15**

Run: the Step 2 command, then `just test`, then `OS_TEST_POSTGRES_VERSION=15 just test-pg`.
Expected: PASS.

- [ ] **Step 5: Snapshot 1, ledger** (`private/scripts/snapshot-m5b.sh 1`)

---

### Task 2: The repeat choices and the series input (core)

**Files:**
- Create: `js/core/src/form/repeat.ts`, `js/core/src/form/series.ts`
- Modify: `js/core/src/form/index.ts`, `js/core/src/index.ts`
- Test: `js/core/test/repeat.test.ts`, `js/core/test/series-draft.test.ts` (new)

**Interfaces:**
- Produces:

```ts
export type Weekday = 'MO' | 'TU' | 'WE' | 'TH' | 'FR' | 'SA' | 'SU';
/** `until`: the last local day, `YYYY-MM-DD`, in the series' zone. */
export type RepeatEnd = { readonly count: number } | { readonly until: string };
export type Repeat =
  | { readonly kind: 'none' }
  | { readonly kind: 'daily'; readonly interval: number; readonly end: RepeatEnd }
  | { readonly kind: 'weekly'; readonly interval: number; readonly days: readonly Weekday[]; readonly end: RepeatEnd }
  | { readonly kind: 'monthly'; readonly day: number; readonly end: RepeatEnd }
  | { readonly kind: 'rule'; readonly text: string };
export const WEEKDAYS: readonly Weekday[]; // MO … SU
/** The RRULE in the server's canonical form (FREQ, COUNT|UNTIL, INTERVAL≠1, BYDAY in week order, BYMONTHDAY); null for none. */
export function ruleText(repeat: Repeat): string | null;
/** The choice a rule is, with the start's weekday or day (in `zone`) where it leaves them out; `rule` otherwise. */
export function repeatOf(rule: string, start: Date, zone: string): Repeat;
/** A new choice of `kind`, with Decision 5's defaults. */
export function startRepeat(kind: 'daily' | 'weekly' | 'monthly' | 'rule', start: Date, zone: string): Repeat;
/** Whether two choices give the same rule (a `rule` text compared case-insensitively, parts in any order). */
export function sameRepeat(a: Repeat, b: Repeat): boolean;
/** What's wrong with a choice before asking the server: interval or count < 1, no weekday, a day outside 1–31, an `until` before the start's day. */
export function repeatProblem(repeat: Repeat, start: Date, zone: string): string | undefined; // a message code

// series.ts
export function seriesInput(draft: Draft, repeat: Repeat, onConflict: 'fail' | 'skip', hidden?: ReadonlySet<string>): SeriesInput;
export function storedSeriesDraft(series: Series): Draft;
export function seriesPatch(draft: Draft, repeat: Repeat, stored: Series, storedRepeat: Repeat, onConflict: 'fail' | 'skip', hidden?: ReadonlySet<string>): SeriesPatch;
/** Whether a patch changes the schedule: `rule`, `start`, `end` or `time_zone`. */
export function changesSchedule(patch: SeriesPatch): boolean;
```

- [ ] **Step 1: Write the failing tests**

`repeat.test.ts`:
- Each choice to its rule: daily every 2, 5 times → `FREQ=DAILY;COUNT=5;INTERVAL=2`; weekly on TU,TH every week until
  2027-06-30 → `FREQ=WEEKLY;UNTIL=20270630;BYDAY=TU,TH`; monthly on the 31st, 12 times →
  `FREQ=MONTHLY;COUNT=12;BYMONTHDAY=31`; days given as TH,TU come out TU,TH.
- And back: each of those reads as its choice; `freq=weekly;byday=tu;count=6` and `COUNT=6;FREQ=WEEKLY;BYDAY=TU`
  read as weekly on TU; `FREQ=WEEKLY;COUNT=6` reads as the start's weekday in its zone (a start of Monday
  23:30 UTC is a Tuesday in Berlin); `WKST=MO` is accepted, any other `WKST` is a `rule`.
- Rules the choices can't say stay text, unchanged: `FREQ=YEARLY;COUNT=3`, `FREQ=MONTHLY;COUNT=3;INTERVAL=2;BYMONTHDAY=1`,
  `FREQ=WEEKLY;COUNT=3;BYDAY=1MO`, `FREQ=MONTHLY;COUNT=3;BYDAY=MO;BYSETPOS=1`, `FREQ=DAILY;COUNT=3;BYDAY=MO`,
  `FREQ=DAILY;COUNT=3;BYMONTH=1`, and text that isn't a rule at all.
- Property (fast-check is not a dependency: a loop over every combination of kind × interval 1–3 × each subset of
  three weekdays × both ends): `repeatOf(ruleText(c)) ` is `c`.
- `sameRepeat`: a `rule` choice equals the parsed choice of the same rule; case and order don't matter.
- `startRepeat` defaults (Decision 5), in Berlin and New York for a start near midnight.
- `repeatProblem`: interval 0, count 0, no weekday, day 32, an `until` before the start's local day → a code each;
  a valid choice → undefined.

`series-draft.test.ts`:
- `seriesInput`: the booking input (`createInput`) plus `rule`, `on_conflict`; `status: 'confirmed'` only with
  `confirm`; no `time_zone` (the server takes the workspace's).
- `storedSeriesDraft`: the template's type, resources, first occurrence's times, fields, description, `booked_for`.
- `seriesPatch` sends only what changed: the description alone; the resources alone; `rule` only when
  `!sameRepeat(repeat, storedRepeat)`; `start`/`end` only when the first occurrence's times changed; a hidden private
  field is never sent; `on_conflict` always; nothing else when nothing changed.
- `changesSchedule`: true for each of the four keys, false for a template-only patch.

- [ ] **Step 2: Run them to see them fail**

Run: `pnpm -C js/core exec vitest run test/repeat.test.ts test/series-draft.test.ts`
Expected: FAIL (the modules don't exist).

- [ ] **Step 3: Implement** the two modules. Local weekdays and days come from `Intl.DateTimeFormat` with the zone
  (the module `time/zone.ts` has the helpers part A's times use). Message codes for `repeatProblem`:
  `ui.form.repeat_interval`, `ui.form.repeat_count`, `ui.form.repeat_days`, `ui.form.repeat_day`,
  `ui.form.repeat_until` (texts in Task 6).

- [ ] **Step 4: Run them, then the whole suite**

Run: the Step 2 command, then `just test`. Expected: PASS.

- [ ] **Step 5: Snapshot 2, ledger**

---

### Task 3: The controller's series calls

**Files:**
- Modify: `js/core/src/timeline/controller.ts`, `js/core/src/index.ts`
- Test: `js/core/test/controller-series.test.ts` (new)

**Interfaces:**
- Produces:

```ts
export type SeriesResult = { ok: true; series: SeriesWrite } | Failure;
export type SeriesReadResult = { ok: true; series: Series } | Failure;
createSeries(input: SeriesInput, options?: WriteOptions): Promise<SeriesResult>;
updateSeries(id: string, patch: SeriesPatch, options?: WriteOptions): Promise<SeriesResult>; // If-Match: options.version
getSeries(id: string): Promise<SeriesReadResult>;
removeSeries(id: string, options?: VersionOption): Promise<RemoveResult>;
approveSeries(id: string, comment?: string, options?: VersionOption): Promise<SeriesResult>; // and decline, cancel
seriesAllowed(id: string): readonly SeriesAction[]; // the read's, else what a write since recorded, else []
export function seriesMakerAllowed(): SeriesAction[]; // ['update', 'delete', 'cancel']
```

- [ ] **Step 1: Write the failing tests** (with the test file's `fakeFetch`):
- `createSeries` posts to `/v1/series`, with `?dry_run=true` on a dry run, and passes `signal`; a 409
  `series.rejected` comes back as a failure whose `problem.occurrences` lists the dates.
- `updateSeries` sends `If-Match` from `options.version`, `PATCH /v1/series/{id}`; `dry_run` as above.
- `removeSeries`, `approveSeries`, `declineSeries`, `cancelSeries`: the right route and `If-Match`; a comment trimmed
  as for bookings; 204 → `{ ok: true }`.
- `getSeries` answers the series, or a failure for 404.
- `seriesAllowed`: the read's `series_allowed`; after `createSeries` (not a dry run) the new id has
  `seriesMakerAllowed()`; after an `updateSeries` whose answer is another id (a schedule change), the new id has the
  old one's rights; an unknown id has `[]`.
- A network error is a failure with the network problem, for each call.

- [ ] **Step 2: Run to see them fail.** `pnpm -C js/core exec vitest run test/controller-series.test.ts` → FAIL.
- [ ] **Step 3: Implement.** The calls use `this.client` like `create`/`remove`; a private `#seriesWrite(dryRun,
  send)` mirrors `#write`, without touching `#bookings` (Decision 6: the view reloads). `#seriesAllowed: Map`
  filled from each load's `series_allowed` and by the writes above.
- [ ] **Step 4: Run, then the whole suite.** Expected: PASS.
- [ ] **Step 5: Snapshot 3, ledger.**

---

### Task 4: A new booking that repeats (form model)

**Files:**
- Modify: `js/elements/src/form/model.ts`, `js/elements/src/form/dryrun.ts` (if the scheduler needs a second result
  type), `js/elements/src/form/feedback.ts` (`seriesLines`)
- Test: `js/elements/test/form-model-series.test.ts` (new), `js/elements/test/feedback.test.ts`

**Interfaces:**
- Produces on `FormModel`: `repeat: Repeat` (`{ kind: 'none' }` at first), `onConflict: 'fail' | 'skip'`,
  `setRepeat(repeat)`, `setOnConflict(mode)`, `get showRepeat(): boolean` (a new booking or a series),
  `seriesCheck: SeriesResult | undefined`, `savedSeries: SeriesWrite | undefined`;
  `save()` answers `{ ok: true; series: SeriesWrite; created: boolean }` for a series.
- Produces in `feedback.ts`: `seriesLines(result: SeriesResult, options: FeedbackOptions & { zone: string }):
  FeedbackLine[]` (Decision 9).

- [ ] **Step 1: Write the failing tests** (`serving(formRead(), handler)` as in `form-model.test.ts`):
- With `repeat` weekly, a change runs the dry run on `POST /v1/series?dry_run=true` (not `/v1/bookings`), with the
  rule and `on_conflict`; `seriesCheck` holds the answer; `check` stays undefined.
- Back to `{ kind: 'none' }`: the next dry run goes to `/v1/bookings`; a series dry run still on its way is dropped
  (Review Focus 4).
- `repeatProblem` blocks the check and Save (no request), and `complete` is false.
- Save posts `/v1/series` once, with `on_conflict: 'skip'` when chosen; on success the form holds the series
  (`savedSeries`), and the model reports `created: true`.
- A 409 `series.rejected` on Save keeps the input and sets `saveProblem`.
- `seriesLines`: 6 dates listed in the display zone; 14 dates → 12 and "and 2 more"; a skipped date with its
  reason (the problem's message); a `series.rejected` problem → one error line per rejected date with its message;
  an occurrence's warnings once each.

- [ ] **Step 2: Run to see them fail.** `pnpm -C js/elements exec vitest run test/form-model-series.test.ts
  test/feedback.test.ts` → FAIL.
- [ ] **Step 3: Implement.** In `#send(options)`: when `repeat.kind !== 'none'` and the target isn't a single
  stored booking, `controller.createSeries(seriesInput(...), options)`; the scheduler keeps one newest request as now.
- [ ] **Step 4: Run, then the whole suite** (`pnpm -C js/core build` first). Expected: PASS.
- [ ] **Step 5: Snapshot 4, ledger.**

---

### Task 5: Editing a series, its buttons, and occurrences (form model)

**Files:**
- Modify: `js/elements/src/form/model.ts`
- Test: `js/elements/test/form-model-series.test.ts`

**Interfaces:**
- Produces: `FormInit.seriesId?: string`; on `FormModel`: `storedSeries: Series | undefined`,
  `get isSeries(): boolean`, `get occurrenceOf(): string | undefined` (the stored booking's `series_id`),
  `get scheduleNote(): boolean` (the patch changes the schedule), `seriesActions: readonly FormSeriesAction[]`
  (`approve`, `decline`, `cancel`, `delete`, from `controller.seriesAllowed`), `actSeries(action, comment?)`,
  `removeSeries()`, `async editSeries(): Promise<void>` (reloads the model with the occurrence's series).

- [ ] **Step 1: Write the failing tests:**
- `{ seriesId }` loads `GET /v1/series/{id}` and the timeline read; the draft is `storedSeriesDraft`, `repeat` is
  `repeatOf(series.rule, …)`, the type is locked (`setType` does nothing), "Confirm now" isn't shown (Decision 8).
- A description change sends `PATCH /v1/series/{id}` with `{ description, on_conflict }` and `If-Match` of the
  shown version; `scheduleNote` is false.
- A rule change: `scheduleNote` is true; Save's answer has another id; the form now holds it (`storedSeries.id` is
  the new one) and a second Save patches the new id.
- Review Focus 2: a series with `FREQ=YEARLY;COUNT=3` shows `{ kind: 'rule' }`; a description change sends no `rule`.
- 412 on Save, approve, cancel and delete: the form loads the other version (`GET /v1/series/{id}`), keeps the
  input on top, `saveProblem` is `ui.form.changed_elsewhere`, the next try sends the new version.
- `seriesActions` follow `series_allowed`, one button per allowed action (Dana: none, and the form is read-only;
  Alice: all four). A series has no status of its own, so Approve and Decline show whenever they're allowed; the
  server changes only the requested occurrences.
- An occurrence (`bookingId` of a booking with `series_id`): `occurrenceOf` is the series id; `showRepeat` is
  false; `editSeries()` reloads the model as a series; the occurrence's own Save still patches the booking.

- [ ] **Step 2–4:** fail, implement, pass; the whole suite.
- [ ] **Step 5: Snapshot 5, ledger.**

---

### Task 6: The Repeat section and the series in the element and the timeline

**Files:**
- Modify: `js/elements/src/form/os-booking-form.ts` (the Repeat section after the description; the "If some dates
  collide" select; the series lines; the schedule note; the occurrence note and "Edit the series"; the series
  buttons; the `series` attribute; `os-series-saved`, `os-series-deleted`), `js/elements/src/form/styles.css`
- Modify: `js/elements/src/events.ts` (`'os-series-saved': { series: SeriesWrite; created: boolean }`,
  `'os-series-deleted': { id: string }` on the form's and the timeline's maps)
- Modify: `js/elements/src/form/open.ts` (`seriesSaved`, `seriesDeleted` callbacks), `js/elements/src/os-timeline.ts`
  (reload, then dispatch), `examples/fastapi` demo form page (`?series=`)
- Modify: `js/core/src/i18n/{en,de}.json`, `js/core/test/i18n.test.ts`
- Test: `js/elements/test/form-element.test.ts` if happy-dom can build the section's plain parts, else Task 7's
  end-to-end tests cover the element

**Texts** (English; German alongside): `ui.form.repeat` "Repeat", `ui.form.repeat_none` "Doesn't repeat",
`ui.form.repeat_daily` "Daily", `ui.form.repeat_weekly` "Weekly", `ui.form.repeat_monthly` "Monthly",
`ui.form.repeat_rule` "Custom rule", `ui.form.repeat_every` "Every", `ui.form.repeat_days_unit`
"{count, plural, one {day} other {days}}", `ui.form.repeat_weeks_unit` "{count, plural, one {week} other {weeks}}",
`ui.form.repeat_on` "On", `ui.form.repeat_month_day` "On day", `ui.form.repeat_ends` "Ends",
`ui.form.repeat_after` "After", `ui.form.repeat_times` "times", `ui.form.repeat_on_date` "On",
`ui.form.repeat_collide` "If some dates collide", `ui.form.repeat_fail` "Don't save", `ui.form.repeat_skip` "Skip those
dates", `ui.form.series_dates` "{count, plural, one {Makes one booking} other {Makes # bookings}}: {dates}",
`ui.form.series_more` "and {count, number} more", `ui.form.series_skipped` "{date} is skipped: {reason}",
`ui.form.series_rejected` "{date}: {reason}", `ui.form.schedule_note` "Saving ends this series before its next date
and starts a new series there with the new schedule.", `ui.form.series_title` "Edit the series",
`ui.form.edit_series` "Edit the series", `ui.form.cancel_series` "Cancel the series", `ui.form.delete_series` "Delete
the series", `ui.form.delete_series_title` "Delete the series and its dates that haven't started?", and Task 2's five
`repeat_*` problem codes. Weekday names come from `Intl.DateTimeFormat(locale, { weekday: 'short' })`.

- [ ] **Step 1: Write the failing tests** that happy-dom allows (the i18n test's code list; the feedback lines are
  Task 4's); the rest are Task 7's.
- [ ] **Step 2–4:** fail, implement, pass. The section's controls are plain HTML (`select`, number `input`,
  checkboxes, radios, a `textarea` for the rule), each with a `name` and a label; the `until` date is a Core
  `DateField` with `ariaLabel`, as the times rows build theirs. Build the standalone bundle
  (`pnpm -C js/elements exec vite build --mode standalone`) and look at the demo page.
- [ ] **Step 5: Whole suite, snapshot 6, ledger.**

---

### Task 7: End-to-end tests

**Files:**
- Create: `js/e2e/tests/series.spec.ts`
- Modify: `js/e2e/tests/helpers.ts` (a `repeatSection(form)` locator helper if it saves repetition)

- [ ] **Step 1: Write the tests** (each cleans up what it made, through the API as Alice):
1. **Done-when 6:** Alice books Microscope 1 on the third Tuesday (API). Bob draws on Microscope 1 on a Tuesday six
   weeks out, picks Weekly (Tuesday ticked), after 6 times: the check lists six dates and names the colliding one
   with its reason; with "Don't save" Save is refused and nothing is kept; with "Skip those dates" Save keeps five,
   the answer names the skipped date, the sheet closes, `os-series-saved` reaches the page, and five bars show
   after the reload.
2. **Done-when 7:** a series made through the API (Bob, weekly, 4 times, from a week out); double-click its second
   bar: the note "Part of a repeating series" and "Edit the series"; the form switches to the series (type locked);
   change the description, Save: every occurrence that hasn't started shows the new description (API check and the
   bar's tooltip), and the series keeps its id.
3. **A schedule change:** in the series form change Weekly to two days; the note shows before saving; after Save
   the series id differs, the old future bars are gone and the new dates show.
4. **A rule the form can't show** (`FREQ=MONTHLY;COUNT=3;BYDAY=MO;BYSETPOS=1`, API): the series form shows the text;
   a description change keeps the rule (PATCH without `rule`).
5. **Delete the series** asks first; Cancel leaves it; Delete removes the future bars and dispatches
   `os-series-deleted`.
6. **Dana** opens an occurrence and its series read-only, without series buttons.

- [ ] **Step 2: Run them** (`just e2e --reporter=line tests/series.spec.ts`), fix what fails in the code (not the
  tests) until they pass; then the whole e2e suite.
- [ ] **Step 3: Snapshot 7, ledger.**

---

### Task 8: Docs

**Files:**
- Modify: `docs/getting-started.md` (§16: "Repeating": the `series` attribute, `os-series-saved` and
  `os-series-deleted`, the Repeat choices and the custom rule, "If some dates collide", editing a series and the
  schedule note, occurrences and "Edit the series"; the REST section: `dry_run` on the series routes and
  `series_allowed`)
- Modify: `docs/bryntum.md` (only if the section's `DateField` taught something new), `docs/roadmap.md` (M5: Part B
  done, with the plan link), `examples/fastapi/README.md` (the walk-through for part B)
- Test: `python/open-scheduler/tests/test_docs.py` (`test_the_guide_tells_hosts_about_series_in_the_form`: the
  attribute, both events, `dry_run` on `/v1/series`, `series_allowed`)

- [ ] **Step 1: The docs test (RED), the docs (GREEN), the whole suite, snapshot 8, ledger.**
