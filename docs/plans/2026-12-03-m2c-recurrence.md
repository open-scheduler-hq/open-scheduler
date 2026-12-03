# M2 Part C: Recurrence Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Execution method chosen by the owner:** native (implemented in one session). Then a sub-agent on the Fable model
> reviews and tests the whole batch thoroughly, **before anything is committed**. The findings are fixed, and only then
> is the batch committed to `main` and pushed.

**Goal:** Part C of M2: series of bookings that the server expands into ordinary bookings (spec §7), and their
occurrences on the timeline (§10.6).

**Architecture:**

- **Engine:** `engine/recurrence.py` parses the allowed subset of an RFC 5545 `RRULE` and expands it by its own
  bounded walk over the rule's periods on local date-times (checked against `dateutil.rrule` in the tests), turning
  each occurrence into UTC by §2.3. Pure functions, no database.
- **Storage:** migration 0004 adds `os_booking_series` (a main entity), `os_booking_series_resource`, and
  `series_id` and `recurrence_id` on bookings.
- **Service:** a new `Series` service. The booking service's write steps are split into session-level steps, so a
  series runs every occurrence's checks in one transaction, in date order, with the earlier occurrences already
  counting. Single-occurrence cancels and deletes add the occurrence to the series' `excluded`.
- **API:** `/v1/series` and its actions; a 409 `series.rejected` problem lists the rejected occurrences.
- **TypeScript:** occurrences carry `seriesId`; `<os-timeline>` draws a repeat marker and names the series in the
  tooltip. Dragging an occurrence already changes that occurrence only.

**Tech Stack:** as part A. New: `python-dateutil` joins the dev group, for the tests that check the engine against
`dateutil.rrule` (the library itself doesn't use it; see the ledger's Task 1 ruling).

**Spec:** [`docs/specs/2026-12-02-m2-rules-engine.md`](../specs/2026-12-02-m2-rules-engine.md), and the sections of it
that apply to part C:

- §1.4 (done-when 7), §7, §8.3 (the series row), §9 (part C rows), §10.6 (occurrences);
- §11, §12 and §13 (the part C items).

M1's spec and plan, and the plans of parts A and B, stay binding wherever this plan is silent.

## Global Constraints

- Everything in part B's Global Constraints still holds.
- **Rules (§7.2):**
  - allowed parts: `FREQ` (`DAILY`, `WEEKLY`, `MONTHLY`, `YEARLY`), `INTERVAL` (1–999), exactly one of `COUNT`
    (≥ 1) and `UNTIL` (`YYYYMMDD`, included, a local date in the series' zone), `BYDAY`, `BYMONTHDAY`, `BYMONTH`,
    `BYSETPOS`, `WKST`;
  - names and values are case-insensitive (RFC 5545 §3.1) and stored in upper case; no `RRULE:` prefix, no spaces;
  - RFC 5545's restrictions apply: ordinals in `BYDAY` (±1–53) only with `MONTHLY` or `YEARLY`; no `BYMONTHDAY` with
    `WEEKLY`; `BYSETPOS` only with another `BY` part;
  - anything else, a part twice, a line break: 422 `series.invalid_rule` at `("rule",)`, params `reason` (`syntax`,
    `unknown_part`, `duplicate_part`, `missing_part`, `invalid_value`, `not_allowed`) and `part`;
  - at most 500 occurrences, the last starting within 3 years (`P3Y` in the series' zone) of the first:
    `series.too_long`; none: `series.empty`.
- **Expansion (§7.2):** local date-times without a zone, from the first occurrence's local start, then UTC by §2.3
  (gap → forward, repeated → first). End = local start + the template's local length; where a DST gap would put it at
  or before the start, the template's elapsed length. `recurrence_id` = the occurrence's start as the rule produced
  it.
- **Series fields:** a booking's (`booking_type_id`, `start`, `end`, `resources`, `fields`, `description`,
  `metadata`, `external_id`, `status`) plus `rule` (1–500 characters), `time_zone` (default: the workspace's) and
  `on_conflict` (`fail` default, or `skip`; a request option, never stored).
- **Lock order:** workspace rows → **the series row** → booking rows (by id) → quota rows (by id) → resource rows (by
  id). A single-occurrence cancel or delete locks the series row before the booking's.
- **New codes:** 409 `series.rejected` (with `occurrences`); 422 items `series.invalid_rule`, `series.too_long`,
  `series.empty`; each with English and German messages.
- **Deletes (§9):** a workspace deletes its series; a booking type a series uses is `booking_type.in_use`; a resource
  in a series' template is `resource.in_use`.
- **Tests:** every new route is in the tenant-isolation test. Every new endpoint runs on SQLite and PostgreSQL.
- **Commits:** nothing of this batch is committed before the Fable review and its fixes (owner's rule). "Save
  progress" means a snapshot of `git diff` and the new files into the plan's workspace. After the review: one
  commit per task (rebuilt from the snapshots) plus one for the review's fixes, `git commit -s` as
  `tony158 <4982505+tony158@users.noreply.github.com>`, no co-author trailer, straight to `main`, then push.

## Review Focus

1. **Time:** a weekly 09:00 series keeps 09:00 local across both DST changes; an occurrence at 02:30 on the
   spring-forward day moves forward; an end that a gap puts at or before the start keeps the elapsed length; `UNTIL`
   is a local date in the series' zone; a series in another zone than its workspace still gets day-type checks in the
   workspace's zone. Pinned in Tasks 1 and 3.
2. **Fail and skip:** earlier occurrences count for later ones (capacity, overlap, quotas); `fail` saves nothing at
   all (no series row, booking, usage or history); `skip` saves the rest, lists the skipped ones and puts them in
   `excluded`; all rejected is 409 in both modes. Pinned in Task 3.
3. **Changing a series:** a template change leaves started and closed occurrences alone, and with `fail` one rejection
   changes nothing; a schedule change keeps started occurrences, leaves closed future ones with the old series,
   deletes the active future ones and creates the new series, with a COUNT rule keeping only what remained; ending a
   series keeps started occurrences as plain bookings; single cancels and deletes land in `excluded`. Pinned in Task 4.
4. **Permissions:** every occurrence a write touches is authorized with the booking action; one refusal is 403 and
   nothing changes, in both modes; series actions are all or nothing; a series write with no occurrence to touch is
   still guarded through its template. Pinned in Tasks 3 and 4.
5. **Concurrency (PostgreSQL):** a series and a single booking racing for one slot: exactly one gets it; a
   single-occurrence cancel racing a template change: both finish or one gets 409/412, with no deadlock. Pinned in
   Task 4.

---

## File structure

```
python/open-scheduler/
  src/open_scheduler/
    engine/recurrence.py               RecurrenceRule, RuleError, parse_rule, Occurrence, expand, limits
    storage/models.py                  BookingSeries, BookingSeriesResource; Booking.series_id/recurrence_id
    storage/migrations/versions/0004_series.py;  storage/db.py (lock_series)
    schemas.py                         SeriesIn, SeriesPatch, SeriesOut, SeriesWrite, OccurrenceProblem,
                                       RejectedOccurrence; BookingOut.series_id/recurrence_id
    errors.py                          SeriesRejected (409, `occurrences`)
    service/bookings.py                session-level steps shared with series; series lock on single cancel/delete;
                                       the list's `series_id` filter
    service/series.py (new)            Series: list, get, create, update (template or schedule), delete, actions
    service/{convert,workspaces,booking_types,resources,__init__,context}.py
    api/routes/series.py (new); api/routes/bookings.py (series_id filter); api/problems.py (`occurrences`); api/app.py
python/pyproject.toml                  python-dateutil (dev)
js/core/src/timeline/mapping.ts        seriesId, os-occurrence;  js/core/src/i18n/{en,de}.json
js/elements/src/{os-timeline.ts,styles.css}   repeat marker and tooltip line
examples/fastapi/src/demo_host/seed.py   a weekly microscope series
js/e2e/tests/series.spec.ts (new)    docs/getting-started.md, docs/roadmap.md, docs/specs (M1 notes)
```

---

### Task 1: Engine — the rule and its occurrences

**Files:**
- Source: `engine/recurrence.py` (new), `engine/__init__.py` (exports if the engine exports its modules' names).
- Dependencies: `python-dateutil>=2.9` in the dev group of `python/pyproject.toml`; `uv lock` in `python/`.
- Tests: `tests/engine/test_recurrence_examples.py` (new), `tests/engine/test_recurrence_properties.py` (new).

**Produces:**
```python
class Frequency(StrEnum): DAILY = "DAILY"; WEEKLY = "WEEKLY"; MONTHLY = "MONTHLY"; YEARLY = "YEARLY"
MAX_OCCURRENCES = 500
MAX_SPAN_YEARS = 3
@dataclass(frozen=True, slots=True)
class RecurrenceRule:
    freq: Frequency
    interval: int = 1
    count: int | None = None
    until: date | None = None
    by_day: tuple[tuple[int | None, int], ...] = ()      # (ordinal or None, weekday 0=MO … 6=SU)
    by_month_day: tuple[int, ...] = ()
    by_month: tuple[int, ...] = ()
    by_set_pos: tuple[int, ...] = ()
    week_start: int = 0
    @property
    def text(self) -> str                                 # canonical: FREQ first, then the parts in RFC order
class RuleError(ValueError):                              # .reason, .part
def parse_rule(text: str) -> RecurrenceRule
@dataclass(frozen=True, slots=True)
class Occurrence: recurrence_id: datetime; start: datetime; end: datetime    # UTC
class SeriesTooLong(ValueError)
class SeriesEmpty(ValueError)
def expand(rule: RecurrenceRule, start: datetime, end: datetime, tz: ZoneInfo) -> list[Occurrence]
```

**Rules:**
- `parse_rule` splits on `;` and `=`; empty parts, a missing `=`, a part twice, unknown names, values outside the
  ranges above, a line break or any space raise `RuleError(reason, part)`. `COUNT` above 500 parses (the expansion
  says `series.too_long`); `COUNT=0` is `invalid_value`. `UNTIL` is exactly 8 digits forming a real date.
- `expand`:
  - `start`/`end` are the template; their local wall-clock times in `tz` set the pattern. The first occurrence is the
    first the rule gives at or after `start`'s local time.
  - The search for the first occurrence is bounded by `start` + 3 years (local); none: `SeriesEmpty`. The rest are
    bounded by the first occurrence + 3 years and by `UNTIL` (its whole local date); `COUNT` is counted by us over
    that bounded iteration, so an impossible rule never loops to year 9999.
  - More than 500, or a `COUNT` whose last occurrence lies past the 3-year bound: `SeriesTooLong`.
  - Each occurrence: `start = to_utc(local, tz)`; `end = to_utc(local + local_length, tz)`, or `start + elapsed`
    when that is not after `start`; `recurrence_id = start`.

- [ ] Write `test_recurrence_examples.py`: parsing (each allowed part; case-insensitive input and canonical `text`;
  each refusal with its reason and part: `RRULE:` prefix, `BYHOUR`, `FREQ=HOURLY`, `COUNT` and `UNTIL` together or
  neither, a part twice, `BYDAY=1MO` with `WEEKLY`, `BYMONTHDAY` with `WEEKLY`, `BYSETPOS` alone, `UNTIL=20270230`,
  `INTERVAL=0`, a trailing `;`, a line break); expansion (weekly `BYDAY=MO,WE;COUNT=4`; monthly from the 31st skips
  short months; `BYMONTHDAY=-1`; `BYDAY=-1FR` monthly; `BYSETPOS=-1` with `BYDAY=MO,TU,WE,TH,FR`; `UNTIL` includes
  its date in the series' zone, not UTC; 09:00 Berlin weekly across 2027-03-28 and 2027-10-31 stays 09:00 local;
  02:30 on 2027-03-28 becomes 03:30; a 02:30–03:10 template keeps 40 minutes on the spring-forward day; a start that
  doesn't match `BYDAY` moves to the first match; 500 is fine and 501 is `SeriesTooLong`; daily for 3 years and a
  day is `SeriesTooLong`; `FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30;COUNT=1` is `SeriesEmpty` quickly).
- [ ] Write `test_recurrence_properties.py` (Hypothesis): for random rules from the allowed parts, a random template
  and zones with DST (Europe/Berlin, America/New_York, Australia/Lord_Howe, America/Santiago): occurrences are
  sorted, distinct, at most `COUNT` and never past `UNTIL`'s local date; each start's local time equals the
  template's, except inside a gap, where it is the first moment after it; ends are after starts. `DAILY;INTERVAL=n`
  and `WEEKLY;BYDAY=…;INTERVAL=n` equal a naive day-by-day expansion over local dates. Random part names outside the
  allowed set and random junk strings raise `RuleError`.
- [ ] Run `uv run pytest open-scheduler/tests/engine -q` → FAIL. Add the dependencies, implement, run again → PASS.
  Lint and pyright. Save progress.

### Task 2: Storage — series tables, booking columns, migration 0004

**Files:**
- Source: `storage/models.py`, `storage/migrations/versions/0004_series.py` (new), `storage/db.py`.
- Tests: `tests/storage/test_upgrade_0004.py` (new), `tests/storage/test_write_lock.py`, the models' table test if
  one lists the tables.

**Produces:**
- `BookingSeries` (`os_booking_series`, a main entity): `workspace_id`, `booking_type_id` (tenant foreign keys),
  `rule` (String 500), `time_zone` (String 64), `start_at`, `end_at`, `fields` (JSON), `created_by` (String 255,
  nullable), `version`, `excluded` (JSON list of UTC ISO strings, sorted, default `[]`); check `end_at > start_at`;
  index `(tenant_id, workspace_id)`; relationship `allocations` to `BookingSeriesResource` like a booking's.
- `BookingSeriesResource` (`os_booking_series_resource`, a record): `series_id`, `resource_id`, `amount`; unique
  `(tenant_id, series_id, resource_id)`; index `(tenant_id, resource_id)`.
- `os_booking` gains `series_id` (tenant foreign key, nullable) and `recurrence_id` (UTC date-time, nullable), a check
  that both are null or both set, a unique `(tenant_id, series_id, recurrence_id)` and an index
  `(tenant_id, series_id)`.
- `Database.lock_series(s, id)`: `FOR NO KEY UPDATE` on PostgreSQL, nothing on SQLite (like `lock_booking`).
- The downgrade drops the columns and tables; occurrences stay as plain bookings.

- [ ] Write `test_upgrade_0004.py` (as `test_upgrade_0003.py`, with `migration_helpers`): upgrading a 0003 database
  with bookings keeps them, with `series_id` and `recurrence_id` null; the new tables exist with their constraints;
  the both-or-neither check and the unique occurrence hold on SQLite and PostgreSQL; downgrading to 0003 keeps every
  booking. Add `lock_series` to the write-lock tests.
- [ ] Run `uv run pytest open-scheduler/tests/storage -q` → FAIL. Implement, run again → PASS (and with
  `just test-pg open-scheduler/tests/storage -m postgres`). Lint and pyright. Save progress.

### Task 3: Service — creating and reading series

**Files:**
- Source: `schemas.py`, `errors.py`, `service/bookings.py`, `service/series.py` (new), `service/convert.py`,
  `service/__init__.py`, `service/workspaces.py`, `service/booking_types.py`, `service/resources.py`.
- Tests: `tests/service/test_series.py` (new), `tests/service/series_build.py` (new), `tests/service/test_bookings.py`
  (the list filter, `series_id` in answers), the delete tests of workspaces, types and resources.

**Produces:**
```python
SeriesConflictMode = Literal["fail", "skip"]
class SeriesIn(_In): booking_type_id; start; end; resources: list[AllocationIn]; fields; description; metadata;
    external_id; status: ChosenStatus | None = None; rule: RuleText; time_zone: TimeZoneName | None = None;
    on_conflict: SeriesConflictMode = "fail"
class SeriesOut(_Out): id; workspace_id; booking_type_id; rule; time_zone; start; end; resources: list[AllocationOut];
    fields; description; metadata; external_id; created_by; excluded: list[datetime]; version; created_at; updated_at
class OccurrenceIssue(_Out): code: str; path: list[str | int]; params: dict[str, Any]
class OccurrenceProblem(_Out): status: int; code: str; detail: str; params: dict[str, Any];
    errors: list[OccurrenceIssue] | None = None; conflicts: list[dict[str, Any]] | None = None
class RejectedOccurrence(_Out): recurrence_id: datetime; start: datetime; end: datetime; problem: OccurrenceProblem
class SeriesWrite(SeriesOut): bookings: list[BookingWrite]; skipped: list[RejectedOccurrence]
BookingOut.series_id: uuid.UUID | None; BookingOut.recurrence_id: datetime | None
class SeriesRejected(SchedulerError): status = 409; code "series.rejected"; .occurrences: list[RejectedOccurrence]
Series.create(data: SeriesIn) -> SeriesWrite; Series.get(id) -> SeriesOut;
Series.list(workspace_id, *, external_id=None, limit=100, cursor=None) -> Page[SeriesOut]
Bookings.list(..., series_id: uuid.UUID | None = None)
```

**Rules:**
- The booking service's create steps become session-level helpers that `Series` calls inside its own transaction:
  building the plan, the business issues, the check (`_check`, unchanged), inserting a booking with its history and
  usage. `Bookings.create` keeps its behaviour and its tests.
- `create`:
  1. look up the type and resources; template-level problems (fields, resources outside the workspace, duplicates,
     amounts over capacity, `end` ≤ `start`, the series' `external_id`) are one 422 for the request;
  2. parse and expand the rule in `time_zone` (default: the workspace's): `series.invalid_rule`, `series.too_long`,
     `series.empty` at `("rule",)`;
  3. authorize `booking.create` for each occurrence's draft, and `booking.approve` where `status: "confirmed"` needs
     it; any refusal is 403 for the request, in both modes;
  4. lock the type's quotas, then the resources; then, in date order, check each occurrence (`_check`) and insert it
     with `series_id`, `recurrence_id`, its history and its usage, flushed before the next, so it counts for them;
  5. a rejected occurrence (`ValidationFailed` or `Conflict` from its check) becomes a `RejectedOccurrence` whose
     `problem` is what a single booking would have got; nothing of it is written;
  6. `fail` with any rejection, or no occurrence left: raise `SeriesRejected` (409, params `count`), which rolls back
     the series row and every occurrence; `skip`: the rejected ones' `recurrence_id`s go into `excluded`, and
     `skipped` lists them;
  7. the series' stored `start`/`end` are its first occurrence's.
- Reading needs `workspace.view`. `get`/`list` answer `SeriesOut`; `list` filters by `external_id`.
- `BookingOut` carries `series_id` and `recurrence_id`; the booking list takes `series_id` (alone it satisfies "at
  least one filter", spec §5.4).
- Deleting a workspace deletes its series with their resources; deleting a booking type a series uses is
  `booking_type.in_use`; deleting a resource in a series' template is `resource.in_use`.

- [ ] Write `test_series.py` (SQLite and PostgreSQL through the existing fixtures): done-when 7 (a weekly microscope
  series over 10 weeks with week 4 already taken: `fail` is 409 listing exactly that week with its conflict, and
  nothing is saved; `skip` saves 9, lists week 4 in `skipped` and in `excluded`); a series overlapping itself on a
  capacity-1 resource rejects its second occurrence; a vacation series against a 5-day quota rejects the occurrences
  past the quota, counting the earlier ones; a rule finding (outside working time) is a 422 problem inside the
  occurrence; every rejected is 409 in both modes; template-level problems are one 422; rule problems at `("rule",)`;
  a forbidden occurrence is 403 and nothing is saved; `status: "confirmed"` on a type with approval needs
  `booking.approve` for each occurrence; occurrences are requested on such a type by default; the stored start moves
  to the first match; the time zone defaults to the workspace's, and a series in New York on a Berlin workspace
  expands in New York; get, list, `external_id`; the booking list by `series_id`; deletes of the workspace, type and
  resource.
- [ ] Run `uv run pytest open-scheduler/tests/service -q` → FAIL. Implement, run again → PASS. Run the whole Python
  suite. Lint and pyright. Save progress.

### Task 4: Service — changing, ending and acting on series

**Files:**
- Source: `schemas.py`, `service/series.py`, `service/bookings.py`, `service/booking_status.py`.
- Tests: `tests/service/test_series_changes.py` (new), `tests/service/test_series_concurrency.py` (new, PostgreSQL).

**Produces:**
```python
class SeriesPatch(_Patch): resources; fields; description; metadata; external_id      # the template (and the row)
    rule; start; end; time_zone                                                       # the schedule
    on_conflict: SeriesConflictMode = "fail"     # a request option: never in changes()
Series.update(id, patch, *, expected_version=None) -> SeriesWrite
Series.delete(id, *, expected_version=None) -> None
Series.approve | decline | cancel(id, comment=None, *, expected_version=None) -> SeriesWrite
```

**Rules:**
- An occurrence **has started** when its stored start isn't after now. **Affected** occurrences of a template change
  are the requested and confirmed ones that haven't started.
- Every series write locks the series row first, then the affected bookings in id order, then quotas, then
  resources; `If-Match` compares the series' `version`. Each series write raises `version` once.
- Every write also authorizes its booking action (`booking.update`, `booking.delete`) on the template's draft (its
  first occurrence), so a series with nothing left to touch is still guarded.
- **Template** (no schedule field in the patch): the series row takes the patch; each affected occurrence is updated
  in place as a `PATCH` of that booking with the same fields (id and history stay; status as `updated_status` says;
  the check runs when resources or amounts change). `fail`: any rejection → `SeriesRejected`, nothing changes.
  `skip`: a rejected occurrence stays as it was and is listed in `skipped`.
- **Schedule** (any of `rule`, `start`, `end`, `time_zone`):
  1. the cut is the first occurrence, in `recurrence_id` order, that hasn't started (an excluded one counts by its
     `recurrence_id`);
  2. the old series' requested and confirmed occurrences that haven't started are deleted (`booking.delete` each);
     declined and cancelled ones stay with it; its rule gets `UNTIL` = the local day before the cut (`COUNT` dropped),
     and if it has no booking left it is deleted;
  3. the new series: the old template with the patch applied, the old creator, `time_zone` as patched; its start is
     the patch's `start`/`end`, else the template's local times on the cut's local date; without a new `rule`, a
     `COUNT` rule keeps only the count that remained after the cut; created as in Task 3 with the patch's
     `on_conflict`; the answer is the new series. No cut and no new `start`: `series.empty`.
- **Delete:** the occurrences that haven't started are deleted (any status; `booking.delete` each); the started ones
  stay as plain bookings (`series_id` and `recurrence_id` cleared); then the series.
- **Actions:** approve, decline and cancel act on every occurrence that hasn't started and whose status the action
  applies to; each is authorized (`booking.approve` or `booking.cancel`) before anything changes, and one refusal is
  403 with nothing changed. Cancelled ones join `excluded`. The answer lists the changed bookings.
- **One occurrence:** `Bookings.cancel` and `Bookings.delete` on an occurrence lock the series row before the booking's
  and add its `recurrence_id` to `excluded` (raising the series' `version`). Approving, declining and editing an
  occurrence don't touch the series.

- [ ] Write `test_series_changes.py`: template changes (description on every affected occurrence; a started and a
  cancelled occurrence untouched; resources that conflict on one week: `fail` changes nothing, `skip` changes the rest
  and lists that week; a confirmed vacation occurrence becomes requested when its resources change); schedule changes
  (rule `BYDAY=MO` → `BYDAY=TU` after two started weeks: two kept, the future ones replaced, the old rule ends with
  `UNTIL`, the new series' COUNT is what remained; a new start time; a new zone; nothing started: the old series goes
  away; all started and no new start: `series.empty`; a rejected new occurrence with `fail` leaves the old series as it
  was); delete (started ones become plain bookings); actions (approve only the requested future ones; decline; cancel
  fills `excluded`; one forbidden occurrence: 403 and nothing changes); single cancel and delete fill `excluded` and
  raise the series' `version`; `If-Match` 412 everywhere.
- [ ] Write `test_series_concurrency.py` (PostgreSQL): a series and a single booking racing for one slot: exactly one
  gets it; a single-occurrence cancel racing a template change and a series delete racing a single delete: both
  finish or one gets 404/409/412, no deadlock.
- [ ] Run → FAIL, implement, → PASS on SQLite and PostgreSQL. Lint and pyright. Save progress.

### Task 5: API — routes, problems, isolation, OpenAPI, client, messages

**Files:**
- Source: `api/routes/series.py` (new), `api/routes/bookings.py`, `api/problems.py`, `api/app.py`;
  `openapi.json`, `js/core/src/api/schema.ts` (generated); `js/core/src/i18n/{en,de}.json`.
- Tests: `tests/api/test_series_api.py` (new), `tests/api/test_tenant_isolation.py`, the OpenAPI tests, the
  message tests in core.

**Produces:**
- `GET /v1/series?workspace_id=&external_id=&limit=&cursor=`, `POST /v1/series` (201, `ETag`), `GET`,
  `PATCH` (`If-Match`), `DELETE` (`If-Match`, 204) `/v1/series/{id}`, `POST /v1/series/{id}/approve`, `/decline`,
  `/cancel` (optional `StatusChangeIn`, `If-Match`).
- `GET /v1/bookings?series_id=`.
- `Problem.occurrences` for 409 `series.rejected`.
- Messages: `series.rejected` (with `count`), `series.invalid_rule` (with `part`), `series.too_long`, `series.empty`,
  in English and German.

- [ ] Write `test_series_api.py`: each route's success and its errors (404, 412, 422 at `rule`, 409 with
  `occurrences`, 403); the `occurrences` body of done-when 7. Add every new route to the tenant-isolation test.
- [ ] Run → FAIL, implement, regenerate with `just gen-client`, → PASS. Run core's tests (messages). Save progress.

### Task 6: `@open-scheduler/core` and `<os-timeline>` — the repeat marker

**Files:**
- Source: `js/core/src/timeline/mapping.ts`, `js/core/src/i18n/{en,de}.json`, `js/elements/src/os-timeline.ts`,
  `js/elements/src/styles.css`.
- Tests: `js/core/test/mapping.test.ts`, `js/core/test/fixtures.ts`, `js/elements/test/` (a renderer or tooltip
  test where the existing ones live).

**Produces:**
- The event record gets `seriesId` (`booking.series_id ?? null`); `cls` adds `os-occurrence` for occurrences (beside
  `os-pending`).
- The bar shows a repeat marker before the name for occurrences (`<span class="os-repeat">↻</span>`), and the tooltip
  adds the line `ui.occurrence` ("Part of a repeating series" / "Teil einer Serie").

- [ ] Write the tests: the mapping (classes for a pending occurrence, `seriesId`); the renderer and tooltip.
- [ ] Run → FAIL, implement, → PASS. `pnpm lint`. Save progress.

### Task 7: Demo, end-to-end tests, docs

**Files:**
- `examples/fastapi/src/demo_host/seed.py`, `examples/fastapi/tests/test_seed.py`, `examples/fastapi/README.md`;
  `js/e2e/tests/series.spec.ts` (new), `js/e2e/tests/helpers.ts`; `docs/getting-started.md`,
  `python/open-scheduler/tests/test_docs.py`; `docs/roadmap.md`, `docs/specs/2026-12-02-m1-walking-skeleton.md`,
  `docs/bryntum.md` (findings, if any).

- [ ] Demo: a weekly microscope series (a different microscope or slot than the sample's and the end-to-end tests'
  bookings), seeded with the sample; the seed's report and output name it; `test_seed.py` checks it.
- [ ] `series.spec.ts`: the series' occurrences show the marker and the tooltip line; dragging one occurrence moves
  it alone (the others keep their places, and it keeps its marker).
- [ ] Guide: a "Series" section that runs done-when 7 (a 10-week series with one week taken: `fail` lists it; `skip`
  books 9), shows a template change, and names the HTTP routes. `test_docs.py` counts the new block.
- [ ] Roadmap: M2 done; M1 spec notes for part C. Run every suite: `just lint`, `just test`, PostgreSQL 15/17/19,
  `just e2e`, `just gen-client` drift. Save progress.

---

## Self-review

- Spec coverage: §7.1 (Tasks 2, 3), §7.2 (Task 1), §7.3 (Task 3), §7.4 (Task 4), §7.5 and §9 (Tasks 3, 5), §8.3
  (Tasks 2, 4), §10.6 (Task 6), §11–§13 (Task 7), done-when 7 (Tasks 3, 5, 7).
- Types: `RecurrenceRule`/`Occurrence` (Task 1) feed `Series.create` (Task 3) and the schedule change (Task 4);
  `SeriesRejected.occurrences` (Task 3) feeds `Problem.occurrences` (Task 5); `BookingOut.series_id` (Task 3) feeds
  the mapping's `seriesId` (Task 6).
