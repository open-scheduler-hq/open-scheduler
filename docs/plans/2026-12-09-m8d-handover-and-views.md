# M8 Part D: Handover and Views Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Execution method chosen by the owner:** native (implemented in one session). A sub-agent on the Fable model
> reviews this plan before it is committed. After the last task, another reviews and tests the whole batch
> thoroughly, **before anything is committed**. The findings are fixed, and only then is the batch committed to `main`
> and pushed.

**Goal:** The fourth part of M8 (spec §5). Part D adds:

- **handover**: a booking type's `handover` (`none`, `staff`, `self`), checking out and returning, returning early
  with `release`, the refusals while an item is out, and the `booking.handover` permission;
- **overdue**: the `overdue` read, the `bookings.overdue` schedule and its one notice per booking;
- **view settings**: a workspace's `views`, the defaults its elements start with;
- **peak load**: the utilization read's `peak` per cell, and the strip's "3 of 5" (`utilization: left`);
- the screens for all of it in the elements and the app, and done-when 6.

**Architecture:**

- **Handover is a state beside the status** (spec decision 6, M2 §15). Five nullable booking columns hold it:
  `checked_out_at`, `checked_out_by`, `returned_at`, `returned_by`, `overdue_at` (when its overdue event went out).
  `overdue` itself is computed at read time from the clock, never stored.
- **One service, `service/handover.py`**, does both writes. It goes through `authorize` with the new action
  `booking.handover`, locks like `Bookings._act`, writes a history row, emits the event, and for `release` rewrites
  the end and the quota usage the way `Bookings.update` does, without the rules.
- **The engine gains two pure pieces:** `round_up_to_grid(t, granularity, minute_step, tz)` beside `on_grid`, and
  `measure`'s `peak`, the most units booked at once in a cell's working time.
- **Overdue** is a library schedule, like carry-over: `bookings.overdue`, every 5 minutes, for tenants with a
  checked-out booking past its end that hasn't been announced.
- **`views`** is one JSON column on the workspace, typed by a Pydantic model and capped at 4 KiB. It reaches the
  elements through `WorkspaceOut`, which the timeline read already carries.
- **The elements** show handover with CSS classes on the bars and a read-only "overdue tail" from the end to now;
  the menu, the form and the list gain the actions, a column and a filter; the utilization strip learns `left`.

**Tech Stack:**
- Python 3.13: FastAPI, SQLAlchemy 2, Alembic, Pydantic 2, pluggy, pytest with Hypothesis, on SQLite and PostgreSQL;
  ruff; pyright strict.
- TypeScript 5.9 strict: `@open-scheduler/core`, `elements` (Vitest, happy-dom), `react`; the app's web (React 19,
  Vitest); Playwright 1.65.2; Biome 2.6.9.
- No new dependency.

**Spec:** `docs/specs/2026-12-08-m8-templates.md`. The parts that bind this plan:
- §1.3 (part D's row), §1.4 done-when 6, §5.1, §5.2, §9, §10 (part D's rows: the routes, `handover`, the booking
  fields, `views`, `peak`, the events, `booking.handover`), §11 (part D), §12, §14 decision 6 and the `peak` amendment;
- `docs/specs/2026-12-02-m2-rules-engine.md` §5 (statuses and history), §7 (series: started occurrences), §15;
- `docs/specs/2026-12-03-m3-permissions-events.md` §2.3 (facts), §3 (permissions, presets), §5 (events), §7 (jobs);
- `docs/specs/2026-12-03-m4-plugins-data-out.md` §5.2 (preset catch-up);
- `docs/specs/2026-12-05-m5-ui-depth.md` §9 (grouping), the utilization strip, the list and the menu.

## Global Constraints

- **Library first** (CLAUDE.md §4.1). Handover, overdue, `views` and `peak` are the library's; the app adds the type
  editor's field, the workspace's "Views" section, the booking page's buttons and honours `views.default`.
- **The host keeps the last word.** `booking.handover` is an action the host's `authorize` decides; `decide()` is one
  answer.
- **Tenant isolation:** every query is the tenant's. **`POST /v1/bookings/{id}/check-out` and `/return` get isolation
  tests** (CLAUDE.md §4.12), and the privacy sweep's probes; the overdue schedule's tenants query is tested across two
  tenants.
- **Stable error codes** (M1 spec §5.6). Every new code's message goes in **core's** message files (ICU, German formal
  "Sie"), added by the task that introduces it: `handover.off`, `handover.state`, `handover.too_early` and
  `booking.checked_out` (Task 3). Validation reuses `value.invalid` with new `reason`s (`future`, `before_check_out`).
- **OpenAPI is the contract.** Every new or changed route, model and field has a description; `just gen-client`
  regenerates `openapi.json` and the TS clients; `test_openapi_drift` passes.
- **Every test runs on SQLite and PostgreSQL** (`just test`, `just test-pg`).
- **Code style:** pyright strict and ruff clean; Biome and strict TypeScript.
- **No commit and no push** until the Fable review of the whole batch and its fix pass. Snapshots go to the ledger
  folder after each task.
- **M7 exactly without the new settings.** A type with `handover: "none"` (every existing type, by the migration's
  default) and a workspace with empty `views` behave as today. Every existing test stays green unchanged, except
  where a decision says otherwise, with a ruling. The overdue schedule queues nothing for a tenant without a
  checked-out booking (decision 14), so job counts in existing tests don't change.
- **Busy/free stays busy/free.** Handover fields are details: busy-only and private reads carry none of them
  (decision 19).

## Decisions made while planning (ledgered as rulings in Task 1)

### The handover state

0. **Where `overdue` comes from** (plan review I4). `booking_out(b, defs, *, now=None)` sets `overdue` only when
   given `now`; the read routes, the timeline read and `GET /v1/bookings` pass `ctx.now()`. Event data is built
   without `now` (`overdue` false) and `overdue` joins `events._UNCOUNTED`, so a clock passing an end never shows as a
   change. Every new `BookingOut` field has a default, so `service/live.py` still replays events logged before 0016
   (a test replays one).
1. **Columns, not a status.** `booking` gains `checked_out_at`, `checked_out_by`, `returned_at`, `returned_by` and
   `overdue_at`, all nullable. The states a read can name: `none` (type without handover, or not yet out),
   `checked_out`, `returned`, and `overdue` (checked out, not returned, `end_at < now`). `BookingOut` gains the four
   fields, `overdue: bool`, and `handover: Literal["none","staff","self"]` copied from the type for the client's menus.
   Cost if wrong: one more read field.
2. **History.** `booking_status_change` gains `handover: "check_out" | "return" | None`. A check-out or return writes a
   row with the booking's current `status`, the comment, the user, and `handover` set. `StatusChangeOut` gains
   `handover`. The app's history says "Carol checked it out" / "returned it". Cost if wrong: old clients show such a
   row as a repeated status (they ignore the new field).
3. **The routes.** `POST /v1/bookings/{id}/check-out` and `/return` take `HandoverIn {comment?, at?}` and
   `ReturnIn {comment?, at?, release?}`, accept `If-Match`, answer `BookingOut` with an `ETag`, and bump `version`.
   Responses declare `problems(403, 404, 409, 412, 415, 422)`.
4. **Refusals, in this order:**
   - check-out only: the type's `handover` is `none` → 409 `handover.off`. A return is allowed whatever the type
     says now, so switching a type to `none` never strands a loan that is out (plan review I7);
   - `at` in the future (more than 1 minute ahead of the clock, for clock drift) → 422 `value.invalid`, reason
     `future`; a return's `at` before the check-out → 422, reason `before_check_out`;
   - check-out: status not `confirmed`, already checked out, or returned → 409 `handover.state` with
     `params.state` one of `requested`, `cancelled`, `declined`, `checked_out`, `returned`; starting more than 24
     hours after `at` → 409 `handover.too_early`;
   - return: not checked out, or already returned → 409 `handover.state` (`not_checked_out`, `returned`).
   `at` for a check-out may be before the start (picked up early) and after the end (picked up late).
5. **Permission.** `booking.handover` joins `PERMISSIONS`, `ACTIONS` and the `approver` preset (`admin` gets it from
   `PERMISSIONS`). Existing roles get it through M4 §5.2's catch-up (`POST /v1/roles/presets`), so no migration
   changes roles. The app's roles editor and the permission texts name it.
6. **`"self"`.** `BookingFacts` gains `handover_self: bool = False`, true when the booking's type says `"self"`.
   `decide()` allows `booking.handover` when the user holds `booking.handover` in the workspace, or when
   `handover_self` and the existing `own` fact (booked for the user, no resource is someone else's, M3 §2.3) are both
   true. The fact is built wherever facts are: `Context.facts` (`service/context.py`), `access.booking_facts` and
   `event_facts.facts()`/`asked` (`service/event_facts.py`), so live ops' `allowed` and the notices see it too.
   `decide()` also keeps its `workspace.view` requirement. The spec calls `own` "new": it exists since M3, and its meaning is the spec's. Cost if wrong: a host's
   `authorize` sees one more fact.
7. **Who can see the buttons.** `timeline.py`'s `_BOOKING_ACTIONS` gains `check_out` and `return`. Each is offered
   when the state allows it and `authorize` says yes, so a booking row's `actions` drives the menu, the form and the
   app alike.

### Returning early

8. **`release: true`** on a return before `end_at` sets `end_at` to the return's `at` rounded **up** to the type's grid
   in the workspace's zone (`granularity`/`minute_step`; `any` → unchanged; `day` → next local midnight; `half_day` →
   next local 00:00 or 12:00; `minute` → the next multiple of `minute_step` from local midnight), then clamped:
   at least one grid step after `start_at` (`any`: one minute), and at most the current `end_at` (an off-grid end
   never grows). A return before the start keeps that minimal booking, so its history and usage stay meaningful.
   On or after the end, `release` is ignored. Cost if wrong: a booking one step longer than the lender expected.
9. **Exempt.** The release skips the type's rules, the resource checks and approval, and keeps the status. It
   rewrites the booking's quota usage under `lock_booking_quotas` through `quota_usage.recount`
   (`service/quota_usage.py`) for each of the booking's quotas, the path that already recounts stored usage without
   the rule checks, so a freed day is given back. The event is `booking.returned` with `before`/`after`
   showing the new end; no separate `booking.updated`.
10. **Series.** A released occurrence stays in its series; `recurrence_id` and `series_id` are kept.

### Bookings in use

11. **While checked out and not returned**, these are refused with 409 `booking.checked_out`: cancel, delete, decline,
    a change of `start_at`, of the resources or their amounts, of the booking type, of `booked_for`, and moving
    `end_at` earlier. Moving `end_at` later and changing fields go through the usual checks, **except** a change that
    would need approval again (`updated_status` → `requested`): it's refused with `booking.checked_out` and
    `params.reason: "needs_approval"`, since a loan that's out can't wait for a decision or be declined. Someone whose
    change needs no approval (an approver, a handler with the rights) can extend it. Cost if wrong: a borrower asks
    staff to extend. A `dry_run` answers the same refusal. The check sits beside
    `ensure_active` in `booking_status.py` and is called from `update`, `delete` and `_act`.
12. **Returned bookings** are ordinary: they can be edited and cancelled as any other (it's history now); they can't be
    checked out again (`handover.state`, `returned`).
13. **Series writes** treat an occurrence with `checked_out_at IS NOT NULL` like a started one, wherever
    `start_at > now` decides that today (`Series._occurrences(upcoming=True)` before and after locking, `delete`'s
    three places, `_cut`):
    - `delete` detaches it from the series as it detaches started ones, so no `series_id` dangles;
    - `_reschedule`/`_cut` leave it, and add its date to the new series' `excluded`, so the new series doesn't
      generate a second booking on that date;
    - `SeriesWrite` has no "kept" count; tests assert the occurrence row is unchanged.

### Overdue

14. **The schedule** `bookings.overdue` (`PT5M`, job kind of the same name) registers in `CORE_SCHEDULES` like
    carry-over. Its `tenants` callable gets only the engine (`Schedule.tenants`
    takes no clock), so it returns tenants having a booking that is out, unreturned and unannounced (`checked_out_at`
    set, `returned_at` and `overdue_at` null), whatever its end. The job compares with `ctx.now()`: for each such
    booking with `end_at < now` (oldest end first, at most 500 a run; the next run takes the rest) it runs
    `UPDATE … SET overdue_at = now WHERE id = … AND overdue_at IS NULL AND returned_at IS NULL AND end_at < now`, and
    only when a row changed emits `booking.overdue` as the system, in one transaction per booking. `version` isn't
    bumped (nothing the client writes changed). A partial index
    `ix_os_booking_out (tenant_id, end_at) WHERE checked_out_at IS NOT NULL AND returned_at IS NULL` (both databases
    support it) keeps the scan to loans that are out.
15. **Extending clears it.** Moving `end_at` later clears `overdue_at`, so a loan extended and overdue again is
    announced again. Returning leaves it (the history keeps that it was overdue).
16. **The notice** goes to `people` (the creator, the booked-for user and the resources' users, M7's audience) and a
    new audience `handlers`: the holders of `booking.handover` in the workspace (`scheduler.holders`). `AUDIENCES`
    gains `handlers`. Texts in English and German: "Overdue: {resource}, due {end}". `booking.checked_out` and
    `booking.returned` notify nobody by default (they're the handler's own acts); hosts can subscribe through the
    hooks and webhooks. Cost if wrong: a borrower isn't told their item was checked out to them.
17. **No blocking** (spec §1.2, decision 6): an overdue booking doesn't extend into the next one; the next booking's
    checks are unchanged.
17a. **Overdue outside the window** (plan review C1). The timeline read also returns, for full rows, bookings that are
    checked out, not returned, end at or before the window's start, while the window's start is before now, so a loan
    due ten days ago has its tail in today's view. `GET /v1/bookings` gains `overdue=true` (out, unreturned, past its
    end at the request's clock), which the list's "Overdue" filter reads, like the approvals inbox reads `requested`,
    across all dates.
18. **Events.** `EVENT_ACTIONS["booking"]` gains `checked_out`, `returned`, `overdue`; `GET /v1/event-types` lists
    them; the live stream carries them as booking changes; webhooks deliver them.

### Privacy

19. Busy-only reads (`BusyBlock`, other workspaces, M3 §4) and private rows (`PrivateBookingOut`) carry **none** of
    the handover fields, as the Global Constraints say: those shapes have no place for them, and a tail would tell a
    colleague the item is late. Overdue tails and the "Handover" column exist only for full rows. Cost if wrong: a
    colleague can't tell why a pool looks busy past a loan's end.
20a. **Handover comments.** A history row with `handover` set shows its comment to those who see comments today
    (involved users, `booking.approve` holders) **and** holders of `booking.handover`, so a handler reads the notes of
    another handler. Cost if wrong: a borrower's note reaches lab staff.

### View settings

20. **`views`** is a `WorkspaceViews` model: `default: Literal["timeline","calendar","list"] | None`,
    `range: Literal["day","week","month","year"] | None`, `group_by: str | None` (at most 200 characters: `tree`,
    `none` or a field key, as the timeline's `groupBy`), `utilization: Literal["off","percent","left"] | None`,
    `host: dict[str, Any] | None` (a JSON object kept as it is). Unknown keys → 422. The whole JSON at most 4 KiB
    (`MAX_SETTINGS_BYTES`). Stored as a JSON column with server default `{}`; `WorkspaceOut.views` is always an object
    (absent keys omitted). `WorkspacePatch.views` replaces the whole object (no merge), like other JSON settings.
21. **Elements' defaults.** An element's own attribute wins; otherwise the workspace's `views` from its first read;
    otherwise today's defaults. `<os-timeline>` uses `range` (its `view`), `group_by` and `utilization`;
    `<os-calendar>` uses `range` (its `day`, `week`, `month` and `year` views; `agenda` only by attribute);
    `<os-list>` uses none. Without a `view` attribute the first read is the month window; when `views.range` differs,
    the element reads its range once more (plan review: the spec's "no second request" holds only when the range is
    the default) — amended in the spec.
    A later read with changed `views` doesn't override what the user picked in the toolbar; it applies only to
    settings still at their defaults (decision recorded in the element, not stored).
22. **`utilization` attribute** becomes `off | percent | left`: `true`, `on` or empty → `percent` (today's meaning),
    `false`/`off` → `off`; absent → the workspace's setting, else `off`. React's prop keeps its `Flag` type and adds
    `'percent' | 'left'`. The element's `utilization` property becomes that string (`true`/`false` still accepted).
23. **`default`** is for hosts (the app's workspace page picks its starting view from it); the library's elements
    don't switch type. **`host`** is never read by the library.
24. Templates apply and export `views` (through `WorkspaceIn`) and the type's `handover`.

### Peak load

25. **`peak`.** `UtilizationValueOut` gains `peak: Decimal | None`: the most units in use at once in the cell's
    working time, booked **or away** (`max(booked_now + away_now)` over the bucket's working segments), so two
    laptops in maintenance (bookings blocking `everywhere` count as away) leave "3 of 5". `None` where nothing is
    working. It needs no new read.
26. **`left`.** The strip writes `{capacity − peak} of {capacity}` for **quantities**: rows whose capacity is a whole
    number and whose capacity unit isn't one the strip already treats as time or a share (`utilizationText`'s hours
    and percent units). Other rows fall back to `percent`. A group row sums its members' left and capacity ("7 of
    10"). The cell's colour follows today's levels from `peak / capacity`. The toolbar's utilization toggle switches
    between off and the configured mode (`left` or `percent`).

### Smaller points (plan review)

31. **Notice values.** The overdue notice declares `values` with `resource` (the booking's resource names) and `end`;
    `{actor}` is the system and isn't used. `_recipients` checks `handlers` with `booking.handover` in the workspace.
32. **Names.** `include=users` also names `checked_out_by` and `returned_by`.
33. **`BookingAction`** (`schemas.py`) gains `check_out` and `return`.
34. **Upgraded tenants** hold `booking.handover` only after the presets catch-up (`POST /v1/roles/presets`), as M4
    §5.2 decided for every new permission; the docs and the app's roles page say so, and a test covers the path.
35. **`round_up_to_grid`** mirrors `on_grid`'s signature (`Granularity`, `int`).

### Screens

27. **Bars.** Core's `classes()` adds `os-checked-out` (solid left edge) and `os-overdue`. The timeline draws each
    overdue booking's tail (red stripes from `end_at` to now) in `#repaintRanges`, like the today marker, on its
    existing clock interval: not an event row, so it never triggers refiltering, utilization reads, or stacking, and
    it isn't selectable. Its `title` says "Overdue since {end}". The calendar has no clock: it marks overdue events
    with `os-overdue` (red stripes on the event itself) and draws no tail — amended in the spec.
28. **Menu and form.** The booking menu gains "Check out" and "Return" when `actions` has them; "Return" before the
    end opens no dialog and returns without release. The booking form shows "Check out" / "Return" buttons, and
    before the end a checkbox "End the booking now" (release). Both send through `TimelineController.checkOut` /
    `returnBooking` and `ViewSession`, and refresh the row from the answer.
29. **List.** A "Handover" column (Checked out / Returned / Overdue / empty) for workspaces with any handover type,
    and an "Overdue" choice in the list's status filter.
30. **App.** The booking type editor gains a "Handover" select (None / By staff / By the person themselves); the
    workspace settings gain a "Views" section (default view, range, group by, utilization) that PATCHes `views` and
    keeps `host` as it is; the workspace page starts at `views.default` and `views.range` unless the URL says
    otherwise; the booking page shows the handover state, the times and people, "Check out" / "Return" with a comment
    and the release checkbox, and the history's new rows; the roles editor names `booking.handover`.

## File Structure

**Library** (`python/open-scheduler/src/open_scheduler/`):
- `engine/rules.py`: `round_up_to_grid(t, granularity, minute_step, tz) -> datetime`.
- `engine/utilization.py`: `measure` returns `peak` per bucket.
- `storage/models.py`, `storage/migrations/versions/0016_handover_and_views.py` (new).
- `schemas.py`: `HandoverName`, `HandoverIn`, `ReturnIn`, `WorkspaceViews`; `BookingTypeIn/Patch/Out.handover`;
  `BookingOut`'s fields; `StatusChangeOut.handover`; `WorkspaceIn/Patch/Out.views`; `UtilizationValueOut.peak`;
  `EVENT_ACTIONS`.
- `hooks.py` (`ACTIONS`, `BookingFacts.handover_self`), `permissions.py` (`PERMISSIONS`, `PRESETS`, `decide()`).
- `service/handover.py` (new): `Handover.check_out`, `Handover.return_`; `service/overdue.py` (new): the schedule,
  its tenants callable and job kind; `service/__init__.py` (the `handover` property, the import that registers the
  schedule).
- `service/booking_status.py` (`ensure_not_out`), `service/bookings.py` (also `overdue=true` and comment
  visibility), `service/series.py`, `service/access.py`, `service/context.py`, `service/event_facts.py`,
  `service/live.py` (the fact), `service/events.py` (`_UNCOUNTED`), `service/timeline.py` (actions), `service/convert.py` (reads, privacy),
  `service/booking_types.py`, `service/workspaces.py`, `service/utilization.py`.
- `api/routes/bookings.py` (two routes).
- `notices/builtin.py`, `notices/texts.py`, `plugins/declarations.py` (`handlers`), `service/notices.py`.
- `service/template_apply.py`, `service/template_export.py`.

**Tests** (`python/open-scheduler/tests/`):
- `engine/test_grid_round_up.py` (new; table plus a property), `engine/test_utilization*.py` (peak).
- `service/test_handover.py`, `service/test_handover_in_use.py`, `service/test_overdue.py` (new).
- `api/test_handover_api.py`, `api/test_views_api.py` (new); `api/test_tenant_isolation.py`,
  `api/test_privacy_sweep.py`, `api/test_event_types.py`, `api/test_utilization.py`, `api/test_roles*.py`.
- `storage/test_upgrade_0016.py` (new); `test_docs.py`.

**TypeScript:**
- `js/core/src/i18n/en.json`, `de.json`: the codes and `ui.handover.*`, `ui.check_out`, `ui.return`, `ui.overdue*`,
  `ui.utilization_left`.
- `js/core/src/timeline/mapping.ts` (classes, tail rows), `controller.ts` (`checkOut`, `returnBooking`),
  `views/session.ts`, `views/list.ts` (handover text), `timeline/utilization.ts` (`left`), a `handover.ts` (new:
  `handoverState(booking, now)`).
- `js/elements/src/options.ts`, `calendar-options.ts`, `list-options.ts`, `os-timeline.ts`,
  `calendar/os-calendar.ts`, `os-list.ts`, `utilization.ts`,
  `views/booking-menu.ts`, `status.ts`, `form/os-booking-form.ts`, the CSS; their tests.
- `js/react/src/types.ts`, `index.ts`; a React test.
- `examples/fastapi/src/demo_host/seed.py` (a laptop pool of 5 with `handover: "staff"`, views `left`),
  `js/e2e/tests/handover.spec.ts` (new).
- `js/app-web/src/admin/booking-types.tsx`, `workspace-settings.tsx`, the roles texts, `pages/workspace.tsx`,
  `pages/booking.tsx`, `src/i18n/*.json`; their tests; `js/e2e/tests-app/handover.spec.ts` (new; English and German).

**Docs:** `docs/getting-started.md` ("Handover" under section 6, "View settings" under 16, the strip's `left`),
`docs/self-hosting.md` (the `bookings.overdue` schedule beside carry-over's), the spec's amendments, `docs/roadmap.md`.

## Review Focus

1. **Two handlers at once.** Two check-outs of one booking at the same moment on PostgreSQL: one succeeds, the other
   gets `handover.state` (or 412 with `If-Match`), never two history rows. Same for two returns, and for a return
   racing a cancel. Test in Task 3 with threads on both databases.
2. **Release at grid edges and zones.** A return exactly on a grid line, one second after it, in a DST change night
   (`Europe/Berlin` end of October), before the start, after the end, a `day` type in `Pacific/Auckland`: the end is
   right and never before start + one step. Table and property in Task 1, routes in Task 3.
3. **Overdue exactly once.** Two workers running the overdue job together, a booking whose end moves later and then
   passes again, a booking returned between the query and the update, 600 overdue bookings (two runs): each announced
   once per overdue spell. Tests in Task 4.
4. **Checked-out bookings and series.** An occurrence checked out a day early, then the series edited, cut and
   deleted: the occurrence stays as it is and the answer says so. Tests in Task 3.
5a. **A loan due long ago.** Due ten days ago, never returned: its tail shows in today's day and week views, the
   list's "Overdue" filter finds it, and the overdue job announced it once. Tests in Tasks 3–4 and 6.
5. **`views` from odd hosts.** A 4 KiB+1 `views`, unknown keys, `host` holding nested arrays, `group_by` naming a
   field that no longer exists, `utilization: left` in a workspace of people: refused or harmless, the element falls
   back without errors. Tests in Task 2 (API) and Task 6 (elements).

---

### Task 1: Ledger, rulings, and the engine: grid round-up, peak

**Files:** `engine/rules.py`, `engine/utilization.py`; tests `engine/test_grid_round_up.py` (new), the utilization
engine tests.

**Interfaces:**
- Produces: `round_up_to_grid(t: datetime, granularity: str, minute_step: int | None, tz: ZoneInfo) -> datetime`
  (aware UTC in, aware UTC out; `t` already on the grid → `t`); `measure(...)` buckets gain `peak: Decimal | None`.

- [ ] **Step 1:** Create the ledger (its first line names this plan) with decisions 0–35 (including 17a and 20a) as `Task 1: Ruling: …`
  lines, each with its cost if wrong.
- [ ] **Step 2: failing tests:** `test_grid_round_up.py`: each granularity; on the grid, one second after, one
  second before; `minute_step` 15 and 30; `day` and `half_day` across Berlin's October and March DST nights and in
  `Pacific/Auckland`; `any` unchanged. A Hypothesis property: the result is on the grid (`on_grid`), `≥ t`, and less
  than one step after `t` in wall-clock terms (a `day` step on a 25-hour day is that day). Utilization: two overlapping bookings of 1 and one of 2 on a capacity 5 → peak 3 in the
  overlapping cell, 2 elsewhere; bookings outside working time don't count; no working time → `None`; a booking blocking `everywhere` counts in `peak`. A Hypothesis property in
  `engine/test_utilization_properties.py`: `peak` equals a brute-force max over minutes, and the cell's average load
  never exceeds it.
- [ ] **Step 3:** run → FAIL.
- [ ] **Step 4:** implement.
- [ ] **Step 5:** tests and pyright → PASS. Snapshot and the ledger line.

### Task 2: Storage, the type's `handover`, the workspace's `views`

**Files:** `storage/models.py`, `0016_handover_and_views.py` (new), `schemas.py`, `service/booking_types.py`,
`service/workspaces.py`, `service/convert.py`, `service/template_apply.py`, `service/template_export.py`; tests
`api/test_views_api.py` (new), the booking types API tests, `storage/test_upgrade_0016.py` (new), the template tests.

**Interfaces:**
- Produces: the migration (booking type `handover` `server_default="none"`; the five booking columns and the partial index of
  decision 14; history `handover`; workspace `views` `server_default="{}"`);
  `WorkspaceViews`; `BookingTypeOut.handover`; `WorkspaceOut.views`.

- [ ] **Step 1: failing tests:** create/patch/read a type's `handover`, invalid values (422); `views` round trip,
  unknown key, wrong literal, 4 KiB + 1 (422 with the `value.invalid` codes the settings use), `host` kept as is,
  PATCH replaces; the timeline read carries `workspace.views`; template export and apply carry both; the upgrade test
  (0015 → 0016 → 0015 on both databases, existing rows read `none` and `{}`).
- [ ] **Step 2:** run → FAIL. **Step 3:** implement; `just gen-client`. **Step 4:** PASS, drift test green.
  Snapshot and the ledger line.

### Task 3: Check-out, return, release, and bookings in use

**Files:** `hooks.py`, `permissions.py`, `service/access.py`, `service/handover.py` (new), `service/__init__.py`,
`service/booking_status.py`, `service/bookings.py`, `service/series.py`, `service/timeline.py`,
`service/convert.py`, `service/events.py` (if needed), `schemas.py` (`EVENT_ACTIONS`, `HandoverIn`, `ReturnIn`,
`BookingOut`, `StatusChangeOut`), `api/routes/bookings.py`, core i18n; tests `service/test_handover.py`,
`service/test_handover_in_use.py`, `api/test_handover_api.py` (new), the isolation, privacy-sweep, event-types and
roles tests.

**Interfaces:**
- Consumes: Task 1's `round_up_to_grid`; Task 2's columns.
- Produces: `Session.handover.check_out(booking_id, *, comment=None, at=None, expected_version=None) -> BookingOut`
  and `.return_(booking_id, *, comment=None, at=None, release=False, expected_version=None) -> BookingOut`;
  `ensure_not_out(booking, change)`; `actions` with `check_out`/`return`.

- [ ] **Step 1: failing tests:**
  - states and refusals of decision 4, each code; `at` defaults, in the past, 2 minutes ahead (refused), before the
    check-out; `staff` needs the permission; `self` lets the booker without it and not a colleague; a host
    `authorize` refusing wins; the `approver` preset has it and an old role catches up through `/roles/presets`;
  - release: before the end (rounded up, usage rewritten so a day quota gives a day back), before the start (one
    step), after the end (ignored); exempt from a `min_duration` rule and from approval;
  - decision 11's refusals while out, each write path and `dry_run`; moving the end later works; a returned booking
    can be cancelled;
  - series: Review Focus 4;
  - history rows and `StatusChangeOut.handover`; events `booking.checked_out` and `.returned` with `before`/`after`;
    `actions` in the timeline read;
  - Review Focus 1 (threads, both databases), and a check-out racing a series write;
  - `handover.off` only on check-out (a loan stays returnable after the type is switched to `none`); decision 11's
    `needs_approval` refusal and an approver's extension; amount and `booked_for` changes refused while out;
  - `self` in a live op: a self-borrower's `actions` keep `return` after a live update (`live.py`); a pre-0016 event
    replays;
  - handover comments visible to a handler (decision 20a); `include=users` names the handlers;
  - the timeline read returns a loan due ten days ago (decision 17a) and `GET /v1/bookings?overdue=true` finds it;
  - isolation: another tenant's booking → 404 on both routes; privacy sweep probes both routes; busy-only reads
    without the handover details (decision 19).
- [ ] **Step 2:** run → FAIL. **Step 3:** implement; `just gen-client`. **Step 4:** PASS. Snapshot and the ledger
  line.

### Task 4: Overdue

**Files:** `service/overdue.py` (new), `service/__init__.py`, `service/convert.py` (`overdue`), `service/bookings.py`
(clearing `overdue_at`), `plugins/declarations.py`, `service/notices.py`, `notices/builtin.py`, `notices/texts.py`;
tests `service/test_overdue.py` (new), the notices and schedules tests.

**Interfaces:**
- Consumes: part C's `Schedule`, `CORE_SCHEDULES`, `jobs.KINDS`; Task 3's columns and events.
- Produces: `OVERDUE = "bookings.overdue"`, `tenants_with_overdue(engine) -> list[str]`, the `handlers` audience.

- [ ] **Step 1: failing tests:** reads' `overdue` around the end with a fake clock; a loan due ten days ago
  announced once; the schedule's tenants (two
  tenants, one with nothing due → not queued; existing job counts unchanged); one event per booking; Review Focus 3;
  recipients (creator, booked-for, a handler, not an ordinary member); notice texts in English and German;
  `POST /v1/schedules/bookings.overdue/run` works for a host's cron.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** PASS. Snapshot and the ledger line.

### Task 5: Peak in the utilization read

**Files:** `service/utilization.py`, `schemas.py`; tests `api/test_utilization.py`.

- [ ] **Step 1: failing test:** done-when 6's numbers: a resource "Laptops" of capacity 5 (units), two bookings of 1
  overlapping on one day → that day's `peak` 2; a day with none → 0; a non-working day → `None`. Tenant and
  visibility as the read already has them.
- [ ] **Step 2:** FAIL. **Step 3:** implement; `just gen-client`. **Step 4:** PASS. Snapshot and the ledger line.

### Task 6: TypeScript: core, elements, React, the demo

**Files:** as in File Structure; tests in `js/core/test`, `js/elements/test`, `js/react/test`;
`examples/fastapi/src/demo_host/seed.py`; `js/e2e/tests/handover.spec.ts` (new).

**Interfaces:**
- Consumes: the generated types (`BookingOut`'s handover fields, `WorkspaceViews`, `peak`).
- Produces: `handoverState(row, now): 'none'|'checked_out'|'returned'|'overdue'`;
  `TimelineController.checkOut(id, body?)`, `.returnBooking(id, body?)`; `os-*` attribute `utilization` as
  `off|percent|left`; the `views` defaults.

- [ ] **Step 1: failing tests:** core: classes and tail rows (tail from end to now, read-only, refreshed), list text,
  `utilizationText` for `left` ("3 of 5"; percent fallback for hours); controller sends both actions and applies the
  answer; elements: the menu items only with `actions`, the form's buttons and release checkbox, the list's column
  (only when a type has handover) and "Overdue" filter, the strip's `left`, the `utilization` attribute's parsing,
  `views` defaults with an attribute winning and a later read not overriding a user's pick (decision 21), Review
  Focus 5's element half; React's prop types.
- [ ] **Step 2:** FAIL. **Step 3:** implement; the demo seeds a laptop pool (capacity 5, `handover: "staff"`,
  `views.utilization: "left"`) with two overlapping loans and one overdue loan.
- [ ] **Step 4:** the demo e2e: Bob (with `booking.handover`) checks a loan out and returns it from the menu; the
  overdue loan shows its tail and the list's "Overdue" filter finds it; the strip shows "3 of 5" on the busy day.
- [ ] **Step 5:** `pnpm test`, `pnpm typecheck`, `pnpm lint`, `just e2e` → PASS. Snapshot and the ledger line.

### Task 7: The app, end to end, docs

**Files:** as in File Structure; `js/e2e/playwright.app.config.ts` (the German project's `testMatch`),
`js/e2e/tests-app/api.ts` (people if needed); docs.

- [ ] **Step 1: failing tests:** the type editor's select (sent only when changed); the "Views" section (keeps `host`,
  sends the whole object, clears a choice); the workspace page's start view from `views`, the URL winning; the booking
  page's state, buttons (only with `actions`), comment, release, history rows; the roles editor's text; i18n keys in
  both languages.
- [ ] **Step 2:** FAIL. **Step 3:** implement.
- [ ] **Step 4:** `js/e2e/tests-app/handover.spec.ts`, Chromium in English and once in German: Alice sets a type's
  handover to "By staff" and the workspace's utilization to "Units left"; Mia books a laptop; Alice checks it out on
  the booking page, Mia can't; a loan that ended an hour ago is checked out, the overdue schedule is run through the
  route, and the timeline shows the tail and the notifications page the notice; Alice returns it early with release.
- [ ] **Step 5:** docs: the guide's "Handover" (states, routes, `self`, `release`, refusals, overdue and its schedule)
  and "View settings" with runnable examples; the strip's `left`; the spec's amendments (decisions 0, 6's `own`, 8's
  floor and clamp, 11's `needs_approval`, 13, 17a, 19, 20a, 21's second read, 25's away, 26, 27's calendar); the roadmap's M8 row. `test_docs.py` gains part D's phrases.
- [ ] **Step 6:** the app's and docs' tests → PASS. Snapshot and the ledger line.

### Task 8: Whole-batch verification and review (no code of its own)

- [ ] `just lint`, `just test`, `just test-pg` (no timeout under 90 minutes), `just e2e`, `just e2e-ui-only`,
  `just e2e-app`; every result in the ledger.
- [ ] A Fable sub-agent reviews and tests the whole batch against this plan, the spec and the Review Focus. One fix
  pass for Critical and Important findings, each RED→GREEN, then the suites again. Minors ledgered as deferred.
- [ ] Commits as tony158 (`-s`, no co-author), `scan_push.py` read from a file, fast-forward push, the ledger backed
  up to `private/ledgers/`, memory updated.
