# M2 Part A: Availability and Rules Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Execution method chosen by the owner:** native (implemented in one session), then one thorough review and test
> pass by a sub-agent on the Fable model over the whole branch, then merge to `main`.

**Goal:** Part A of M2: workspace time zones and ISO 8601 durations, calendars with inheritance and public holidays,
calendars on resources, booking-type granularity and rules (duration, notice, working time, overlap), blocked periods,
the `validate_booking(check)` hook with rule findings (422) beside conflict findings (409), and a timeline that shows
the workspace's zone, non-working time, blocked periods and the current time, and snaps each drag to its type.

**Architecture:** Pure engine modules (local time, durations, intervals, calendars, holidays, rules) under
`open_scheduler.engine`; three built-in plugins on the reworked hook (capacity, booking-type rules, blocked periods);
storage gains two tables and new columns in migration 0002; the service builds a `BookingCheck` per write. In
TypeScript, `@open-scheduler/core` converts between UTC and the display zone's wall clock and rounds to a type's grid;
`<os-timeline>` draws ranges from `renderRow` into each row's time-axis cell (proven by the spike, `docs/bryntum.md`).

**Tech Stack:** as M1, plus `holidays` (MIT) and `tzdata` (Apache-2.0) at runtime. No `python-dateutil` in part A
(months are added by hand; `dateutil.rrule` arrives with part C).

**Spec:** [`docs/specs/2026-12-02-m2-rules-engine.md`](../specs/2026-12-02-m2-rules-engine.md), sections 2, 3, 4,
8.1–8.4, 9 (part A rows), 10.1–10.5, 11, 12 and 13 as they apply to part A. M1's spec and plan stay binding where this
plan says nothing.

## Global Constraints

- Everything in M1's plan's Global Constraints still holds (tables `os_*` with `tenant_id`, UUIDv7, RFC 9457 problems,
  limits, decimals, ICU messages in `js/core/src/i18n/{en,de}.json`, Bryntum Community 8.0.2 only, versions
  `0.1.0.dev0`, ORM only on tenant tables).
- New runtime Python dependencies: `holidays>=0.110` and `tzdata>=2025.1`. Nothing else.
- Time zones are IANA names of 1–64 characters that `zoneinfo.ZoneInfo` loads; anything else is `time.unknown_zone`.
  Default `UTC`. Times are stored and returned in UTC.
- Durations: `P[n]Y[n]M[n]W[n]D[T[n]H[n]M[n]S]`, whole non-negative numbers, at least one part, at most 10 years
  measured from 2001-01-01T00:00Z; invalid ones are `value.invalid` with `reason: duration`.
- §2.3 everywhere a local time becomes UTC: `naive.replace(tzinfo=zone, fold=0).astimezone(UTC)`; an interval whose
  UTC ends come out in the wrong order is empty.
- Calendars: ≤ 50 week patterns, ≤ 10 intervals per day, ≤ 10 holiday regions, ≤ 2,000 exceptions, chains ≤ 5.
- Booking-type `rules` ≤ 20; `minute_step` 1–1440 and a divisor of 1440.
- Rule findings are `kind="rule"` (422 items, with a path); the capacity check stays `kind="conflict"` (409).
- Commits: `git commit -s` as `tony158 <4982505+tony158@users.noreply.github.com>`; no co-author trailer.

## Review Focus

1. **DST days in the workspace's zone.** A day or half-day booking on the Berlin spring-forward and fall-back days,
   and a day booking in `America/Santiago`, whose midnight a DST gap skips: on the grid exactly as spec §4.1 says;
   working-time intervals inside a gap are empty. Pinned in Tasks 1–3 (examples) and Task 9 (TypeScript).
2. **Edits of a booking that already breaks a rule.** A booking off the grid after the workspace's zone changed, or
   already reaching outside working time: changing only its description, or only its end, is accepted for the part
   that was there before. Pinned in Task 3 (engine) and Task 7 (service).
3. **Concurrent calendar parent changes on PostgreSQL.** A→B and B→A at the same time: exactly one succeeds, the
   other gets `calendar.cycle`. Pinned in Task 6.
4. **Display zone ≠ browser zone across a DST change.** Bookings show at the display zone's wall-clock time and a drop
   sends times on the type's grid in the workspace's zone. Pinned in Task 9 (unit tests under four process zones) and
   Task 11 (end to end with the browser in `America/New_York`).
5. **Another tenant's ids inside bodies.** A calendar id on a resource or a parent, booking-type ids in an `overlap`
   rule, type and node ids in a blocked period: `reference.not_found`, never a leak. Pinned in Task 8 (isolation test)
   and Tasks 6–7 (references).

---

## File structure

```
python/open-scheduler/src/open_scheduler/
  engine/localtime.py      zones, local → UTC by §2.3, local intervals, local dates
  engine/durations.py      ISO 8601 durations: parse, add in a zone, compare
  engine/intervals.py      normalize, subtract, intersect, clip lists of [start, end)
  engine/calendars.py      calendar levels → resolved calendar; day plans; working and non-working time
  engine/holidays.py       the `holidays` library behind a cached lookup; region checks; language matching
  engine/rules.py          granularity, rule types, added time, rule checks, blocked-period checks
  engine/types.py          BookingSpec gains booking_type_id and created_by
  plugins/spec.py          BookingCheck, Finding(kind, path), the new hook signature
  plugins/builtin_capacity.py, builtin_rules.py, builtin_blocked.py, manager.py
  storage/models.py        Calendar, BlockedPeriod; new columns
  storage/migrations/versions/0002_availability_and_rules.py
  storage/db.py            lock_calendars
  schemas.py               TimeZoneName, IsoDuration, calendar/rule/blocked-period models, new fields
  service/calendars.py     Calendars + resolved_calendars
  service/blocked_periods.py
  service/{workspaces,resource_types,resources,booking_types,bookings,timeline,convert,context,__init__}.py
  api/routes/calendars.py  api/routes/workspace_parts.py (blocked periods, timeline locale)  api/app.py  api/routing.py
js/core/src/time/zone.ts   js/core/src/time/grid.ts   js/core/src/timeline/{mapping,controller}.ts   i18n/{en,de}.json
js/elements/src/ranges.ts  js/elements/src/{options,os-timeline}.ts  js/elements/src/styles.css
examples/fastapi/src/demo_host/seed.py   js/e2e/tests/availability.spec.ts   docs/getting-started.md
```

---

### Task 1: Engine — local time and durations

**Files:** `engine/localtime.py`, `engine/durations.py`; tests `tests/engine/test_localtime.py`,
`tests/engine/test_durations.py`. Add `tzdata>=2025.1` to `python/open-scheduler/pyproject.toml` here.

**Produces:**
```python
# engine/localtime.py
class UnknownZone(ValueError): ...
def zone(name: str) -> ZoneInfo                      # 1–64 chars, loads with ZoneInfo, else UnknownZone; cached
def to_utc(local: datetime, tz: ZoneInfo) -> datetime  # naive wall clock → aware UTC (§2.3: gap forward, repeated first)
def at(day: date, minute: int, tz: ZoneInfo) -> datetime  # minute 0..1440 of a local date; 1440 = next day's 00:00
def local_interval(day: date, start: int, end: int, tz: ZoneInfo) -> tuple[datetime, datetime] | None  # None if empty
def local_date(t: datetime, tz: ZoneInfo) -> date
def local_minute(t: datetime, tz: ZoneInfo) -> tuple[date, int, bool]  # date, minute of day, whole minute?
# engine/durations.py
@dataclass(frozen=True) class Duration:
    years: int; months: int; weeks: int; days: int; hours: int; minutes: int; seconds: int; text: str
    @property calendar_part -> bool                   # any of years, months, weeks, days
def parse_duration(text: str) -> Duration             # ValueError on anything else, or > 10 years
def add_duration(t: datetime, d: Duration, tz: ZoneInfo) -> datetime  # OverflowError past year 9999
def not_longer(a: Duration, b: Duration) -> bool      # a ≤ b, both added to 2001-01-01T00:00Z in UTC
```
`add_duration`: without a calendar part, `t + timedelta(hours, minutes, seconds)`. With one: take `t`'s local wall
clock; add `years * 12 + months` months to the local date, clamping the day to the month's last day; add
`weeks * 7 + days` days; keep the wall-clock time; `to_utc`; then add the elapsed part.

- [ ] Write examples: `zone("Europe/Berlin")` loads; `zone("Mars/Base")`, `zone("")`, `zone("../etc")`, a 65-char name
  raise `UnknownZone`. Berlin 2027-03-28 02:30 → `01:30Z` (03:30 local); 2027-10-31 02:30 → `00:30Z` (the first
  one); `local_interval(2027-03-28, 150, 165, Berlin)` → None; `at(d, 1440, tz) == at(d + 1 day, 0, tz)`;
  `America/Santiago` 2026-09-06: `at(day, 0)` is 01:00 local. Durations: `P1D` from Berlin 2027-03-27 09:00 → 09:00
  local on the 28th (23 hours later); `PT24H` → 10:00 local; `P1M` from 2027-01-31 → 2027-02-28, from 2028-01-31 →
  2028-02-29; `P1Y2M3W4DT5H6M7S` parses; `P`, `PT`, `P1`, `1D`, `P-1D`, `P1.5D`, `PT1H2`, `P1DT`, `p1d`, `P11Y`,
  `P3653D` are refused; `P10Y` is accepted; `not_longer(P1M, P31D)` and not `not_longer(P1M, P30D)`.
- [ ] Write property tests (Hypothesis; zones from UTC, Europe/Berlin, America/New_York, America/Santiago,
  Australia/Lord_Howe; times 2020–2030): `PT{n}H` adds exactly n hours; `P{n}D` keeps the wall-clock time whenever that
  time exists on the target date; every non-zero duration gives a later time; `to_utc` of a wall-clock time that
  exists round-trips to the same wall clock.
- [ ] Run `cd python && uv run pytest open-scheduler/tests/engine/test_localtime.py
  open-scheduler/tests/engine/test_durations.py -q` → FAIL (modules missing). Implement. Run again → PASS.
- [ ] `uv run ruff check . && uv run ruff format --check . && uv run pyright` → clean. Commit.

### Task 2: Engine — intervals, calendars and holidays

**Files:** `engine/intervals.py`, `engine/calendars.py`, `engine/holidays.py`; tests `tests/engine/test_intervals.py`,
`tests/engine/test_calendars_examples.py`, `tests/engine/test_calendars_properties.py`,
`tests/engine/test_holidays.py`. Add `holidays>=0.110` to `pyproject.toml` here.

**Consumes:** Task 1's `zone`, `at`, `local_interval`, `local_date`.

**Produces:**
```python
# engine/intervals.py — lists of half-open [start, end) intervals of aware datetimes
Interval = tuple[datetime, datetime]
def normalize(items: Iterable[Interval]) -> list[Interval]   # sorted, empty dropped, overlapping or touching merged
def subtract(a: Sequence[Interval], b: Sequence[Interval]) -> list[Interval]
def intersect(a: Sequence[Interval], b: Sequence[Interval]) -> list[Interval]
def clip(items: Sequence[Interval], start: datetime, end: datetime) -> list[Interval]
# engine/calendars.py
@dataclass(frozen=True) class Hours: start: int; end: int                  # minutes, 0 ≤ start < end ≤ 1440
@dataclass(frozen=True) class WeekPattern: valid_from: date | None; days: Mapping[int, tuple[Hours, ...]]  # 0 = Mon
@dataclass(frozen=True) class HolidayRegion:
    country: str; subdivision: str | None = None; categories: tuple[str, ...] = ("public",); observed: bool = True
@dataclass(frozen=True) class Exception_: start_date: date; end_date: date; hours: tuple[Hours, ...]; name: str = ""
    day_value: Decimal = Decimal(1)
@dataclass(frozen=True) class CalendarLevel:            # one stored calendar
    id: str; parent_id: str | None; time_zone: str | None; weeks: tuple[WeekPattern, ...]
    holidays: tuple[HolidayRegion, ...]; exceptions: tuple[Exception_, ...]
@dataclass(frozen=True) class Calendar:                 # resolved, spec §3.2
    id: str; time_zone: str; weeks: tuple[WeekPattern, ...]; holidays: tuple[HolidayRegion, ...]
    exceptions: tuple[tuple[Exception_, ...], ...]      # nearest level first, each sorted by start_date
MAX_CHAIN = 5
def resolve(chain: Sequence[CalendarLevel]) -> Calendar  # chain[0] is the calendar, then its ancestors; reads ≤ 5
@dataclass(frozen=True) class DayPlan:
    kind: Literal["exception", "holiday", "week"]; hours: tuple[Hours, ...]; name: str; day_value: Decimal
@dataclass(frozen=True) class Segment: start: datetime; end: datetime; kind: Literal["off", "holiday", "exception"]
    name: str
HolidayLookup = Callable[[HolidayRegion, int, str | None], Mapping[date, str]]   # region, year, language
def day_plan(cal: Calendar, day: date, holidays: HolidayLookup = holiday_names) -> DayPlan
def working_time(cal, start, end, holidays=holiday_names) -> list[Interval]
def non_working(cal, start, end, holidays=holiday_names, language: str | None = None) -> list[Segment]
# engine/holidays.py
def holiday_names(region: HolidayRegion, year: int, language: str | None) -> Mapping[date, str]   # lru_cache
def unknown_part(region: HolidayRegion) -> Literal["country", "subdivision", "category"] | None
def match_language(country: str, locale: str | None) -> str | None   # exact, then by first part (en → en_US), else None
```
Semantics (spec §3.2–3.3): `resolve` takes the first `time_zone` found, the first non-empty `weeks`, the holidays of
every level, and the exceptions per level. `day_plan(day)`: the nearest level's exception covering `day` (its hours,
name, `day_value`), else the holidays of all regions on that date (kind `holiday`, names deduplicated and joined with
", ", hours empty), else the week pattern with the latest `valid_from` not after `day` (no pattern: 00:00–24:00).
`working_time`: for every local date from the day before `start` to the day after `end`, map the plan's hours with
`local_interval`; normalize; clip. `non_working`: per local date, the date's span `[at(d, 0), at(d, 1440))` minus its
working time, labelled `holiday`/`exception` with the plan's name on such dates and `off` otherwise; merge neighbours
with the same kind and name; clip. Holiday names come in `match_language(country, language)`.

- [ ] Write interval examples (touching merge, empty dropped, subtract splits, intersect of unsorted input) and a
  property test against minute sets.
- [ ] Write calendar examples with a fake `HolidayLookup`: a Mon–Fri 09:00–17:00 Berlin calendar over a week; a
  part-time child with its own `weeks` keeps the parent's holiday; a child's exception overrides the parent's exception
  on the same date only; a pattern from 2027-01-01 applies from that date; `24:00` ends at the next midnight; an
  interval 02:30–03:15 on 2027-03-28 is empty; a holiday on a Saturday gives one merged weekend segment `off` plus the
  holiday segment labelled with its name; a chain of 7 levels resolves only the first 5.
- [ ] Write property tests (random calendars of 1–3 levels, random patterns, exceptions and holiday dates, zones from
  Task 1's list, windows ≤ 3 days in 2026–2028): `working_time` equals a per-minute oracle (a UTC minute works iff some
  interval of the plan of its local date, or of the day before or after, mapped by `local_interval`, contains it);
  working and non-working time are disjoint and together cover the window exactly.
- [ ] Write holiday tests against the real library: DE-BY 2026 contains `2026-12-25` named "Erster Weihnachtstag" in
  `de` and "Christmas Day" in `en`; `categories=("public", "catholic")` adds 2026-08-15; `unknown_part` for country
  `ZZ`, subdivision `XX`, category `nonsense`; `match_language("DE", "en") == "en_US"`, `("DE", "fr") is None`.
- [ ] Run the four files → FAIL; implement; run → PASS. Lint and pyright clean. Commit.

### Task 3: Engine — granularity and booking rules

**Files:** `engine/rules.py`, `engine/types.py` (BookingSpec fields), `engine/__init__.py`; tests
`tests/engine/test_rules_examples.py`, `tests/engine/test_rules_properties.py`.

**Consumes:** Tasks 1–2.

**Produces:**
```python
class Granularity(StrEnum): ANY = "any"; MINUTE = "minute"; HALF_DAY = "half_day"; DAY = "day"
class OnViolation(StrEnum): REJECT = "reject"; WARN = "warn"
class Scope(StrEnum): ENTIRE = "entire"; ENDPOINTS = "endpoints"
@dataclass(frozen=True) class DurationRule: min: Duration | None; max: Duration | None; on_violation: OnViolation
@dataclass(frozen=True) class NoticeRule: min: Duration | None; max: Duration | None; on_violation: OnViolation
@dataclass(frozen=True) class WorkingTimeRule: scope: Scope; on_violation: OnViolation
@dataclass(frozen=True) class OverlapRule: booking_type_ids: frozenset[str]; on_violation: OnViolation  # empty: own type
Rule = DurationRule | NoticeRule | WorkingTimeRule | OverlapRule
@dataclass(frozen=True) class TypeRules: granularity: Granularity; minute_step: int; rules: tuple[Rule, ...]
@dataclass(frozen=True) class BlockedPeriodSpec:
    id: str; name: str; start: datetime; end: datetime; booking_type_ids: frozenset[str]
    resource_ids: frozenset[str] | None; on_violation: OnViolation          # None: the whole tree
@dataclass(frozen=True) class Violation: code: str; reject: bool; params: Mapping[str, object]
    path: tuple[str | int, ...]
def on_grid(t: datetime, granularity: Granularity, minute_step: int, tz: ZoneInfo) -> bool
def added_time(candidate: BookingSpec, stored: BookingSpec | None) -> dict[str, list[Interval]]
def check_type_rules(candidate, stored, rules: TypeRules, *, tz: ZoneInfo, now: datetime,
                     calendars: Mapping[str, Calendar | None], existing: Sequence[BookingSpec],
                     holidays: HolidayLookup = holiday_names) -> list[Violation]
def check_blocked(candidate, stored, periods: Sequence[BlockedPeriodSpec]) -> list[Violation]
# engine/types.py: BookingSpec gains `booking_type_id: str = ""` and `created_by: str | None = None` (last, defaulted)
```
Semantics (spec §4): `on_grid` is true when the local wall clock is a grid time (whole minute, minute of day a multiple
of the step / 00:00 or 12:00 / 00:00), or when `t == to_utc(g)` for a grid time `g` that a DST gap skips: if the zone's
offset rose by Δ within the 3 hours before `t`, `g` is the wall clock minus Δ. `added_time`: on a create or a type
change (`stored.booking_type_id != candidate.booking_type_id`), every resource gets the whole range; otherwise a
resource the booking had gets `new range − stored range` and a new one gets the whole range. `check_type_rules` follows
§4.3: granularity on changed endpoints (both on create or type change), path `start`/`end`; `duration` when start, end
or type changed; `notice` on create or when the start changed; `working_time entire` on added time minus the resource's
working time (no calendar: never outside); `endpoints` on changed endpoints (a start must lie in `[a, b)`, an end in
`(a, b]` of a working interval), both endpoints on new resources or a type change; `overlap` on added time against
`existing` bookings of the rule's types (own type when empty), excluding the candidate's id. Params as spec §4.2:
durations as their text, times as datetimes, `resource_id`, the first offending stretch, `booking_ids` sorted. A bound
that overflows past year 9999 isn't broken. `check_blocked`: a period stops the booking's type (empty list = all) and
covers a resource (None = all) whose added time meets `[start, end)`: one violation per period, at the first such
resource, path `("resources", index)`, params `blocked_period_id`, `name`, `start`, `end`.

- [ ] Write examples: 30-minute steps accept 09:30 and refuse 09:31 and 09:30:30; `step=45` in Berlin on 2027-03-28
  accepts 03:00 and 03:15 (02:15 moved) and refuses 03:30; `day` accepts Santiago 2026-09-06 01:00 local and Berlin
  midnight on both DST days, refuses 00:00 UTC for Berlin; `half_day` accepts 12:00 and refuses 12:30. Duration
  min/max at the limits (exactly `start + max` passes). Notice: `min=PT1H` refuses a start 59 minutes ahead; an update
  that changes only the end skips it; a type change skips it. Working time on a 09:00–17:00 calendar: 16:00–18:00 is
  outside for both scopes, 16:00–17:00 passes both, and 08:00–17:00 fails both (for `endpoints`, its start); moving
  the end of a booking that already ran
  past 17:00 further out fails only for the new part, and moving it back in passes. Overlap: a second vacation on the
  same person fails; on another person passes; a booking of an unlisted type passes; an update that shrinks passes.
  Blocked: an empty type list stops every type; `resource_ids=None` covers every resource; an update inside the
  stored range adds no time and passes. A booking left off the grid changing only its end checks only the end.
- [ ] Write property tests: aligned times generated as `to_utc(grid time)` are on the grid and the same plus one
  minute isn't (step > 1, ignoring results that land on another grid time); `added_time` equals a minute-set
  difference; `working_time entire` reports a violation iff some added minute is outside the per-minute working set.
- [ ] Run → FAIL; implement; run the whole engine suite (`uv run pytest open-scheduler/tests/engine -q`) → PASS, M1's
  capacity tests included. Lint, pyright clean. Commit.

### Task 4: Plugins — `BookingCheck`, rule findings and three built-ins

**Files:** `plugins/spec.py`, `plugins/builtin_capacity.py`, `plugins/builtin_rules.py` (new),
`plugins/builtin_blocked.py` (new), `plugins/manager.py`, `plugins/__init__.py`; tests `tests/plugins/test_manager.py`
(rewritten to the new signature), `tests/plugins/test_builtins.py`.

**Consumes:** Task 3's `TypeRules`, `BlockedPeriodSpec`, `check_type_rules`, `check_blocked`; Task 2's `Calendar`.

**Produces:**
```python
@dataclass(frozen=True, slots=True) class Finding:
    code: str; reject: bool; params: Mapping[str, object] = {}; kind: Literal["conflict", "rule"] = "conflict"
    path: tuple[str | int, ...] = ()
@dataclass(frozen=True) class BookingCheck:
    candidate: BookingSpec; stored: BookingSpec | None; existing: Sequence[BookingSpec]
    capacities: Mapping[str, Decimal]; booking_type: TypeRules; calendars: Mapping[str, Calendar | None]
    time_zone: str; now: datetime; user: User; blocked_periods: Sequence[BlockedPeriodSpec]
class HookSpec: @hookspec def validate_booking(self, check: BookingCheck) -> list[Finding]
class Plugins: def validate_booking(self, check: BookingCheck) -> list[Finding]   # capacity, rules, blocked, then others
```
`builtin_capacity` passes `check.candidate`, `check.existing`, `check.capacities` to `check_capacity` (unchanged
findings). `builtin_rules` and `builtin_blocked` turn violations into `Finding(kind="rule")`, all `tryfirst`
registered in that order with `OPEN_SCHEDULER_REQUIRES = f"=={__version__}"`. Export `BookingCheck` from
`open_scheduler.plugins`.

- [ ] Rewrite the manager tests for the new hook (an extra plugin's findings come after the built-ins'; a plugin
  without `OPEN_SCHEDULER_REQUIRES` still stops startup; an unknown hook still fails); add tests that each built-in
  reports its findings with the right kind and path for a hand-built `BookingCheck`.
- [ ] Run `uv run pytest open-scheduler/tests/plugins -q` → FAIL; implement; → PASS.
- [ ] Switch `Bookings._check_capacity` to the new hook in this task, with a minimal `BookingCheck` (rules
  `TypeRules(ANY, 1, ())`, no calendars, zone `UTC`, no blocked periods, the session user), so the suite never goes
  red between tasks; Task 7 fills in the real values. Full suite → PASS. Commit.

### Task 5: Storage — models, migration 0002, calendar lock

**Files:** `storage/models.py`, `storage/migrations/versions/0002_availability_and_rules.py`, `storage/db.py`,
`storage/__init__.py`; tests `tests/storage/test_migrations.py` (existing checks), `tests/storage/test_upgrade_0002.py`,
`tests/storage/test_write_lock.py` (calendar lock).

**Produces:** models `Calendar` (`os_calendar`: `name`, `parent_id` → `os_calendar`, `time_zone` nullable,
`weeks`/`holidays`/`exceptions` JSON lists, index on parent) and `BlockedPeriod` (`os_blocked_period`:
`workspace_id`, `name`, `start_at`, `end_at` with `end_at > start_at`, `booking_type_ids`/`node_ids` JSON lists,
`on_violation` checked, indexes on `(tenant_id, workspace_id, start_at)` and `(tenant_id, end_at)`); columns
`os_workspace.time_zone` (String 64, default and server default `'UTC'`), `os_resource_type.calendar_id`,
`os_resource.calendar_id` (tenant foreign keys, indexed), `os_booking_type.granularity` (String 16, server default
`'any'`, checked), `minute_step` (Integer, server default 1, checked 1–1440), `rules` (JSON, server default `'[]'`).
`Database.lock_calendars(s)`: on PostgreSQL `SELECT id FROM os_calendar ORDER BY id FOR UPDATE` (tenant-filtered);
on SQLite nothing (BEGIN IMMEDIATE).

Migration 0002 creates `os_calendar` before adding the foreign keys, uses `batch_alter_table` for the new columns and
constraints (SQLite rebuilds the table), and downgrades in reverse.

- [ ] Write `test_upgrade_0002.py`: build a database at revision 0001 with one workspace, resource type, resource,
  booking type and booking; upgrade to head; the workspace's zone is `UTC`, the type's granularity `any`, step 1,
  rules `[]`; the booking survives; downgrade to 0001 and upgrade again work. On SQLite and PostgreSQL.
- [ ] Add a write-lock test: on PostgreSQL, a transaction holding `lock_calendars` makes a second one wait.
- [ ] Run → FAIL; implement; run the storage suite on SQLite and PostgreSQL (`OS_TEST_POSTGRES_URL=… uv run pytest
  open-scheduler/tests/storage -q`) → PASS, including `test_migrate_creates_exactly_the_models`. Commit.

### Task 6: Service — zones, calendars, resource calendars, clock

**Files:** `schemas.py`, `service/calendars.py` (new), `service/workspaces.py`, `service/resource_types.py`,
`service/resources.py`, `service/convert.py`, `service/context.py`, `service/__init__.py`, `errors.py` if needed;
tests `tests/service/test_calendars.py`, `tests/service/test_calendar_concurrency.py`,
`tests/service/test_workspaces.py`, `tests/service/test_resources.py`, `tests/test_schemas.py`.

**Consumes:** Tasks 1–2 (`zone`, `parse_duration`, calendar types, `resolve`, `working_time`, `non_working`,
`unknown_part`), Task 5 (models, `lock_calendars`).

**Produces:**
```python
TimeZoneName = Annotated[str, ...]   # → PydanticCustomError("time.unknown_zone", ...)
IsoDuration = Annotated[str, ...]    # → PydanticCustomError("value.invalid", ..., {"reason": "duration"})
class HoursIn(_In): start: "HH:MM"; end: "HH:MM" (or "24:00")
class WeekPatternIn(_In): valid_from: date | None = Field(alias="from"); days: dict[DayName, list[HoursIn]]
class HolidayRegionIn(_In): country; subdivision: str | None; categories: list[str] = ["public"]; observed: bool = True
class CalendarExceptionIn(_In): start_date; end_date; hours: list[HoursIn]; name: str = ""; day_value: 0–1 = 1
class CalendarIn / CalendarPatch / CalendarOut     # name, parent_id, time_zone, weeks, holidays, exceptions + main fields
class WorkingTimeOut(_Out): calendar_id; time_zone; working: list[IntervalOut]; non_working: list[NonWorkingOut]
WorkspaceIn/Patch/Out.time_zone; ResourceTypeIn/Patch/Out.calendar_id; ResourceIn/Patch/Out.calendar_id
class Calendars: list(*, limit, cursor, external_id); get(id); create(data); update(id, patch); delete(id)
    working_time(id, *, start, end, locale: str | None = None) -> WorkingTimeOut
def calendar_levels(s, id) -> list[CalendarLevel]          # the chain, at most MAX_CHAIN
def resolved_calendars(s, ids: Iterable[uuid.UUID]) -> dict[uuid.UUID, Calendar]
def resource_calendar_id(resource: Resource) -> uuid.UUID | None   # own, else the type's
Scheduler(..., clock: Callable[[], datetime] | None = None); Context.clock; Context.now() -> datetime (aware UTC)
SchedulerSession.calendars
```
Validation (422 items with paths under `weeks`, `holidays`, `exceptions`): `calendar.duplicate_week` (two patterns
with the same `from`, or two with `null`), `value.invalid` with `reason: missing_base_week` (no `null` pattern),
`calendar.hours_overlap`, `calendar.exceptions_overlap`, `calendar.unknown_region` (params `part`, `value`),
`value.invalid` for a missing zone without a parent, `end_date` before `start_date`, `day_value` outside 0–1.
`parent_id` is a `reference.not_found` when missing. Writes need `tenant.admin` (target None); reads need a signed-in
user, as resources. A create with a parent or an update that changes the parent calls `lock_calendars`, loads all of
the tenant's calendars, and rejects `calendar.cycle` or `calendar.too_deep` (depth of the new parent's chain + 1 +
the height of the calendar's own subtree > 5). Delete: `calendar.in_use` (409) while a resource, a resource type or a
calendar points at it.

- [ ] Write service tests: create and read a calendar; every validation code above with its path; inheritance through
  `working_time` (child weeks, parent holiday via the real library for DE-BY Christmas); `locale="de"` names;
  `calendar.cycle` (A→B then B→A), `calendar.too_deep` (a chain of 5, then a 6th; moving a calendar with children
  under a deep parent); `calendar.in_use` for each kind of user; workspace `time_zone` round trip and
  `time.unknown_zone`; resource and resource type `calendar_id` round trip and `reference.not_found` for another
  tenant's calendar; `Scheduler(clock=…)` makes `ctx.now()` fixed.
- [ ] Write `test_calendar_concurrency.py` (PostgreSQL only, skipped otherwise): two threads set A.parent=B and
  B.parent=A behind a barrier; exactly one succeeds and the other raises `ValidationFailed` with `calendar.cycle`.
- [ ] Run → FAIL; implement; run the service and schema suites on SQLite and PostgreSQL → PASS. Lint, pyright. Commit.

### Task 7: Service — booking types, blocked periods, the booking check, the timeline

**Files:** `schemas.py`, `service/booking_types.py`, `service/blocked_periods.py` (new), `service/bookings.py`,
`service/timeline.py`, `service/workspaces.py` (delete also deletes blocked periods), `service/convert.py`,
`service/__init__.py`; tests `tests/service/test_booking_rules.py`, `tests/service/test_blocked_periods.py`,
`tests/service/test_bookings.py`, `tests/service/test_booking_types.py`, `tests/service/test_timeline.py`.

**Consumes:** Tasks 3, 4, 6 (`TypeRules`, `BookingCheck`, `resolved_calendars`, `resource_calendar_id`, `ctx.now()`).

**Produces:**
```python
class DurationRuleIn(_In): kind: Literal["duration"]; min: IsoDuration | None; max: IsoDuration | None; on_violation
class NoticeRuleIn(_In): kind: Literal["notice"]; min; max; on_violation
class WorkingTimeRuleIn(_In): kind: Literal["working_time"]; scope: Literal["entire", "endpoints"] = "entire"; on_violation
class OverlapRuleIn(_In): kind: Literal["overlap"]; booking_type_ids: list[uuid.UUID] = []; on_violation
RuleIn = Annotated[DurationRuleIn | NoticeRuleIn | WorkingTimeRuleIn | OverlapRuleIn, Field(discriminator="kind")]
BookingTypeIn/Patch/Out: granularity = "any"; minute_step = 1; rules: list[RuleIn] (≤ 20)
class BlockedPeriodIn / BlockedPeriodPatch / BlockedPeriodOut   # workspace_id, name, start, end, booking_type_ids,
                                                                # node_ids, on_violation + main fields
class NonWorkingOut(_Out): calendar_id; start; end; kind; name
TimelineOut gains non_working: list[NonWorkingOut], blocked_periods: list[BlockedPeriodOut]
class BlockedPeriods: list(workspace_id, *, start=None, end=None, limit, cursor, external_id); get; create; update; delete
def type_rules(booking_type: BookingType) -> TypeRules
SchedulerSession.blocked_periods; SchedulerSession.timeline(workspace_id, *, start, end, locale=None)
```
Booking types: `minute_step` must divide 1440 (`value.invalid`, `reason: not_a_divisor`); each `duration`/`notice`
rule needs `min` or `max` and `min` not longer than `max` (`value.invalid`, path `rules/<i>/max`); `overlap` ids must
be types of the same workspace (`reference.not_found`, path `rules/<i>/booking_type_ids/<j>`). Blocked periods: `end`
after `start`; types and nodes of its workspace (`reference.not_found`); writes `workspace.admin`, reads
`workspace.view`; the list takes an optional window (both or neither, `check_window`).

Bookings: after M1's field and tree checks, build the `BookingCheck` (candidate and stored `BookingSpec` with type id
and creator; `existing` as in M1 with type ids; the type's `TypeRules`; each resource's resolved calendar; the
workspace's zone; `ctx.now()`; the user; the workspace's blocked periods overlapping the candidate's range, with
`node_ids` expanded to the resources of those subtrees). Rejecting rule findings → `ValidationFailed` with one item
per finding (code, path, params with `resource_name` added where there's a `resource_id`); else rejecting conflict
findings → M1's `Conflict`; else warnings from every non-rejecting finding.

Timeline: `non_working` for each calendar used by a resource in the tree (own or type's), in the window, in the
`locale`'s language; `blocked_periods` overlapping the window.

- [ ] Write service tests per rule with the demo-like setup (Berlin workspace, Lab hours calendar 08:00–18:00, a
  30-minute device type with duration PT30M–PT8H and `working_time`, a half-day vacation type with `overlap`):
  misaligned start → 422 path `start`; a 9-hour booking → `booking.too_long`; a booking at 19:00 →
  `booking.outside_working_time` with `resource_name`; `warn` variants return warnings and save; two vacations for
  one person → `booking.overlap`; a conflict and a rule failure together → 422 (rules first); notice with a fixed
  clock; a blocked period (`warn`) → warning `booking.blocked`, (`reject`) → 422; a booking already outside working
  time whose description changes → saved (Review Focus 2); a type change re-checks everything but `notice`.
- [ ] Write booking-type and blocked-period tests: every validation code above; deleting a workspace deletes its
  blocked periods; `node_ids` covering a group covers its resources.
- [ ] Write timeline tests: `non_working` for a tree with two calendars and one resource without one, clipped to the
  window; holiday names in `de`; `blocked_periods` filtered by window.
- [ ] Run → FAIL; implement; run the whole Python suite on SQLite and PostgreSQL → PASS (M1's tests included, with
  their booking types defaulting to `any` and no rules). Lint, pyright. Commit.

### Task 8: API — routes, tenant isolation, OpenAPI, client, messages

**Files:** `api/routes/calendars.py` (new), `api/routes/workspace_parts.py`, `api/routing.py` (`Locale` query),
`api/app.py` (`clock`, routers), `openapi.json`, `js/core/src/api/schema.ts` (generated), `js/core/src/api/types.ts`,
`js/core/src/i18n/{en,de}.json`; tests `tests/api/test_calendars.py`, `tests/api/test_rules_api.py`,
`tests/api/test_tenant_isolation.py`, `tests/test_openapi_drift.py`, `tests/test_message_codes.py`.

**Produces:** routes `GET, POST /v1/calendars`; `GET, PATCH, DELETE /v1/calendars/{calendar_id}`;
`GET /v1/calendars/{calendar_id}/working-time?from&to&locale`; `GET, POST /v1/blocked-periods`;
`GET, PATCH, DELETE /v1/blocked-periods/{blocked_period_id}`; `locale` on the timeline;
`create_app(..., clock=None)`. Messages (English and German) for every new code, with ICU params that match the
params above, plus UI strings `ui.blocked` and `ui.now`.

- [ ] Add isolation checks for every new route (another tenant's calendar, blocked period, parent, `calendar_id`,
  rule type ids, period type and node ids → 404 or `reference.not_found`; nothing changes); the route-completeness
  test fails until all are covered.
- [ ] API tests: create and read a calendar over HTTP (alias `from` in JSON), `working-time` window limits (400 days,
  offsets required), a 422 rule failure's JSON shape (items with `code`, `path`, `params`), a warning on 201.
- [ ] `just gen-client`, then `uv run pytest -q` (drift test) and `pnpm -C js -r typecheck`.
- [ ] Run the whole Python suite on both databases and the TS typecheck → PASS; `test_message_codes` → PASS. Commit.

### Task 9: `@open-scheduler/core` — display zone, grid rounding, ranges

**Files:** `js/core/src/time/zone.ts` (new), `js/core/src/time/grid.ts` (new), `js/core/src/timeline/mapping.ts`,
`js/core/src/timeline/controller.ts`, `js/core/src/index.ts`, `js/core/package.json` (script `test:zones`); tests
`js/core/test/zone.test.ts`, `js/core/test/grid.test.ts`, `js/core/test/mapping.test.ts`,
`js/core/test/controller.test.ts`, `js/core/test/fixtures.ts`.

**Produces:**
```ts
export function wallClock(utc: Date, zone: string): Date      // a Date whose local fields show the zone's wall clock
export function fromWallClock(local: Date, zone: string): Date // inverse, spec §2.3: gap → forward, repeated → first
export function isZone(zone: string): boolean
export function displayZone(attribute: string | null, workspaceZone: string): string  // 'local' → browser zone
export type Granularity = 'any' | 'minute' | 'half_day' | 'day';
export interface Grid { granularity: Granularity; minuteStep: number }
export function onGrid(utc: Date, grid: Grid, zone: string): boolean
export function roundToGrid(utc: Date, grid: Grid, zone: string): Date            // nearest; a tie goes later
export function alignEdit(start: Date, end: Date, moved: { start: boolean; end: boolean }, grid: Grid, zone: string):
  { start: Date; end: Date }                                                         // end ≥ start + one step
export function finestGrid(types: readonly BookingType[]): Grid
export interface RangeRow { start: Date; end: Date; kind: 'off' | 'holiday' | 'exception' | 'blocked'; name: string }
// SchedulerData gains `ranges: Record<string, RangeRow[]>` (by row id) and every Date in it is display wall clock;
// MappingOptions gains `zone: string`; TimelineController gains `zone` (set after load) and converts on edits
```
`wallClock` reads the zone's fields with `Intl.DateTimeFormat(..., { timeZone, hourCycle: 'h23' })` and builds
`new Date(y, m, d, h, min, s, ms)`. `fromWallClock` finds the UTC instant whose zone fields equal the wall clock: try
the offsets in force an hour before and after; if neither round-trips (a gap), use the offset before the gap (moves
forward); if both do (a repeat), take the earlier instant. The controller converts loaded bookings, busy blocks,
non-working segments and blocked periods with `wallClock`, sends edits with `fromWallClock`, and before a move or
resize applies `alignEdit` with the booking type's grid in the **workspace's** zone. Ranges per row: the row's
resource's calendar (own, else its type's) gives its non-working segments; blocked periods give `blocked` ranges on
the rows whose resource they cover (no `node_ids`: every resource row).

- [ ] Write zone tests: round trips for every minute of the Berlin DST days, New York's, Lord Howe's (30-minute DST);
  2027-03-28 02:30 Berlin wall clock → 01:30Z; the repeated 02:30 → the first; `displayZone('local', …)` is the
  browser's zone; an invalid attribute falls back to the workspace's zone.
- [ ] Write grid tests mirroring Task 3's examples (45-minute step on the DST day, Santiago midnight, ties, a resize
  that would collapse gets one step) and `alignEdit` keeping an unmoved endpoint.
- [ ] Extend mapping and controller tests: a Berlin workspace shown in `Asia/Kolkata` shows a 09:00 Berlin booking at
  13:30; a move sends the UTC times of the aligned Berlin grid; ranges per row for a resource with its own calendar,
  one with its type's, a group row (none) and a blocked period on a subtree.
- [ ] Add `"test:zones": "for z in UTC America/New_York Europe/Berlin Australia/Lord_Howe; do TZ=$z vitest run
  test/zone.test.ts test/grid.test.ts || exit 1; done"`; make the vitest config honour an existing `TZ`.
- [ ] Run `pnpm -C js/core test && pnpm -C js/core test:zones` → FAIL; implement; → PASS; Biome and typecheck clean.
  Commit.

### Task 10: `<os-timeline>` — time zone, shading, blocked periods, current time, snapping

**Files:** `js/elements/src/options.ts` (`time-zone`), `js/elements/src/ranges.ts` (new),
`js/elements/src/os-timeline.ts`, `js/elements/src/styles.css`, `docs/bryntum.md`; tests
`js/elements/test/options.test.ts`, `js/elements/test/ranges.test.ts`.

**Consumes:** Task 9.

**Produces:**
```ts
// options.ts: TimelineOptions.timeZone: string | null   (attribute 'time-zone'; null → the workspace's zone)
// ranges.ts
export function rangesHtml(ranges: readonly RangeRow[], axis: { start: Date; end: Date }, x: (d: Date) => number,
  now: Date | undefined): string                     // escaped, clipped to the axis; a line element for `now`
export function rangeAt(ranges: readonly RangeRow[], date: Date): RangeRow | undefined
export function resolutionFor(grid: Grid): { unit: 'minute' | 'hour' | 'day'; increment: number } | undefined
```
In `os-timeline.ts`: the config's `listeners.renderRow` paints `rangesHtml(...)` into a layer that's the first child
of the row's time-axis cell (`row.getCell(scheduler.timeAxisColumn.id)`), with `getCoordinateFromDate(d, true)`;
`scheduleTooltip.generateTipContent` shows `rangeAt(...)`'s name (holiday, exception or blocked period) and otherwise
the default text; a timer calls `refreshRows()` every minute (cleared on disconnect); `snap: true`;
`beforeEventDrag`/`beforeEventResize` set `timeResolution` from the booking's type, `afterEventDrop`,
`eventDragAbort` and `eventResizeEnd` restore the finest grid, which drag-create uses; tooltips and the editor of
`day`/`half_day` types show the last day included and the editor's time fields step by 12 hours (`half_day`) or hide
(`day`). `styles.css`: `.os-range` shading by kind, hatching for `blocked`, `.os-now` line.

- [ ] Write tests for `rangesHtml` (clipping to the axis, escaping names, a `now` outside the axis draws nothing),
  `rangeAt`, `resolutionFor` (minute 30 → `{minute, 30}`, half day → `{hour, 12}`, day → `{day, 1}`, any → undefined),
  and the `time-zone` attribute.
- [ ] Run `pnpm -C js/elements test` → FAIL; implement; → PASS; build (`pnpm -C js -r build`) and typecheck clean.
  Add what the work finds to `docs/bryntum.md`. Commit.

### Task 11: Demo data, end-to-end tests, docs, CI

**Files:** `examples/fastapi/src/demo_host/seed.py`, `examples/fastapi/tests/*`, `js/e2e/tests/timeline.spec.ts`,
`js/e2e/tests/availability.spec.ts` (new), `js/e2e/playwright.config.ts`, `docs/getting-started.md`,
`tests/test_docs.py`, `docs/specs/2026-12-02-m1-walking-skeleton.md`, `docs/roadmap.md`, `.github/workflows/ci.yml`,
`justfile`.

- [ ] Seed per spec §11 (part A): Berlin zones; calendars Germany (Bavaria) with Christmas Eve and New Year's Eve
  exceptions (`day_value` 0.5), Lab hours, Part-time (Mon–Wed); Person → Germany, Chris → part-time, Device → Lab hours;
  the lab type's rules, Vacation half days with `overlap`, Allocation days; the "Year-end closing" blocked period.
  Sample bookings placed on the grid in Berlin time. Update the demo's tests.
- [ ] Update M1's e2e expectations for the Berlin display zone. Write `availability.spec.ts` with Playwright's clock
  fixed: shading at night and on a holiday with its name on hover; the current-time line; a drag into the night snaps
  back with the working-hours message; a vacation drag snaps to half days; a second vacation over the same days snaps
  back; a drop into the year-end closing shows the warning and stays; `time-zone="Asia/Kolkata"` shifts the bars; one
  run with the browser in `America/New_York` (Review Focus 4).
- [ ] `docs/getting-started.md`: runnable sections "Calendars" (a parent with holidays, a part-time child,
  `working_time` without HTTP) and "Booking rules" (a type with granularity, duration and working time; a refused
  booking's issues); `test_docs.py` asserts the new block count and output.
- [ ] Update the M1 spec's notes that point to M2 (§3.6, §6.x non-working technique, time zones), the roadmap's M2 row
  (part A done), and CI if the zone tests need a job step (`pnpm -C js/core test:zones`).
- [ ] Run everything: `just lint`, `just test` (SQLite), the Python suite on PostgreSQL 15/17/19, `pnpm -C js -r test`,
  `pnpm -C js/core test:zones`, the e2e suite → all PASS. Privacy scan of the branch diff
  (`super[\s_-]*scheduler`, emails, keys) → clean. Commit.
