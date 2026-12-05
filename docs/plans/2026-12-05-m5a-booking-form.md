# M5 Part A: The Booking Form Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Execution method chosen by the owner:** native (implemented in one session). Then a sub-agent on the Fable model
> reviews and tests the whole batch thoroughly, **before anything is committed**. The findings are fixed, and only then
> is the batch committed to `main` and pushed.

**Goal:** Part A of M5: `<os-booking-form>`, one form for single bookings that every view opens, with the server reads
it needs and field editors from plugins; `<os-timeline>` uses it instead of Bryntum's editor (spec §1.4 done-when
1–5, §3–§6).

**Architecture:**

- **Server reads (§3).** Three new hook actions (`workspace.book_others`, `workspace.approve`, `workspace.override`)
  join `hooks.ACTIONS` and `decide()`. The timeline read gains `user`, the new actions, and `view_private` in
  `allowed` for bookings of types with private fields (also in live `booking` ops, which share `booking_actions`).
  `GET /v1/me` is a new route on the session. `GET /v1/workspaces?include=actions` adds a page-level `actions` map
  (`WorkspacePage`, a `Page[WorkspaceOut]` with an optional map). `Issue` and `ProblemItem` gain `overridable`, set
  for rule findings. `UsageOut` gains `remaining`, computed inside the write from the quota's balance after it.
- **The form's logic is headless (core).** `js/core/src/form/` holds pure functions with Vitest tests: the draft, the
  times per granularity and zone, untouched endpoints, `booked_for`'s default, the patch of what changed, whether the
  draft is complete, the save label, and the fallback editor's value. The registry gains the point `fieldEditors`.
- **The element (elements).** `js/elements/src/form/` holds `<os-booking-form>`: Bryntum Core Community widgets in
  its shadow root, loading through `TimelineController` (a one-day read) or a view's `context`, a dry run 400 ms after
  each change with an `AbortController`, and the buttons. It reuses the timeline's status, comment and dialog code.
- **The timeline uses it (§6).** `eventEdit` is off. `openSheet(host, element)` (in `dialog.ts`) shows the form in a
  modal `<dialog>` without buttons of its own. Double-click, "Edit", drawing and a double-click on an empty spot open
  it. The timeline stops the form's events and dispatches its own, and holds the booking while the form is open.

**Tech Stack:** Python 3.11+, FastAPI, SQLAlchemy 2, Pydantic 2; TypeScript strict, Vitest (happy-dom), Playwright;
Bryntum Core and Scheduler Community 8.0.2. No new dependency.

**Spec:** `docs/specs/2026-12-05-m5-ui-depth.md`: §1.4 done-when 1–5, §2.1, §3, §4, §5, §6, §18 (part A), §19 (A),
§20 (A), §21, §23.

## Global Constraints

- Bryntum Community only (`CLAUDE.md` §3): Core and Scheduler Community widgets; no `-core`/`-enterprise` package.
- The REST API is the only contract (`CLAUDE.md` §4.7): the form writes through `/v1/bookings` alone.
- Hints never decide (spec §3.2): every write is still checked by the services; the UI only hides what it can't do.
- Privacy (M3 §4): `view_private` is asked only for bookings of types with private fields; the form never sends a
  private field it couldn't read; `remaining` only where the usage entry is shown at all.
- Tenancy: `GET /v1/me` and `include=actions` get tenant-isolation and privacy-sweep entries, on SQLite and PostgreSQL.
- English and German for every new message, in `js/core/src/i18n/{en,de}.json` and in core's i18n test's code list;
  new server message codes, if any, in the library's message files (`test_message_codes.py`).
- Python: ruff, pyright strict. TypeScript: Biome, strict. `just lint` clean; `just gen-client` regenerated and
  committed with the server change.
- Run the whole suite (`just test`) at each task's end, not only the named files (lesson from M4 part E).
- Commits as tony158 (signed off), built after the review from per-task snapshots, as in M4 part E.

## Review Focus

1. **Two zones:** a display zone other than the workspace's (`time-zone="America/Los_Angeles"` on a Berlin
   workspace), for `day` and `half_day` types and across a clock change. Expected: the pickers show the workspace's
   days with a note; saving sends the workspace's midnights and noons; an untouched off-grid end is neither re-snapped
   nor sent.
2. **Private fields and permissions:** a planner without `view_private` editing a booking with a required private
   field; Bob ticking "Confirm now" on his own request; an approver who may not update. Expected: private fields
   neither shown nor sent and not required; the 403's message under the checkbox; a read-only form with Approve and
   Decline.
3. **Racing requests:** a slow dry run answering after a newer one; Save pressed while a dry run runs; a 412 on save;
   a live change to the booking while the form is open. Expected: only the newest dry run shows; the save waits for
   nothing and wins; the input survives a 412; the open form's booking is held.
4. **Plugin field editors that fail:** one that throws while built, one whose `value` throws, a type whose server
   plugin is off, a fallback holding text that isn't JSON. Expected: the fallback, one console error, a read-only
   field with a note, the text sent as a string.
5. **The timeline after the switch:** drawing then closing, Escape, saving, a refused save; a form open while a live
   change removes the booking. Expected: the provisional bar goes on close; one `os-booking-saved` per save reaches
   the page; every close path releases the hold.

Each line gets its test in the task that owns the code (Tasks 3, 5, 6, 7 and 9).

---

### Task 1: The new actions, `GET /v1/me`, and the timeline read's additions

**Files:**
- Modify: `python/open-scheduler/src/open_scheduler/hooks.py` (`ACTIONS`)
- Modify: `python/open-scheduler/src/open_scheduler/permissions.py` (`decide()` and its docstring)
- Modify: `python/open-scheduler/src/open_scheduler/schemas.py` (`WorkspaceAction`, `BookingAction`, `MeOut`,
  `WorkspacePage`, `TimelineOut.user`, `TimelineUserOut`)
- Modify: `python/open-scheduler/src/open_scheduler/service/timeline.py` (`_WORKSPACE_ACTIONS`, `booking_actions`,
  `user`)
- Modify: `python/open-scheduler/src/open_scheduler/service/workspaces.py` (`list(..., include_actions)`),
  `service/__init__.py` (`me()`)
- Modify: `python/open-scheduler/src/open_scheduler/api/routes/catalogue.py` (`include` on the list),
  a new `api/routes/me.py` registered with the others
- Test: `tests/test_permissions.py`, `tests/api/test_me.py` (new), `tests/api/test_catalogue.py`,
  `tests/api/test_timeline.py`, `tests/service/test_timeline_permissions.py`, `tests/service/test_live_ops.py`,
  `tests/api/test_tenant_isolation.py`, `tests/api/test_privacy_sweep.py`

**Interfaces:**
- Produces (Python): `WorkspaceAction = Literal["book", "book_others", "approve", "override", "admin"]`;
  `BookingAction = Literal["update", "delete", "cancel", "approve", "view_private"]`;
  `MeOut(user: UserOut, tenant_admin: bool)`, `UserOut(id: str, display_name: str, groups: list[str])`;
  `WorkspacePage(items: list[WorkspaceOut], next_cursor: str | None, actions: dict[UUID, list[WorkspaceAction]] |
  None)`; `TimelineOut.user: TimelineUserOut(id, display_name)`.
- Produces (TS, generated): the same types in `js/core/src/api/schema.ts`; `WorkspaceAction` and `BookingAction` in
  `js/core/src/api/types.ts` widen accordingly.

- [ ] **Step 1: Write the failing tests**

`tests/test_permissions.py`, one table-driven test over the presets:

```python
@pytest.mark.parametrize(
    ("preset", "book_others", "approve", "override"),
    [
        ("viewer", False, False, False),
        ("member", False, False, False),
        ("planner", True, False, False),
        ("approver", False, True, False),
        ("admin", True, True, True),
        ("owner", True, True, True),
    ],
)
def test_the_workspace_hints_follow_the_presets(preset: str, book_others: bool, approve: bool, override: bool) -> None:
    held = frozenset(PRESETS[preset])
    ask = lambda action: decide(check(action, held, workspace_id=WS))  # noqa: E731 (the file's helper `check`)
    assert (ask("workspace.book_others"), ask("workspace.approve"), ask("workspace.override")) == (
        book_others, approve, override,
    )
```

plus: each new action is refused without `workspace.view`; each is in `hooks.ACTIONS` (so a plugin rule never
answers it).

`tests/api/test_me.py` (new): 401 without a user; Alice's `{"user": {"id": "alice", …}, "tenant_admin": true}`;
Bob's `tenant_admin` false; groups as the hook gives them.

`tests/api/test_catalogue.py`: `GET /v1/workspaces?include=actions` gives `actions` with an entry for each listed id
and nothing else; without `include` the page has no `actions` key (or `null`); `include=nonsense` is 422
`value.invalid` at `["include"]`; a page of one (`limit=1`) maps only its item.

`tests/api/test_timeline.py` and `tests/service/test_timeline_permissions.py`: `user` is the caller; `actions` holds
the new hints per preset; `view_private` is in `allowed` only for bookings of a type with a private field, and only
for users the hook allows (Chris on Bob's booking with a private note: absent; Alice: present); a type without
private fields never asks (count the hook's `booking.view_private` calls with a recording hook).

`tests/service/test_live_ops.py`: a live `booking` op's `allowed` carries `view_private` the same way.

`tests/api/test_tenant_isolation.py` and `tests/api/test_privacy_sweep.py`: add `GET /v1/me` and
`GET /v1/workspaces?include=actions` to their route tables (another tenant's workspaces never appear in `actions`).

- [ ] **Step 2: Run them, expect failures**

Run: `cd python && uv run pytest -p no:cacheprovider open-scheduler/tests/test_permissions.py open-scheduler/tests/api/test_me.py open-scheduler/tests/api/test_catalogue.py open-scheduler/tests/api/test_timeline.py -m "not postgres" -q`
Expected: FAIL (unknown actions refused; 404 for `/v1/me`; no `actions`, `user`).

- [ ] **Step 3: Implement**

`decide()`, after the `workspace.book` branch (the early return for non-booking actions must let the three through):

```python
    if action == "workspace.book_others":
        return "booking.book_any" in held
    if action == "workspace.approve":
        return "booking.approve" in held or "booking.self_approve" in held
    if action == "workspace.override":
        return "booking.override_rules" in held
```

(`workspace.view` is already required above for these, as for `workspace.book`; change the guard
`action != "workspace.book" and not action.startswith("booking.")` to a set `_WORKSPACE_HINTS | {"workspace.book"}`.)

`timeline.py`:

```python
_WORKSPACE_ACTIONS: tuple[tuple[WorkspaceAction, str], ...] = (
    ("book", "workspace.book"),
    ("book_others", "workspace.book_others"),
    ("approve", "workspace.approve"),
    ("override", "workspace.override"),
    ("admin", "workspace.admin"),
)

def workspace_actions(ctx: Context, workspace: WorkspaceOut) -> list[WorkspaceAction]:
    return [name for name, action in _WORKSPACE_ACTIONS if ctx.allowed(action, workspace)]

def booking_actions(
    ctx: Context, booking: BookingOut, *, facts: BookingFacts | None = None, private_fields: bool = False
) -> list[BookingAction]:
    names = [name for name in _BOOKING_ACTIONS if ctx.allowed(f"booking.{name}", booking, booking=facts)]
    if private_fields and ctx.allowed("booking.view_private", booking, booking=facts):
        names.append("view_private")
    return names
```

`private_fields` is `any(d.private for d in type.field_defs)` for the booking's type; the live op path passes it the
same way. `TimelineOut.user = TimelineUserOut(id=ctx.user.id, display_name=ctx.user.display_name)`.

`Workspaces.list(..., include_actions: bool = False) -> WorkspacePage`: the page as now, plus
`actions={w.id: workspace_actions(ctx, w) for w in page.items}` when asked. The route parses `include` as a
comma-separated list of `{"actions"}`; anything else raises `ValidationFailed([Issue("value.invalid", ("include",),
{"reason": "unknown_include", "value": v})])`.

`SchedulerSession.me() -> MeOut` and the route `GET /v1/me` (401 comes from the session's user dependency, as
everywhere).

- [ ] **Step 4: Run them, expect PASS; regenerate the client**

Run: the Step 2 command, then `just gen-client`, then `cd js && pnpm -r typecheck`.
Expected: PASS; the schema gains `MeOut`, `WorkspacePage`, `TimelineUserOut`; TypeScript compiles (widen any
`switch` over `WorkspaceAction`/`BookingAction` in core and elements: `status.ts`'s `allowedOf` keeps only the four it
knows).

- [ ] **Step 5: Whole suite, snapshot, ledger**

Run: `just test` and `OS_TEST_POSTGRES_VERSION=15 just test-pg open-scheduler/tests/api open-scheduler/tests/service/test_timeline_permissions.py -m postgres -p no:cacheprovider`
Expected: PASS. Then `private/scripts/snapshot-m5a.sh 1` and the ledger line.

---

### Task 2: `overridable` on problem items and `remaining` on usage

**Files:**
- Modify: `python/open-scheduler/src/open_scheduler/engine/fields.py` (`Issue.overridable: bool = False`)
- Modify: `python/open-scheduler/src/open_scheduler/service/booking_steps.py` (`RuleRejected` issues carry
  `f.overridable`; `usage` with `remaining`)
- Modify: `python/open-scheduler/src/open_scheduler/api/problems.py` (`ProblemItem.overridable`, `_issue_item`)
- Modify: `python/open-scheduler/src/open_scheduler/schemas.py` (`UsageOut.remaining: Number | None = None`)
- Modify: `python/open-scheduler/src/open_scheduler/service/quota_usage.py` (`usage_out(..., remaining=…)`)
- Test: `tests/service/test_override_rules.py`, `tests/service/test_dry_runs.py`, `tests/api/test_rules_api.py`,
  `tests/api/test_quotas_api.py`, `tests/service/test_series.py`

**Interfaces:**
- Produces: `ProblemItem.overridable: bool` (always present, false by default); `UsageOut.remaining: Number | None`
  (the balance's `remaining` for that subject and period after the write; None when the quota gives that subject no
  allowance in the period, so there's nothing to be left).

- [ ] **Step 1: Write the failing tests**

- A duration rule with `on_violation: reject` → the 422 item has `overridable: true`; a blocked period that rejects →
  `true`; a quota refusal (`quota.exceeded`, reject) → `false`; a capacity refusal is a 409 (no items); a field error
  → `false`; a plugin rule kind (the test plugin's) → its own flag; a series' rejected occurrence carries the item's
  flag in `occurrences[].problem.errors`.
- Dry run of Bob's two vacation days with 25 days allowed and 3 used: `usage[0].remaining == 20` (25 − 3 − 2); the
  same dry run as an edit of a stored two-day booking moved by a day: `remaining` counts it once (unchanged); a real
  create returns `remaining` too, equal to `GET …/balances?subject=bob` afterwards; a quota without an allowance for
  the subject: `remaining is None`; a subject the user may not see: no entry at all (unchanged behaviour).

- [ ] **Step 2: Run, expect FAIL** (`overridable` and `remaining` missing).

- [ ] **Step 3: Implement**

`RuleRejected([Issue(f.code, f.path, …, overridable=f.overridable) …])`; `_issue_item` adds
`"overridable": issue.overridable`. For `remaining`: after the write's usage rows are written (or, on a dry run,
before the rollback), compute the balance of each (quota, subject, period) in `usage` with the balance code that
`GET /v1/quotas/{id}/balances` uses (`service/quotas.py`), inside the same session, and pass the map to `usage_out`.
Reuse, don't re-implement, the balance arithmetic.

- [ ] **Step 4: Run, expect PASS**; `just gen-client`; `pnpm -r typecheck`.

- [ ] **Step 5: Whole suite, PostgreSQL 15 for the changed files, snapshot 2, ledger.**

---

### Task 3: The form's logic in the core, and the `fieldEditors` point

**Files:**
- Create: `js/core/src/form/draft.ts`, `js/core/src/form/times.ts`, `js/core/src/form/index.ts`
- Modify: `js/core/src/registry/index.ts` (point `fieldEditors`), `js/core/src/index.ts` (exports)
- Modify: `js/core/src/i18n/en.json`, `de.json`, `js/core/test/i18n.test.ts` (UI texts `ui.form.*`)
- Test: `js/core/test/form-draft.test.ts`, `js/core/test/form-times.test.ts`, `js/core/test/registry.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type Granularity = 'any' | 'minute' | 'half_day' | 'day';
  export interface Allocation { resourceId: string; amount: number | null }
  export interface Draft {
    bookingTypeId: string;
    resources: Allocation[];
    start: Date; end: Date;                 // UTC instants
    bookedFor: string | null | undefined;   // undefined: not chosen by the user (server default applies)
    fields: Record<string, unknown>;
    description: string | null;
    confirm: boolean;                       // "Confirm now"
    overrideRules: boolean;                 // "Save anyway"
  }
  export interface Stored { booking: Booking; allowed: readonly BookingAction[] }
  export function newDraft(types: readonly BookingType[], init: Partial<Draft> & { start: Date; end: Date }): Draft;
  export function switchType(draft: Draft, from: BookingType | undefined, to: BookingType, zone: string): Draft;
  export function changedPatch(draft: Draft, stored: Booking, touched: ReadonlySet<keyof Draft>, hidden: ReadonlySet<string>): BookingPatch;
  export function createInput(draft: Draft, hidden: ReadonlySet<string>): BookingInput;
  export function isComplete(draft: Draft, type: BookingType, hidden: ReadonlySet<string>): boolean;
  export function defaultBookedFor(resources: readonly Allocation[], users: ReadonlyMap<string, string>, me: string): string;
  export function saveLabel(dryRunStatus: BookingStatus | undefined): 'save' | 'request';
  export function fallbackValue(text: string, stored: unknown, storedText: string): unknown;
  // times.ts
  export interface PickerValue { date: string /* YYYY-MM-DD */; half?: 'am' | 'pm'; time?: string /* HH:MM */ }
  export function pickerZone(granularity: Granularity, displayZone: string, workspaceZone: string): string;
  export function toPicker(instant: Date, which: 'start' | 'end', granularity: Granularity, zone: string): PickerValue;
  export function fromPicker(value: PickerValue, which: 'start' | 'end', granularity: Granularity, minuteStep: number | null, zone: string): Date;
  export function ordered(start: Date, end: Date, granularity: Granularity, minuteStep: number | null, zone: string): { start: Date; end: Date };
  ```
  Registry: `Points.fieldEditors: FieldEditorContribution` with `type: string` and
  `create(field: FieldDef, context: FieldEditorContext): FieldEditor`; `editorFor(registry, type, active)` returns the
  last-added contribution for the type, or undefined.

- [ ] **Step 1: Write the failing tests** (Vitest; zones via `Intl`, as `time/zone.ts` does)

`form-times.test.ts`:
- `day` in Berlin: `toPicker(2027-01-17T23:00Z, 'start', 'day', 'Europe/Berlin')` is `{date: '2027-01-18'}`; the end
  `2027-01-19T23:00Z` reads `{date: '2027-01-19'}` (last day included); `fromPicker` gives the instants back.
- `half_day`: an end at 12:00 Berlin reads `{date, half: 'am'}` (the morning is the last half included); a start at
  12:00 reads `{half: 'pm'}`; round trips.
- `pickerZone('day', 'America/Los_Angeles', 'Europe/Berlin') === 'Europe/Berlin'`; `minute` keeps the display zone.
- Clock change: `day` on 2027-03-28 in Berlin is 23 hours long, and `fromPicker` gives local midnights.
- `minute` with step 30: `fromPicker({date, time: '09:10'})` snaps to 09:00 (nearest, tie to later, as M2 §10.4).
- `ordered`: an end before the start becomes one step after it; `day` → one day.

`form-draft.test.ts`:
- `switchType` keeps shared field keys, drops the others, resets amounts to the new default, re-snaps the times.
- `changedPatch`: only touched properties; an untouched off-grid end is not sent; `fields` whole when any changed;
  hidden private keys never sent; `booked_for` only when touched; `status: 'confirmed'` only with `confirm`;
  `override_rules` only with `overrideRules`.
- `isComplete`: needs a type, a resource, times, and every required field that isn't hidden.
- `defaultBookedFor`: the only user resource's user; none or several → `me`.
- `saveLabel('requested') === 'request'`, else `'save'`.
- `fallbackValue`: unchanged text → stored value (identity); `'{"a":1}'` → object; `APO-8` → `"APO-8"`.

`registry.test.ts`: two `fieldEditors` contributions for one type → the later wins; removing it → the earlier again;
`requires` filters as for the other points.

`i18n.test.ts`: the new `ui.form.*` keys are in the code list (en and de identical key sets).

- [ ] **Step 2: Run, expect FAIL** (`cd js && pnpm -C core test`).
- [ ] **Step 3: Implement** the functions above; the snapping reuses `time/grid.ts` (`gridOf`) and `time/zone.ts`.
- [ ] **Step 4: Run, expect PASS**; `pnpm -C core typecheck`; Biome.
- [ ] **Step 5: Whole suite, snapshot 3, ledger.**

---

### Task 4: The spike, and `<os-booking-form>` with type, resources, times and description

**Files:**
- Create: `js/elements/src/form/os-booking-form.ts`, `js/elements/src/form/widgets.ts`,
  `js/elements/src/form/resources.ts`, `js/elements/src/form/styles.css`
- Modify: `js/elements/src/index.ts` (define and export), `js/elements/vite.config.ts` (standalone bundle includes it)
- Modify: `docs/bryntum.md` (the spike's findings, verification log row)
- Test: `js/elements/test/form-resources.test.ts`, `js/elements/test/form-element.test.ts` (happy-dom, a fake API)

**Interfaces:**
- Consumes: Task 3's `Draft`, `newDraft`, `switchType`, `createInput`, `changedPatch`, `toPicker`, `fromPicker`,
  `pickerZone`; `TimelineController` (`load`, `create`, `update`); `createTranslator`.
- Produces: `class OsBookingForm extends HTMLElement` with attributes (spec §4.1) and properties `getHeaders`,
  `registry`, `draft`, `context: FormContext | undefined` (`{ controller: TimelineController; timeline: Timeline }`),
  `readOnly`; events `os-booking-saved`, `os-close`, `os-error` (detail shapes as `events.ts`, extended in
  `OsFormEventMap`).

- [ ] **Step 1: Spike** (throwaway page under `$SP`, headless Chromium): Bryntum `Container` with `DateField`,
  `TimeField`, `Combo` (`multiSelect`), `NumberField`, `Checkbox`, `TextAreaField` rendered into a custom element's
  shadow root, itself inside a modal `<dialog>` in another element's shadow root. Check: the date picker and combo
  list open inside the dialog and above it, focus moves into them, Escape closes the picker and not the dialog,
  widgets added and destroyed when a type changes leave no listeners (count `Widget` instances). Record in
  `bryntum.md`. If pickers render behind the dialog, set the widgets' `floatRoot`/`rootElement` to the form's shadow
  root and record that.
- [ ] **Step 2: Failing tests**: the resource picker's tree flattening with groups as headings and search by name
  (`resources.ts`, pure); the element without a context reads `/v1/workspaces/{id}/timeline` for the start's day once,
  shows the types in read order, starts with `booking-type`'s type, and on Save posts `createInput(draft)` and
  dispatches `os-booking-saved` with `created: true`; editing posts `changedPatch` with `If-Match`; Close dispatches
  `os-close`.
- [ ] **Step 3: Implement**: the form's markup (a header with the type's color, the fields in spec order, a
  feedback area, the buttons row), the type combo, the resource picker with amount rows (hidden per spec §4.3 item 2),
  the times by granularity with the zone note, the description. Widgets get their texts from the translator; dates
  format with `Intl` for the locale.
- [ ] **Step 4: PASS**; `pnpm -C elements typecheck`, Biome; `just build` makes the standalone bundle.
- [ ] **Step 5: Whole suite, snapshot 4, ledger.**

---

### Task 5: Custom fields, "For" and "Confirm now"

**Files:**
- Create: `js/elements/src/form/fields.ts` (built-in editors, the fallback, registry editors)
- Modify: `js/elements/src/form/os-booking-form.ts`
- Test: `js/elements/test/form-fields.test.ts`

**Interfaces:**
- Consumes: `editorFor` (Task 3), `fallbackValue`, `GET /v1/plugins` (`loadServerPlugins`, its `field_types`).
- Produces: `buildFieldEditor(field, context, registry, active): FieldEditor` (never throws).

- [ ] **Step 1: Failing tests**
  - each core type gets its editor; `select` lists the options in order;
  - a registered editor for `demo.ticket` is used; one that throws in `create` → the fallback and one
    `console.error`; one whose `value` getter throws at save → the fallback's value for that field and one error;
  - a plugin type whose server plugin isn't in `GET /v1/plugins` → read-only with the note;
  - private fields: shown for a new booking; hidden and not sent without `view_private`; not counted as required;
  - "For": hidden without `book_others`; choices Me, the workspace's user resources, Nobody; picking resources
    updates it until the user picks; a stored value that isn't a choice stays, shown by its id;
  - "Confirm now": only for a type with `approval` and `approve` in the actions; sends `status: 'confirmed'`.
- [ ] **Step 2: FAIL. Step 3: Implement. Step 4: PASS** (Review Focus 2 and 4 are pinned here).
- [ ] **Step 5: Whole suite, snapshot 5, ledger.**

---

### Task 6: The dry run, the quota lines, the buttons and 412

**Files:**
- Create: `js/elements/src/form/feedback.ts` (rendering a dry run's answer), `js/elements/src/form/dryrun.ts`
  (debounce and abort)
- Modify: `js/elements/src/form/os-booking-form.ts`; `js/core/src/timeline/controller.ts` (`create`/`update` accept
  `{ dryRun, signal }`)
- Test: `js/elements/test/form-dryrun.test.ts`, `js/elements/test/form-feedback.test.ts`,
  `js/core/test/controller.test.ts`

**Interfaces:**
- Produces: `controller.create(input, { dryRun: true, signal })`, `controller.update(id, patch, { dryRun, signal })`
  returning `EditResult` (a dry run never touches the stores); `scheduleDryRun(run, 400)` that aborts the previous one.

- [ ] **Step 1: Failing tests**
  - a change starts a dry run after 400 ms (fake timers); a second change aborts the first; an answer that arrives
    after a newer request is ignored (Review Focus 3);
  - Save while a dry run runs aborts it and saves;
  - 422 shows each item's message under its field (`fields.<key>`) or in the feedback area; `booking.conflict` lists
    the conflicts; "Save anyway" shows only with `override` and every item `overridable`, and re-runs with
    `override_rules`;
  - warnings show as notes; usage lines read the quota's name and unit from `GET /v1/quotas?workspace_id=` (read
    once) and `remaining` when not null;
  - the save label follows the dry run's status, with the "needs approval again" note on an edit;
  - 412 on save keeps the input, reloads the booking, and shows the message;
  - Approve and Decline (with the comment dialog), Cancel booking, Delete (after a confirmation) call the
    controller's status and delete paths and dispatch the events; a read-only form shows only those it may.
- [ ] **Step 2: FAIL. Step 3: Implement. Step 4: PASS.**
- [ ] **Step 5: Whole suite, snapshot 6, ledger.**

---

### Task 7: `<os-timeline>` opens the form

**Files:**
- Modify: `js/elements/src/os-timeline.ts` (turn off `eventEdit`; open the form; remove the editor code),
  `js/elements/src/dialog.ts` (`openSheet`), `js/elements/src/styles.css`
- Delete what only the editor used (keep `days.ts` helpers the form uses; `edits.ts` goes if nothing uses it)
- Test: `js/elements/test/dialog.test.ts`, `js/elements/test/timeline-form.test.ts`

**Interfaces:**
- Produces: `openSheet(host, element): { closed: Promise<void>; close(): void }` — a modal `<dialog>` holding
  `element`, closed by Escape or `close()`.

- [ ] **Step 1: Failing tests**: `openSheet` holds the element and resolves on Escape; the timeline's config has no
  `eventEdit`; `eventDblClick` on a bar opens a sheet with an `os-booking-form` whose `booking` is the bar's id and
  whose `context` is the timeline's; `beforeDragCreateFinalize` keeps a provisional event and opens the form with its
  type, resource and times; `os-close` removes the provisional event; `os-booking-saved` from the form is stopped and
  the timeline dispatches one of its own; the booking is held while the sheet is open and released on every close
  path (Review Focus 5).
- [ ] **Step 2: FAIL. Step 3: Implement.** The menu's "Edit" opens the form too; a read-only bar opens it read-only;
  private blocks and other workspaces' bookings open nothing.
- [ ] **Step 4: PASS.**
- [ ] **Step 5: Whole suite, snapshot 7, ledger.**

---

### Task 8: The demo

**Files:**
- Modify: `examples/fastapi/static/plugin-ui.js` (a `fieldEditors` contribution for `demo.ticket`: a text field
  with the pattern `[A-Z]+-\d+`, upper-casing as you type)
- Create: `examples/fastapi/static/form.html` (the form on its own: a workspace picker from
  `GET /v1/workspaces?include=actions`, and `<os-booking-form>`)
- Modify: `examples/fastapi/src/demo_host/app.py` (serve the page), `examples/fastapi/README.md`
- Test: `examples/fastapi/tests/test_app.py` (the page is served)

- [ ] Steps: failing test for the page; implement; PASS; whole suite; snapshot 8; ledger.

---

### Task 9: End to end

**Files:**
- Create: `js/e2e/tests/form.spec.ts`
- Modify: `js/e2e/tests/editor.spec.ts` (rename to `form-timeline.spec.ts` if most of it moves), `timeline.spec.ts`,
  `live.spec.ts`, `restart.spec.ts`, `permissions.spec.ts`, `privacy.spec.ts`, `helpers.ts` (form helpers:
  `openForm`, `formField`, `saveForm`)

- [ ] **Step 1:** move every test that drives Bryntum's editor to the form, keeping what each test checks; run them
  against the current code: they FAIL until Task 7's switch is in (it is, so they should PASS after the move; any
  failure is a regression to fix in the element).
- [ ] **Step 2:** `form.spec.ts`, one test per done-when 1–5:
  1. `GET /v1/me` and `GET /v1/workspaces?include=actions` as Bob and as Alice (through `page.request` with the
     demo's sign-in cookie).
  2. Bob draws two days in Vacation: whole and half days offered, the usage line with what's left, "Send request",
     the saved bar hatched as requested.
  3. Bob books Microscope 1 and 2 together onto an existing booking's time: the conflict shows before saving; after
     moving the time, it saves and shows on both rows.
  4. Alice books Bob at 40 % in Projects with a ticket through the demo field editor; with the UI plugin off, the
     fallback text field keeps the value.
  5. Alice confirms a vacation for Chris with "Confirm now"; Dana's double-click opens a read-only form.
  Plus: a 412 keeps the input (two contexts); a planner without `view_private` saves a booking with a private field
  untouched (Review Focus 2); `time-zone="America/Los_Angeles"` on Vacation sends Berlin midnights (Review Focus 1).
- [ ] **Step 3:** `just e2e --reporter=line` → all PASS.
- [ ] **Step 4:** whole suite, snapshot 9, ledger.

---

### Task 10: Docs

**Files:**
- Modify: `docs/getting-started.md` (new `## 16. The elements`, part A's content: the form's attributes, properties
  and events; field editors with an example; `GET /v1/me`, `include=actions` and the three new actions, and what a
  strict `authorize` hides)
- Modify: `docs/bryntum.md` (EventEdit no longer used by the views; the form's widgets)
- Modify: `docs/roadmap.md` (M5 part A done, with links)
- Test: `python/open-scheduler/tests/test_docs.py` (`test_the_guide_tells_hosts_about_the_form_what_the_m5_spec_asks`:
  the section exists, names `<os-booking-form>`, `fieldEditors`, `GET /v1/me`, `workspace.book_others`,
  `workspace.approve`, `workspace.override`; its code blocks run where they are Python)

- [ ] Steps: failing docs test; write; PASS; whole suite; snapshot 10; ledger.

---

## After the tasks

1. Review package `f-base..dry-head` (dry-run commits from the snapshots, as in M4 part E), Fable reviewer with the
   Review Focus above and the ledger's rulings.
2. One fix pass (each fix RED → GREEN, whole suite), ledger.
3. Build the commits, privacy scan, fast-forward push, watch CI, back up the ledger to `private/ledgers/`, delete the
   workspace, update the `roadmap-progress` memory, report rulings and deferred minors.
