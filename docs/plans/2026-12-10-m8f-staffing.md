# M8 Part F: Staffing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Execution method chosen by the owner:** native (implemented in one session). A sub-agent on the Fable model
> reviews this plan before it is committed. After the last task, another reviews and tests the whole batch
> thoroughly, **before anything is committed**. The findings are fixed, and only then is the batch committed to `main`
> and pushed.

**Goal:** The sixth part of M8 (spec §7). Part F adds:

- **tentative bookings**: a booking's `tentative` flag, allowed by its type's `tentative`, counted like any active
  booking, drawn hatched, `STATUS:TENTATIVE` in feeds, a CSV column, and its own lighter share in utilization;
- **categories**: a booking type's `category`, which groups types in the filter panel;
- **archived types**: a booking type's `archived`, refused for new bookings and hidden from the form and the filter;
- **projects**: the app's "Budget" on a booking type, a shortcut to an hour budget quota (spec §7.3);
- the screens for all of it in the elements and the app, and done-when 8.

**Architecture:**

- **Three type columns, a booking column and a series column** (migration 0018): `os_booking_type.tentative` (bool,
  false), `.category` (nullable, at most 100 characters), `.archived` (bool, false); `os_booking.tentative` and
  `os_booking_series.tentative` (bool, false). No new table, no new route.
- **Tentative is a flag, not a status** (spec decision 5). The approval status, the capacity check, quotas and
  utilization treat a tentative booking like any other. The flag is read by the `tentative` check on a write, by the
  read outputs (`BookingOut`, ICS, CSV, utilization's `tentative` share) and by the elements' drawing and filter;
  the approval logic never reads it (its change tests are allow-lists of other fields).
- **Archived is a refusal on the way in**: creating a booking or a series of an archived type, or moving a booking
  to one, is refused with `booking_type.archived`. Everything already stored stays as it is: reads, edits that keep
  the type, quotas, exports.
- **The elements** draw `os-tentative` from the shared event classes (`core/timeline/mapping.ts`), so the timeline
  and the calendar get it at once; the list gets a row class. The filter panel groups type boxes by category and
  offers "Hide tentative" and "Show archived types". The form shows a "Tentative" switch when the type allows it and
  leaves archived types out of its picker.
- **The utilization engine** keeps a tentative share beside `booked`, which the strip draws as a lighter band.

**Tech Stack:**
- Python 3.13: FastAPI, SQLAlchemy 2, Alembic, Pydantic 2, pytest with Hypothesis, on SQLite and PostgreSQL; ruff;
  pyright strict.
- TypeScript 5.9 strict: `@open-scheduler/core`, `elements` (Vitest, happy-dom), `react`; the app's web (React 19,
  Vitest); Playwright 1.65.2; Biome 2.6.9.
- No new dependency.

**Spec:** `docs/specs/2026-12-08-m8-templates.md`. The parts that bind this plan:
- §1.3 (part F's row), §1.4 done-when 8, §7.1–§7.3, §9, §10 (`tentative`, `category`, `archived`, the utilization
  cells' `tentative`), §11 (part F), §12, §14 decisions 4 and 5;
- `docs/specs/2026-12-02-m2-rules-engine.md` §5 (statuses and what a change is), §6.1 (quotas, `on_exceed`), §7
  (series), §15;
- `docs/specs/2026-12-03-m4-plugins-data-out.md` (ICS and CSV, templates' text keys);
- `docs/specs/2026-12-05-m5-ui-depth.md` (the filter panel, the form, the list, the calendar, the utilization strip).

## Global Constraints

- **Library first** (CLAUDE.md §4.1). Tentative, categories and archiving are the library's; the app adds the type
  editor's fields, the "Budget" shortcut and the booking page's badge.
- **Tenant isolation:** no new route; every changed query stays the tenant's. The existing isolation tests cover the
  changed routes.
- **Stable error codes** (M1 spec §5.6). New codes, with messages in **core's** message files (ICU, German formal
  "Sie") and in `js/core/test/i18n.test.ts`'s list, added by the task that introduces them:
  `booking.tentative_off` and `booking_type.archived` (Task 2).
- **OpenAPI is the contract.** Every new field has a description; `just gen-client` regenerates `openapi.json` and the
  TS clients; `test_openapi_drift` passes.
- **Every test runs on SQLite and PostgreSQL** (`just test`, `just test-pg`).
- **Code style:** pyright strict and ruff clean; Biome and strict TypeScript.
- **No commit and no push** until the Fable review of the whole batch and its fix pass.
- **M8 part E exactly without the new settings.** A type with `tentative: false`, no `category` and `archived: false`
  (every existing type, by the migration's defaults) behaves as today; every existing test stays green unchanged,
  except where a decision says otherwise, with a ruling.
- **Busy/free stays busy/free.** `tentative` is a detail: busy blocks and private rows carry none of it (decision 6).

## Decisions made while planning (ledgered as rulings in Task 1)

### Tentative

1. **Fields.** `BookingTypeIn.tentative: bool = False` ("bookings of this type may be saved as tentative"),
   `.archived: bool = False` (so a template can ship and export one), `.category: Category | None = None`;
   `BookingTypePatch` the same as `bool | None = None` / `Category | None = None` (`tentative` and `archived` join
   `_refuse_null`; `category` doesn't: null clears it); `BookingTypeOut` with defaults (`False`, `None`, `False`), as
   `events.py:9-11` requires of added output properties, so the generated TS keeps them optional.
   `BookingIn/Draft.tentative: bool = False`, `BookingPatch.tentative: bool | None = None` (joins `_refuse_null`),
   `BookingOut.tentative: bool = False`; `SeriesIn.tentative: bool = False`, `SeriesPatch.tentative: bool | None =
   None`, `SeriesOut.tentative: bool = False`. `steps.Plan` gains `tentative`, written by `insert` and by `apply`'s
   `new` dict (so a change bumps `version`); the series row by `_insert` and `_write_template`. Events logged before
   0018 still replay (`service/live.py`; a test as part D's `test_handover.py:557`).
2. **The check** (`booking_steps.tentative_issues(plan, stored)`, a function of its own, since `business_issues`
   sees only the plan): `tentative: true` on a booking whose type says `tentative: false` → 422
   `booking.tentative_off` at `("tentative",)`, **only when the flag or the type differs from what's stored**
   (`stored` is None on create: always checked). "Differs" compares values, so a client sending the whole booking
   back unchanged is never refused. A type later switched to `tentative: false` keeps its tentative bookings as they
   are (like archiving: what's stored stays); clearing the flag is always allowed.
3. **A tentative-only change is not a change for approval.** `bookings.update`'s `changed` (which decides
   `updated_status`) and the approval-stage restart's `moved` leave `tentative` out, so flipping it keeps the
   status and the stage, and needs no approval by itself (spec §7.1). It still bumps `version` and emits
   `booking.updated` with `changed: ["tentative"]` (`events.changes` diffs `BookingOut`). "History" in spec §7.1 is
   that event: the status history records approval steps and handovers only, as for any other field change
   (**spec amendment**, wording). It's allowed while a loan is out (part D's guard doesn't list it).
4. **It counts.** Capacity, conflicts, quotas and utilization treat it as active (no code change; tests prove it).
5. **ICS:** `STATUS:TENTATIVE` when `status == "requested"` or `tentative` (`data_out/ics_fetch.py`). **CSV:** a
   `tentative` column **at the end** of `BOOKING_KEYS` (so positional consumers keep their columns), titled
   "Tentative"/"Vorläufig", the format's booleans; `data_out/test_csv_bookings.py`'s three header lists gain it
   (ruling). Notices: flipping tentative to firm notifies no one (it isn't an approval step); the guide says so.
6. **Busy/free.** Busy blocks and private rows carry no `tentative` (they're drawn as busy, not hatched); the
   utilization read's `tentative` share is load, like `booked`, which other workspaces already see (decision 9).
7. **Series.** `SeriesIn.tentative` is checked once against the type; occurrences copy it. A template edit whose
   `tentative` differs from the stored template is checked against the series' type and rewrites the future
   occurrences' flag without touching their statuses (`_occurrence_plan`'s `changed` leaves it out), like decision
   3; an occurrence with a type of its own that doesn't allow tentative keeps `false` (it's skipped, not refused).
   A schedule change (`_reschedule` → `_insert`) makes new occurrences, so it's checked like a create: refused for
   an archived type (decision 8a) and for a tentative template whose type no longer allows it. `SeriesPatch` has no
   type, so a series never changes type.

### Categories and archiving

8. **`category`**: `str | None`, trimmed, 1–100 characters, empty → null (`Category` annotated type);
   `BookingTypePatch.category` may be null (clears it), so it stays out of `_refuse_null`. Templates translate it
   (`TEXT_KEYS` gains `"category"`).
8a. **`archived`**: `bool`, set through `PATCH /v1/booking-types/{id}` by `workspace.admin` (the existing check).
   Creating a booking or a series with an archived type, or an update that **changes** a booking's type to one,
   → 422 `booking_type.archived` at `("booking_type_id",)`. Edits that keep an archived type are allowed (a past
   booking's description, a late return's end). Dry runs refuse the same way. **Templates:** a sample booking of an
   archived type (or a tentative sample whose type doesn't allow it) fails the apply with 422 at the sample, as any
   other invalid sample does today (`template_apply.py:427-436` leaves out only rule and conflict refusals). Cost if
   wrong: a template author can't ship samples of an archived project; part G's templates don't. The timeline,
   calendar and list reads still carry archived types (their bookings need them).

### Utilization

9. **`UtilizationValueOut.tentative: Number = 0`**: the part of `booked` that tentative bookings use, as a share of
   capacity like `booked` (so `0 ≤ tentative ≤ booked`). `engine/utilization.Load` gains `tentative: bool = False`
   (last, with a default: tests build it positionally), `Measure` gains `tentative`, and `measure` adds a tentative
   booking's share to both. `peak` is unchanged (tentative units count). Away-blocks are never tentative.
   **Privacy** (busy/free stays busy/free): only bookings **of the workspace being read, of a type that isn't
   private** count as tentative; everything else counts in `booked` as firm load, so the share says nothing about
   other workspaces' or private bookings. Cost if wrong: a person's tentative load in another project's workspace
   looks firm in this one. The privacy sweep's key set gains `tentative` with that rule asserted.
   Core's `groupUtilization` sums it (always present, like `booked`); the strip's cell, a flat div today, gets a
   bottom band of `tentative ÷ booked` of its height in a lighter tint (in `left` mode too), only when the share is
   above 0, and the hover adds "of which tentative: N %" (`ui.utilization.tentative`). **Pinned tests updated**
   (ruling): `api/test_utilization.py`'s whole-cell dicts, `api/test_privacy_sweep.py`'s cell keys,
   `js/core/test/utilization.test.ts`'s `groupUtilization` results.

### The elements

10. **Drawing.** `mapping.ts`'s `classes()` adds `os-tentative`; timeline and calendar CSS hatch it with stripes
    the other way from `os-pending` and a dashed border, so "requested and tentative" shows both (a combined
    `.os-pending.os-tentative` selector layers both gradients; the calendar's `os-overdue` likewise). The list's row
    gets `os-tentative` and a "Tentative" marker beside the status icon. The tooltip's `markerLines` add
    "Tentative" (`ui.tentative`) after the status line.
11. **The form.** A "Tentative" checkbox (`osf-tentative`, like "Confirm now") shown when the chosen type's
    `tentative` is true **or the draft is tentative** (so a booking whose type was switched off can be cleared);
    switching to a type without it clears the flag; `Draft.tentative`, `Template`, `storedDraft`, `rebaseDraft`,
    `createInput` and `changedPatch` carry it. The type picker leaves archived types out, except the booking's own
    stored type when editing (shown, marked "(archived)").
11a. **Defaults never pick an archived type** (plan review C2): `newDraft`, the timeline's drawn bar
    (`#markDrawn`) and an `init.bookingTypeId` naming an archived type all take the first type that isn't archived.
    When every type of the workspace is archived, drawing on the timeline creates nothing and the form shows "No
    booking type takes new bookings here." (`ui.form.noOpenType`) instead of its fields.
12. **The filter.** `Filter.hideTentative?: boolean` ("Hide tentative"), in `filterParts` and `active` (so it
    works alone), compiled in `bookingShown` and `listMatcher`; `cleanFilter` keeps it only when true. The carriers
    gain `tentative`: `FilterBooking`, `FilterEntry`, `EventRow`, and the three feeders (`os-timeline.ts`
    `#filterBooking`, `os-calendar.ts` `#shows`, `os-list.ts`). Other workspaces' inert bars aren't filtered today and
    stay so. The panel groups the type boxes under category headings (`<fieldset>` per category, sorted by the
    locale's collation, "Other" last) when at least one type has a category, and flat as today otherwise. Archived
    types aren't offered unless "Show archived types" is ticked (a panel setting, not part of `Filter`), or the
    filter already names them. **Types not offered count as ticked** (plan review C1): `bookingTypes` is a
    whitelist, so whenever the panel emits it, it appends the ids of the types it didn't offer, and `sync()` compares
    only the offered boxes. Unticking a visible type never hides an archived type's bookings.
13. **The legend** (spec §7.2) **is the filter panel's type list**, which already shows each type's color: no
    separate legend element (**spec amendment**). Cost if wrong: a legend element later.
14. **React** needs nothing new (`filter` passes through). **The demo's** Projects "Allocation" allows tentative
    and gets a category; **an existing** sample allocation is flipped to tentative (none added, so the seed's counts
    and the utilization e2e stay); no budget quota in the demo (it would add a "Uses … of Budget" line to every
    Projects form check). The e2e specs to recheck: `form-timeline`, `plugins`, `react`, `text-checks`,
    `utilization`, `filter-group`.

### The app

15. **The type editor**: "May be tentative" checkbox, "Category" text input (with a `<datalist>` of the workspace's
    categories), "Archived" checkbox with a note ("No new bookings; existing ones stay"). Each is sent only when
    changed. The types list shows the category and an "Archived" badge, archived types last.
16. **"Budget"** (spec §7.3) on a booking type's page: an hours input and Save. It reads the workspace's quotas page
    by page (`GET /v1/quotas`, 100 a page, until done) and takes the **oldest** with `booking_type_ids == [this
    type]`, `per: "workspace"`, `unit: "working_hours"`, `weight: "share"`, `period: "none"`; when more than one
    matches, it says so and links to Quotas. Save patches its `allowance`, or creates it (`name` "Budget: {type}"
    cut to 200 characters, `on_exceed: "warn"`). An empty input disables Save; "Remove budget" deletes the quota
    (after a confirm). With a budget, it shows "Booked X h of Y h, Z h left" from the quota's balances read for the
    workspace (X is the balance's `used` plus `requested`, Y its total with grants), and links to the quota's own
    page for anything else. Only shown to those who may administer the workspace (the page already is).
17. **The booking page** shows a "Tentative" badge beside the status.

## File Structure

- `python/open-scheduler/src/open_scheduler/storage/migrations/versions/0018_staffing.py` (new); `storage/models.py`.
- `schemas.py` (the fields, `Category`, `UtilizationValueOut.tentative`).
- `service/booking_types.py`, `service/bookings.py`, `service/booking_steps.py`, `service/series.py`,
  `service/convert.py`, `service/utilization.py`, `engine/utilization.py`.
- `data_out/ics_fetch.py`, `data_out/csv_exports.py`, `data_out/csv_texts.py`; `templates/document.py`.
- `js/core/src/timeline/mapping.ts`, `timeline/filter.ts`, `timeline/utilization.ts`, `views/list.ts`,
  `form/draft.ts`, `i18n/en.json`, `i18n/de.json`.
- `js/elements/src/filter-panel.ts`, `bar.ts`, `views/booking-tooltip.ts`, `utilization.ts`, `os-list.ts`,
  `os-timeline.ts`, `calendar/os-calendar.ts`, `form/os-booking-form.ts`, `form/model.ts`, `styles.css`,
  `calendar/calendar.css`.
- `js/app-web/src/admin/booking-types.tsx`, `admin/budget.tsx` (new), `pages/booking.tsx`, `i18n/*.json`, styles.
- `examples/fastapi/src/demo_host/seed.py` and its tests.
- `js/e2e/tests-app/staffing.spec.ts` (new), `js/e2e/tests/staffing.spec.ts` (new: the demo's calendar and
  timeline), `js/e2e/playwright.app.config.ts` (the German project's `testMatch`).
- Docs: `docs/getting-started.md`, the spec's amendments, `docs/roadmap.md`, `README.md`.

## Review Focus

1. **The flag across type changes.** A tentative booking moved to a type without `tentative` (refused unless the
   same patch clears it), a type switched to `tentative: false` with tentative bookings (they stay, an unrelated edit
   of one isn't refused, and the form can clear the flag), a whole booking sent back unchanged, a series rescheduled
   after its type disallowed tentative, an occurrence with its own type under a template set to tentative. Tests in
   Tasks 2 and 5.
2. **Tentative-only changes stay out of approval.** A confirmed booking of a type that needs approval, edited only
   in `tentative` by someone who may not confirm: still confirmed, same stage, `booking.updated` with
   `changed == ["tentative"]`; while checked out; in a series. Tests in Task 2.
3. **Archived and what's stored.** A booking of an archived type: read, exported, counted in its quota, its
   description edited and its end moved; a new one, a series, a series' reschedule, a dry run, a template sample and
   a type change to it refused; the oldest type archived and a new booking drawn on the timeline (it takes the next
   open type); every type archived. Tests in Tasks 2, 4 and 5.
4. **Utilization's share.** `0 ≤ tentative ≤ booked` in every cell, with away blocks, `blocks: everywhere`, partial
   days, group rows summing children; a Hypothesis property. Tests in Tasks 3 and 4.
5. **The filter panel with odd categories.** No category anywhere (flat as today), one type with a category, the
   same category in two cases ("Acme"/"acme": two groups, as typed), a 100-character category, an archived type
   named by a saved `filter`, "Hide tentative" alone and with "Only mine", and unticking a visible type while an
   archived type's bookings stay shown. Tests in Tasks 4 and 5.

---

### Task 1: Ledger, rulings, storage and the type's fields

**Files:** the migration, `models.py`, `schemas.py`, `service/booking_types.py`, `service/convert.py`,
`templates/document.py`; tests `storage/test_upgrade_0018.py` (new), `api/test_booking_types*.py`,
`service/test_booking_types*.py`, the template round-trip tests.

**Interfaces:**
- Produces: `BookingTypeOut.tentative: bool`, `.category: str | None`, `.archived: bool`; `BookingOut.tentative`,
  `SeriesOut.tentative`; `Category` in `schemas.py`.

- [ ] **Step 1:** Create the ledger (its first line names this plan) with decisions 1–17 (including 8a and 11a) and the plan review's fixes as `Task 1: Ruling: …`
  lines, each with its cost if wrong.
- [ ] **Step 2: failing tests:** the upgrade from 0017 keeps every row and defaults the new columns (on both
  databases; downgrade drops them); a type created and patched with `tentative`, `category` (trimmed, empty → null,
  101 characters → 422, null clears it) and `archived`; the out model carries them; a workspace's template export
  includes them only when not default and applies back; `category` is a translatable text key.
- [ ] **Step 3:** run → FAIL. **Step 4:** implement, `just gen-client`. **Step 5:** tests (with
  `test_openapi_drift`) and pyright → PASS; the ledger line.

### Task 2: Tentative and archived on bookings and series

**Files:** `service/bookings.py`, `service/booking_steps.py`, `service/series.py`, `service/convert.py`,
`schemas.py`; tests `service/test_tentative.py` (new), `service/test_archived_types.py` (new),
`api/test_bookings*.py`, the series tests.

**Interfaces:**
- Consumes: Task 1's columns and fields.
- Produces: the error codes `booking.tentative_off`, `booking_type.archived` (core's messages, the i18n test's list).

- [ ] **Step 1: failing tests:** decision 2's refusals and allowances, every Review Focus 1–3 case; capacity,
  conflicts and a quota count a tentative booking (decision 4); dry runs; a series created tentative and its
  template edited to not tentative (occurrences follow, statuses kept), its reschedule (decision 7); busy blocks and
  private rows without `tentative`; `booking.updated`'s `changed`; an event logged before 0018 replays; a template
  with a tentative sample applies, one with a sample of an archived type fails at the sample (decision 8a).
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS, plus `just gen-client`; the ledger line.

### Task 3: Data out and utilization

**Files:** `data_out/ics_fetch.py`, `data_out/csv_exports.py`, `data_out/csv_texts.py`, `engine/utilization.py`,
`service/utilization.py`, `schemas.py`; tests for ICS, CSV, the engine's utilization (with its property test) and
the utilization route.

- [ ] **Step 1: failing tests:** a tentative confirmed booking is `STATUS:TENTATIVE` in a feed, a confirmed one
  `CONFIRMED`, a requested one `TENTATIVE` as before; the CSV's column in English and German, booleans as the format
  writes them; utilization: one tentative and one firm booking on a resource → `booked` both, `tentative` one;
  Review Focus 4's cases and the property `0 ≤ tentative ≤ booked`.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS, `just gen-client`; the ledger line.

### Task 4: TypeScript core, the strip, the demo

**Files:** `js/core` (mapping, filter, utilization, list, draft, i18n), `js/elements/src/utilization.ts` and its
CSS, `examples/fastapi/src/demo_host/seed.py`; tests in `js/core/test`, `js/elements/test/utilization*.test.ts`,
`examples/fastapi/tests/test_seed.py`.

- [ ] **Step 1: failing tests:** `classes()` gives `os-tentative`; `bookingRows` and list rows carry `tentative`;
  `compileFilter` and `listMatcher` hide tentative bookings with `hideTentative`, alone and with `mine`;
  `cleanFilter` drops `hideTentative: false`; `groupUtilization` sums `tentative`; the strip's HTML has the
  tentative band and hover text only above 0; `createInput`/`changedPatch` send `tentative` (only when changed for a
  patch); `switchType` clears it for a type without; `newDraft` skips archived types (decision 11a); the list rows'
  and `bar.ts` markers; i18n keys in both languages. The demo: Projects' "Allocation" allows
  tentative, has a category, one sample allocation is tentative, and a 400-hour budget quota exists.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS; the ledger line.

### Task 5: The elements: drawing, tooltip, list, form, filter panel

**Files:** as in File Structure; tests `js/elements/test/filter-panel*.test.ts`, `form*.test.ts`,
`booking-tooltip*.test.ts`, `bar.test.ts` (Vitest has no Bryntum widget: the timeline, calendar and list are proven
in core's mapping and list tests and in the e2e).

- [ ] **Step 1: failing tests:** decision 10's classes on the timeline's and calendar's bars and the list's row and
  marker; the tooltip's "Tentative"; decision 11's switch (shown only for a type that allows it, cleared on a type
  switch, sent on save) and the picker without archived types (the stored one kept when editing); decision 12's
  panel with every Review Focus 5 case; `en-XA` covers the new texts.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS; `js/e2e/tests/staffing.spec.ts` on the demo: the
  tentative allocation is hatched on the Projects timeline, in the calendar and in the list; the tooltip says
  "Tentative"; the form's switch saves it firm; "Hide tentative" hides it; category headings in the filter panel;
  the specs of decision 14 still pass; the ledger line.

### Task 6: The app, end to end, docs

**Files:** as in File Structure; docs.

- [ ] **Step 1: failing tests:** the type editor's three fields (sent only when changed), the list's category and
  badge; "Budget" (finds the matching quota, patches its allowance, or creates one with decision 16's shape; shows
  used and left; hidden without a match until saved); the booking page's badge; i18n keys in both languages.
- [ ] **Step 2:** FAIL. **Step 3:** implement.
- [ ] **Step 4:** `js/e2e/tests-app/staffing.spec.ts`, Chromium in English and once in German (done-when 8): Alice
  makes a project type with a category, "May be tentative" and a 100-hour budget; Mia books it as tentative on the
  workspace's timeline; the bar is hatched, the calendar view hatches it, the utilization strip shows its lighter
  band, and a calendar feed made through the API says `STATUS:TENTATIVE`; Alice archives the type; it's gone from
  the form's picker and the filter panel, and the booking still shows.
- [ ] **Step 5:** docs: the guide's "Tentative bookings, categories and archived types" with a runnable example
  (`test_docs.py`'s count and phrases), and "Projects" (types as projects, the budget quota, a "project lead" role);
  the spec's amendments (decisions 3's wording, 13); the roadmap's M8 row; the README's status.
- [ ] **Step 6:** the app's and docs' tests → PASS; the ledger line.

### Task 7: Whole-batch verification and review (no code of its own)

- [ ] `just lint`, `just test`, `just test-pg` (no timeout under 120 minutes, run alone), `just e2e`,
  `just e2e-ui-only`, `just e2e-app`; every result in the ledger.
- [ ] A Fable sub-agent reviews and tests the whole batch against this plan, the spec and the Review Focus. One fix
  pass for Critical and Important findings, each RED→GREEN, then the suites again. Minors ledgered as deferred.
- [ ] Commit as tony158 (`-s`, no co-author), `scan_push.py` read from a file, fast-forward push, the ledger backed
  up to `private/ledgers/`, memory updated.
