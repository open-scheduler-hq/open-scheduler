# M2 Part B: Approvals and Quotas Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Execution method chosen by the owner:** native (implemented in one session). Then a sub-agent on the Fable model
> reviews and tests the whole batch thoroughly, **before anything is committed**. The findings are fixed, and only then
> is the batch committed to `main` and pushed.

**Goal:** Part B of M2:

- booking statuses (`requested`, `confirmed`, `declined`, `cancelled`), types that need approval, and the approve,
  decline and cancel actions with a history;
- quotas with allowances, grants and buckets, stored usage, the quota check and balances;
- dry runs of booking writes;
- on the timeline: pending requests drawn hatched, with Approve, Decline and Cancel in their menu.

**Architecture:**

- **Engine:** pure functions under `open_scheduler.engine`: status rules (`statuses.py`), quota periods, buckets,
  allocation, the check and balances (`quotas.py`), and what a booking uses (`usage.py`, on the calendars from part A).
- **Plugin:** a fourth built-in, `builtin_quotas`, on the `validate_booking` hook. It reads `BookingCheck.quotas`.
- **Storage:** migration 0003 adds `approval`, `status`, the status history and four quota tables.
- **Service:**
  - writes a booking's usage rows in the same transaction as the booking, and builds each quota check from them;
  - runs dry runs as real writes that roll back.
- **TypeScript:**
  - `@open-scheduler/core` gains the three status actions and maps `requested` to a pending style;
  - `<os-timeline>` adds the menu items and a small comment dialog.

**Tech Stack:** as part A. No new dependencies.

**Spec:** [`docs/specs/2026-12-02-m2-rules-engine.md`](../specs/2026-12-02-m2-rules-engine.md), and the sections of it
that apply to part B:

- §5, §6, §8.1–8.3 (part B rows), §8.5;
- §9 (part B rows), §10.6;
- §11, §12 and §13.

M1's spec and plan, and part A's plan, stay binding wherever this plan is silent.

## Global Constraints

- Everything in part A's Global Constraints still holds, except its commit line (below).
- **Statuses:**
  - `requested`, `confirmed`, `declined`, `cancelled`;
  - booking types get `approval` (`none` default, or `required`);
  - bookings from before M2 become `confirmed`, with one history entry each;
  - only `requested` and `confirmed` count for capacity, busy blocks, overlap and quotas, and appear on the timeline.
- **Status rules (§5.2):**
  - Sending `status: "confirmed"` needs `booking.approve` whenever the booking wouldn't be confirmed without it.
  - Nothing is ever confirmed because `authorize` allows everything.
  - Declined and cancelled bookings can't be changed (409 `booking.inactive`), only deleted.
  - The actions answer 409 `booking.invalid_transition` (`from`, `to`) from any other status.
  - Every status change raises `version` and writes one history entry.
- **Text limits:** comments and grant notes 0–2,000 characters; quota names 1–200.
- **Quotas:**
  - `booking_type_ids` holds 1–50 types of the quota's workspace;
  - `year_start_month` is 1–12;
  - the allowance is ≥ 0, or null;
  - `unit` and `per` never change (`value.invalid`, `reason: fixed`).
- **Amounts:** usage, grant and allowance amounts are decimals stored as NUMERIC(12,4); usage is rounded half up to 4
  decimal places.
- **Dates:**
  - a quota's dates (usage, periods, grants, allowances, `date`, `from`) are local dates in the workspace's zone;
  - a period's `period_end` is its last date, included.
- **Lock order:** workspace rows → (part C: series) → booking row → quota rows in id order → resource rows in id order.
  Quota, grant and allowance writes lock the quota's row.
- **New `authorize` actions:** `booking.approve` and `booking.cancel`.
- **New codes:**
  - 409 `booking.inactive`, `booking.invalid_transition`;
  - 422 item and warning `quota.exceeded`;
  - each with English and German messages.
- **Tests:** every new route is in the tenant-isolation test. Every new endpoint runs on SQLite and PostgreSQL.
- **Commits:**
  - **Nothing of this batch is committed before the Fable review and its fixes** (owner's rule, 2026-12-02). Where
    a step says "save progress", snapshot `git diff` and the new files into the plan's workspace instead of
    committing.
  - After the review: `git commit -s` as `tony158 <4982505+tony158@users.noreply.github.com>`, no co-author trailer,
    straight to `main`, then push.

## Review Focus

1. **Usage at the edges of dates and periods.** Each of these must count exactly as spec §6.2 says, and land in the
   right period:
   - a vacation across New Year;
   - a fiscal year (`year_start_month` 4);
   - a week quota across a DST change;
   - a half day on a DST day;
   - Christmas Eve at 0.5 for a full-timer and 0 for a Monday-to-Wednesday part-timer when it falls on a Thursday;
   - a per-user quota over resources with different calendars.

   Pinned in Task 2.
2. **Races on PostgreSQL:**
   - two requests by one user, on different resources, against a per-user quota: exactly one succeeds;
   - approve racing cancel on one booking: one wins, the other gets 409 or 412;
   - a booking write racing a grant write on the same quota: both finish, with no deadlock.

   Pinned in Tasks 6 and 7.
3. **Status through edits:**
   - a confirmed vacation dragged on the timeline becomes `requested` and is drawn pending;
   - a description-only edit keeps the status;
   - a host whose `authorize` allows everything still never confirms a request on its own;
   - `status: "confirmed"` without `booking.approve` is 403.

   Pinned in Tasks 1, 6 and 11.
4. **Who sees what:**
   - history comments show only to the creator and to approvers;
   - declined and cancelled bookings leave the timeline, the busy blocks, the capacity check and the overlap rule;
   - a host can refuse self-approval through `BookingDraft.created_by`.

   Pinned in Tasks 6 and 11.
5. **Quota data that changes afterwards:**
   - a grant added later counts for earlier dates;
   - a quota whose type list changes has its usage rewritten;
   - deleting a resource removes its grants and allowances;
   - recompute after a calendar change rewrites the usage;
   - ten years of history stay within a time budget.

   Pinned in Tasks 3 and 7.

---

## File structure

```
python/open-scheduler/src/open_scheduler/
  engine/types.py          BookingStatus, ACTIVE_STATUSES; BookingSpec.status
  engine/statuses.py       Approval, StatusAction, initial/updated status, the approve check, transitions
  engine/calendars.py      valued_working_time (working time with each day's value)
  engine/usage.py          booking_usage: what a booking uses of a quota, per subject and local date
  engine/quotas.py         quota types, periods, allowances, buckets, allocation, the check, balances
  engine/capacity.py, engine/rules.py   inactive bookings never count
  plugins/spec.py          BookingCheck.quotas;  plugins/builtin_quotas.py;  plugins/manager.py
  storage/models.py        status, approval, BookingStatusChange, Quota, QuotaAllowance, QuotaGrant, QuotaUsage
  storage/migrations/versions/0003_approvals_and_quotas.py;  storage/db.py (lock_quotas)
  hooks.py                 ACTIONS += booking.approve, booking.cancel
  schemas.py               status/approval fields, BookingDraft.created_by/status, status-change, quota, grant,
                           allowance, balance, usage and recompute models
  service/bookings.py      statuses on create/update, actions, history, dry runs, usage writes
  service/booking_status.py  history rows and the history page
  service/quota_usage.py   quotas of a type, specs, usage rows, the check's data, balances' data, recompute
  service/quotas.py        Quotas (CRUD, balances, recompute), QuotaGrants, QuotaAllowances
  service/{context,convert,timeline,workspaces,resources,__init__}.py
  api/routes/bookings.py   actions, history, dry_run, status filter;  api/routes/quotas.py (new);  api/app.py
js/core/src/timeline/{controller,mapping}.ts  js/core/src/i18n/{index.ts,en.json,de.json}  js/core/src/api/schema.ts
js/elements/src/{os-timeline.ts,status.ts,comment.ts,styles.css,events.ts}
examples/fastapi/src/demo_host/{hooks,seed}.py   js/e2e/tests/{approvals,editor}.spec.ts   docs/getting-started.md
```

---

### Task 1: Engine — statuses, and inactive bookings never count

**Files:**
- Source: `engine/types.py`, `engine/statuses.py` (new), `engine/capacity.py`, `engine/rules.py`,
  `engine/__init__.py`.
- Tests: `tests/engine/test_statuses.py` (new), `tests/engine/test_capacity_properties.py`,
  `tests/engine/test_rules_examples.py`.

**Produces:**
```python
class BookingStatus(StrEnum): REQUESTED = "requested"; CONFIRMED = "confirmed"; DECLINED = "declined"; CANCELLED = "cancelled"
ACTIVE_STATUSES: frozenset[BookingStatus]            # requested, confirmed
BookingSpec.status: BookingStatus = BookingStatus.CONFIRMED   # last field, so M1-style construction still works
class Approval(StrEnum): NONE = "none"; REQUIRED = "required"
class StatusAction(StrEnum): APPROVE = "approve"; DECLINE = "decline"; CANCEL = "cancel"
def initial_status(approval: Approval) -> BookingStatus
def updated_status(stored: BookingStatus, approval: Approval, *, changed: bool, type_changed: bool) -> BookingStatus
def approve_needed(default: BookingStatus, chosen: BookingStatus) -> bool
def transition(action: StatusAction, current: BookingStatus) -> BookingStatus | None   # None: not from `current`
```

**Rules:**
- `initial_status` gives `requested` when approval is required, else `confirmed`.
- `updated_status`, in this order:
  1. a type change (`type_changed`) to a type without approval turns `requested` into `confirmed`;
  2. a change of times, resources, amounts or type (`changed`) on a type that needs approval turns `confirmed` into
     `requested`;
  3. otherwise the stored status stays.
- `approve_needed` is true exactly when `chosen` is `confirmed` and `default` is `requested`.
- `transition`:
  - approve and decline work only from `requested`, to `confirmed` and to `declined`;
  - cancel works from `requested` or `confirmed`, to `cancelled`.
- `check_capacity` and the `overlap` rule ignore entries of `existing` whose status isn't active (defence in depth;
  the service filters them too).

- [ ] Write `test_statuses.py`: every row of the rules above, as parametrized examples. Write a Hypothesis property:
  `updated_status` never returns an inactive status from an active one, and never `confirmed` from `requested`
  without a type change.
- [ ] In `test_capacity_properties.py`, add a property: give random bookings random statuses; `check_capacity` with
  all of them equals `check_capacity` with only the active ones. The existing properties stay as they are. In
  `test_rules_examples.py`, add an example: a cancelled vacation in `existing` doesn't trigger `overlap`.
- [ ] Run `uv run pytest open-scheduler/tests/engine -q` → FAIL. Implement it, run it again → PASS. Lint and pyright.
  Save progress.

### Task 2: Engine — quota periods and usage

**Files:**
- Source: `engine/quotas.py` (new; first half), `engine/usage.py` (new), `engine/calendars.py`.
- Tests: `tests/engine/test_usage_examples.py`, `tests/engine/test_usage_properties.py`,
  `tests/engine/quota_helpers.py` (new).

**Consumes:** part A's `Calendar`, `working_time`, `day_plan`, `at`, `local_date`, `zone`, `HolidayLookup`,
`OnViolation`, the interval helpers; and Task 1's `BookingStatus`.

**Produces:**
```python
class QuotaUnit(StrEnum): DAYS = "days"; HOURS = "hours"; WORKING_HOURS = "working_hours"; BOOKINGS = "bookings"
class QuotaPer(StrEnum): RESOURCE = "resource"; USER = "user"; WORKSPACE = "workspace"
class QuotaPeriod(StrEnum): YEAR = "year"; QUARTER = "quarter"; MONTH = "month"; WEEK = "week"; DAY = "day"; NONE = "none"
Period = tuple[date, date]                     # first and last date, both included
QUANTUM = Decimal("0.0001")
@dataclass(frozen=True, slots=True)
class QuotaSpec:
    id: str; name: str; booking_type_ids: frozenset[str]; unit: QuotaUnit; per: QuotaPer; period: QuotaPeriod
    year_start_month: int = 1; allowance: Decimal | None = None; on_exceed: OnViolation = OnViolation.REJECT
def period_of(day: date, period: QuotaPeriod, year_start_month: int = 1) -> Period | None   # None for NONE
def valued_working_time(calendar: Calendar, start: datetime, end: datetime,
                        holidays: HolidayLookup = holiday_names) -> list[tuple[datetime, datetime, Decimal]]
def booking_usage(quota: QuotaSpec, booking: BookingSpec, calendars: Mapping[str, Calendar | None],
                  tz: ZoneInfo, holidays: HolidayLookup = holiday_names) -> dict[str, dict[date, Decimal]]
```

**Periods:**
- A year starts on the 1st of `year_start_month`.
- A quarter starts on the 1st of `year_start_month` or of every third month after it.
- A month is a calendar month.
- A week runs Monday to Sunday.
- A day is the date itself.

**`valued_working_time`:**
- Gives `working_time`'s pieces, each with its calendar-local day's value: `day_plan(...).day_value`, which is the
  exception's on exception days and 1 otherwise.
- Pieces of different days aren't merged.

**`booking_usage`:**
- Returns `{}` when the booking is inactive or its type isn't one of the quota's.
- **Subjects:**

  | `per` | Subject | Working time |
  |---|---|---|
  | `resource` | each resource id | that resource's calendar |
  | `user` | `created_by` (none when it's None) | the union over the booking's resources |
  | `workspace` | `""` | the union over the booking's resources |

  A resource without a calendar works the whole span, with value 1.
- **What counts, per local date `d`** in `tz` (span `at(d, 0)`…`at(d + 1, 0)`), as in §6.2:
  - `bookings`: 1, on the start's date.
  - `hours`: the booking's elapsed hours on `d`.
  - `working_hours`: the hours where the working time and the booking overlap.
  - `days`: with W the subject's working time on `d`, and v the largest value among the pieces that overlap the span:
    1. W is empty: 0.
    2. The booking covers all of W: v.
    3. The booking's part of `d` is exactly `at(d, 0)`–`at(d, 720)` or `at(d, 720)`–`at(d + 1, 0)`, and W overlaps
       that half: v / 2.
    4. Otherwise, v × the covered share of W.
- Amounts are rounded half up to `QUANTUM`. Dates whose amount is 0 are left out.

- [ ] Write `quota_helpers.py`. It holds the calendar fixtures:
  - Germany 09–17 with Christmas Eve 09–12 at 0.5;
  - Part-time Mon–Wed, inheriting from Germany;
  - Lab 08–18;
  - a Santiago calendar;

  and a `spec(...)` builder for bookings.
- [ ] Write `test_usage_examples.py` (Review Focus 1):
  - every `period_of` case, including fiscal years and quarters (`year_start_month` 4 and 11) and the weeks around
    New Year;
  - Mon 00:00 – Wed 12:00 is 2.5 days;
  - a weekend and a public holiday count 0;
  - Christmas Eve is 0.5 for Germany. For the part-timer it's 0 when it falls on a Thursday (2026) and 0.5 when it
    falls on a Wednesday (2025);
  - a part-timer with 08:00–12:00 who books a morning uses 1;
  - 2 of 8 hours is 0.25;
  - a half day on the Berlin spring-forward day (2027-03-28) is 0.5, and on the Santiago day without midnight
    (2027-09-05) it still splits at `at(d, 720)`;
  - hours over the autumn DST change: 25 hours on the long day;
  - `working_hours` against the lab calendar;
  - `bookings` counts once, on the start's date;
  - `per: user` over a microscope (lab hours) and a laptop with no calendar, with the union of their hours;
  - `per: workspace` uses the `""` subject;
  - a cancelled booking, or one of another type, uses nothing;
  - a booking without `created_by` gives a `per: user` quota no subject.
- [ ] Write `test_usage_properties.py`, which counts minute by minute, on random small cases (zones with DST,
  random weeks, exceptions with values, bookings up to 3 days, one to three resources):
  - `hours` equals the minutes per local date divided by 60;
  - `working_hours` equals the working minutes inside the booking divided by 60;
  - `days` follows the four rules, applied to minute counts;
  - the amounts are never negative, and the dates with a value are exactly the local dates the booking touches that
    have something to count.
- [ ] Run → FAIL. Implement, run → PASS. Lint and pyright. Save progress.

### Task 3: Engine — buckets, allocation, the check and balances

**Files:**
- Source: `engine/quotas.py` (second half).
- Tests: `tests/engine/test_quotas_examples.py`, `tests/engine/test_quotas_properties.py`.

**Produces:**
```python
@dataclass(frozen=True, slots=True)
class AllowanceSpec: amount: Decimal; valid_from: date
@dataclass(frozen=True, slots=True)
class GrantSpec: amount: Decimal; valid_from: date; valid_until: date | None = None
@dataclass(frozen=True, slots=True)
class Bucket:
    amount: Decimal; first: date | None; last: date | None; kind: Literal["allowance", "grant"]; order: int = 0
    def valid_on(self, day: date) -> bool
def allowance_for(quota: QuotaSpec, allowances: Sequence[AllowanceSpec], period: Period | None) -> Decimal | None
def buckets(quota: QuotaSpec, allowances: Sequence[AllowanceSpec], grants: Sequence[GrantSpec],
            days: Iterable[date]) -> list[Bucket]
def deductions(grants: Sequence[GrantSpec]) -> dict[date, Decimal]
def combined(*parts: Mapping[date, Decimal]) -> dict[date, Decimal]
@dataclass(frozen=True, slots=True)
class Allocation: over: Mapping[date, Decimal]; left: tuple[Decimal, ...]      # `left` in the buckets' order
def allocate(usage: Mapping[date, Decimal], buckets: Sequence[Bucket]) -> Allocation
def by_period(amounts: Mapping[date, Decimal], quota: QuotaSpec) -> dict[Period | None, Decimal]
@dataclass(frozen=True, slots=True)
class SubjectUsage:
    subject: str; others: Mapping[date, Decimal]; stored: Mapping[date, Decimal]; candidate: Mapping[date, Decimal]
    buckets: tuple[Bucket, ...]
@dataclass(frozen=True, slots=True)
class QuotaCheck: quota: QuotaSpec; subjects: tuple[SubjectUsage, ...]
@dataclass(frozen=True, slots=True)
class QuotaViolation: subject: str; reject: bool; params: Mapping[str, object]
def check_quota(check: QuotaCheck) -> list[QuotaViolation]
@dataclass(frozen=True, slots=True)
class Balance:
    period: Period | None; allowance: Decimal | None; granted: Decimal; deducted: Decimal; used: Decimal
    requested: Decimal; remaining: Decimal; expiring: tuple[tuple[Decimal, date], ...]
def balance(quota: QuotaSpec, day: date, booked: Mapping[date, Decimal], requested: Mapping[date, Decimal],
            allowances: Sequence[AllowanceSpec], grants: Sequence[GrantSpec]) -> Balance
```

**Allowances and buckets:**
- `allowance_for` (§6.3): the row with the latest `valid_from` whose period starts on or before the asked period's
  start, else `quota.allowance`. For `period: none`, the row with the latest `valid_from`.
- `buckets`:
  - one allowance bucket per period containing one of `days` (from `first` to `last` = the period, or open-ended for
    `none`), skipped when the allowance is None;
  - one bucket per grant with a positive amount (`order` = its position; callers pass grants oldest first);
  - grants of 0 are ignored, and negative ones are left to `deductions`.
- `deductions`: `|amount|` of each negative grant, on its `valid_from`.

**Allocation:**
- `allocate` goes date by date in date order, and takes from the valid bucket that has something left, in this order:
  1. the earliest `last` (None last);
  2. then the earliest `first` (None first);
  3. then allowance before grant;
  4. then `order`.
- One date's usage may be split across buckets. What no bucket can take goes to `over`.
- It sweeps with a heap, so it's O((dates + buckets) log buckets).

**`check_quota` (§6.4), per subject:**
- before = `others` + `stored`; after = `others` + `candidate`.
- Allocate both with the subject's buckets.
- The first period, in date order, whose over-quota amount `after` raises above `before` is a violation, with these
  params:
  - `quota_id`, `name`, `subject`, `unit`;
  - `period_start`, `period_end` (dates, or None);
  - `available`: the amounts of the buckets valid on some date of the period;
  - `used`: `after`'s total in the period, deductions included.
- `reject` is `on_exceed == reject`. A subject gives at most one violation.

**`balance` (§6.5):**
- usage = `booked` + deductions, cut at the period's end. Allocate it over the buckets of its dates and `day`.
- `remaining`: what the buckets valid on `day` still hold, minus the over-quota amount on the period's dates.
- `expiring`: the buckets valid on `day` that still hold something and end before the period ends (any end, for
  `none`), as (left, `last`), in date order.
- `allowance`: `allowance_for` the period.
- `granted` and `deducted`: the positive and the negative grants (as positive numbers) whose `valid_from` is in the
  period.
- `used` and `requested`: the sums of `booked` and `requested` in the period.

- [ ] Write `test_quotas_examples.py`:
  - **Carry-over:** 25 a year plus a grant of 3 valid Jan 1 – Mar 31. Using 4 days in February takes 3 from the grant
    and 1 from the allowance. Balance on Feb 15: `remaining` 24, `expiring` [] (the grant is used up). Using 1 day
    instead: `expiring` [(2, Mar 31)].
  - **Joiner:** a deduction of 12.5 counts as usage on its date.
  - **Ties:** allowance before grant; an older grant before a newer one.
  - **Split:** one date's 1.5 split across two buckets.
  - **A later grant:** added later, it still covers earlier dates.
  - **Own allowance:** an allowance row from July applies from that year's period on, and a later row replaces it.
  - **The check:**
    - a booking that raises over quota rejects, with exact params;
    - `warn` becomes `reject=False`;
    - a booking that only moves usage inside a period that's already over doesn't break it;
    - moving a day out of an over-quota year into another full year breaks the second year;
    - `period: none` gives None dates.
  - **Balances:** `used` and `requested`; `remaining` below zero when over quota.
  - **Time budget:** allocating ten years of daily usage with daily allowance buckets (3,650 of each) takes under
    1 second (Review Focus 5).
- [ ] Write `test_quotas_properties.py`, on small random cases: up to 5 dates in a 12-day range, usage 0–3,
  up to 3 buckets of 0–3 with random or open bounds.
  - **Optimal:** the total `over` equals the total usage minus a brute-force maximum flow from dates to valid
    buckets (Edmonds–Karp in the test).
  - **Never over:** no bucket gives more than its amount or outside its dates.
  - **Never negative:** `over` is never negative.
  - **Order:** `over` stays the same when the input buckets are shuffled.
- [ ] Run → FAIL. Implement, run → PASS. Lint and pyright. Save progress.

### Task 4: Plugins — quotas on the hook

**Files:**
- Source: `plugins/spec.py`, `plugins/builtin_quotas.py` (new), `plugins/manager.py`, `plugins/__init__.py`.
- Tests: `tests/plugins/test_builtins.py`, `tests/plugins/test_manager.py`.

**Consumes:** Task 3's `QuotaCheck`, `check_quota`.

**Produces:**
- `BookingCheck.quotas: Sequence[QuotaCheck] = ()`.
- `builtin_quotas.validate_booking` turns each violation into `Finding("quota.exceeded", v.reject, params,
  kind="rule", path=...)`:
  - **path:** `("resources", i)` when the quota is per resource and the subject is the candidate's i-th resource,
    otherwise `()`;
  - **params:** a per-resource subject also adds `resource_id`, so the service adds the resource's name.
- It's registered `tryfirst` after `builtin_blocked`, with `OPEN_SCHEDULER_REQUIRES`.

- [ ] Add tests:
  - the quota plugin reports a rejecting and a warning violation with the right kind, path and params from a
    hand-built `BookingCheck`;
  - the order of built-ins is capacity, rules, blocked, quotas, then installed plugins.
- [ ] Run `uv run pytest open-scheduler/tests/plugins -q` → FAIL. Implement, run → PASS. Save progress.

### Task 5: Storage — models, migration 0003, quota lock

**Files:**
- Source: `storage/models.py`, `storage/migrations/versions/0003_approvals_and_quotas.py`, `storage/db.py`.
- Tests: `tests/storage/test_upgrade_0003.py` (new), `tests/storage/test_write_lock.py`,
  `tests/storage/test_migrations.py` (existing checks).

**Produces:**
- **New columns:**
  - `os_booking_type.approval`: String 16, server default `'none'`, checked.
  - `os_booking.status`: String 16, server default `'confirmed'`, checked; index `(tenant_id, workspace_id,
    status)`.
- **`BookingStatusChange`** (`os_booking_status_change`, a Record): `booking_id` → `os_booking`, `status` (checked),
  `comment` (String 2000, nullable), `user_id` (String 255, nullable). Index `(tenant_id, booking_id)`.
- **`Quota`** (`os_quota`, a MainEntity):
  - columns: `workspace_id` → `os_workspace`, `name`, `booking_type_ids` (JSON list of id strings), `unit`, `per`,
    `period` (each String 16, checked), `year_start_month` (Integer, checked 1–12), `allowance` (Decimal, nullable),
    `on_exceed` (checked);
  - index `(tenant_id, workspace_id)`.
- **`QuotaAllowance`** (`os_quota_allowance`, a Record): `quota_id` → `os_quota`, `subject` (String 255; `""` for
  workspaces), `amount`, `valid_from` (Date). Unique `(tenant_id, quota_id, subject, valid_from)`.
- **`QuotaGrant`** (`os_quota_grant`, a Record):
  - columns: `quota_id`, `subject`, `amount`, `valid_from` (Date), `valid_until` (Date, nullable), `note` (String
    2000, nullable), `meta` (column `metadata`, JSON), `external_id`;
  - unique `(tenant_id, external_id)`, index `(tenant_id, quota_id, subject)`.
- **`QuotaUsage`** (`os_quota_usage`, a Record): `quota_id`, `subject`, `booking_id` → `os_booking`, `date` (Date),
  `amount`. Indexes `(tenant_id, quota_id, subject, date)` and `(tenant_id, booking_id)`.
- **`Database.lock_quotas(s, ids)`:** `SELECT id FROM os_quota WHERE id IN … ORDER BY id FOR UPDATE`.
- **Migration 0003:**
  - adds the columns with `batch_alter_table`, then creates the tables;
  - writes one `confirmed` history entry per existing booking (`user_id` = `created_by`, `created_at` = the
    booking's, ids from `open_scheduler.ids.uuid7`);
  - downgrades in reverse.

- [ ] Write `test_upgrade_0003.py`. At revision 0002, build a database with a workspace, a type and two bookings,
  then upgrade to head:
  - each booking is `confirmed` with exactly one history entry;
  - the type's approval is `none`;
  - downgrading to 0002 and upgrading again work.

  On SQLite and PostgreSQL.
- [ ] Add a lock test: on PostgreSQL, a transaction holding `lock_quotas` makes a second one wait.
- [ ] Run → FAIL. Implement. Run the storage suite on SQLite and PostgreSQL → PASS, including
  `test_migrate_creates_exactly_the_models`. Save progress.

### Task 6: Service — statuses, actions, history, dry runs

**Files:**
- Source: `hooks.py`, `schemas.py`, `service/bookings.py`, `service/booking_status.py` (new), `service/convert.py`,
  `service/context.py`, `service/timeline.py`, `service/workspaces.py`, `service/booking_types.py`.
- Tests: `tests/service/test_statuses.py` (new), `tests/service/test_status_concurrency.py` (new, PostgreSQL),
  `tests/service/test_dry_runs.py` (new), `tests/service/test_timeline.py`, `tests/test_schemas.py`.

**Consumes:** Task 1 (statuses), Task 5 (models).

**Produces:**
```python
ACTIONS += ("booking.approve", "booking.cancel")
BookingStatusName = Literal["requested", "confirmed", "declined", "cancelled"]
ChosenStatus = Literal["requested", "confirmed"]
BookingTypeIn/Patch/Out.approval: Literal["none", "required"]          # default "none"
BookingIn.status: ChosenStatus | None = None; BookingPatch.status: ChosenStatus | None (null refused)
BookingDraft.created_by: str | None; BookingDraft.status: BookingStatusName
BookingOut.status: BookingStatusName
class StatusChangeIn(_In): comment: Annotated[str, Field(max_length=2000)] | None = None
class StatusChangeOut(_Out): id; booking_id; status: BookingStatusName; comment: str | None; user_id: str | None; created_at
class UsageOut(_Out): quota_id: uuid.UUID; subject: str; period_start: date | None; period_end: date | None; amount: Number
BookingWrite.usage: list[UsageOut] | None = None                         # only on dry runs
Bookings.create(data, *, dry_run: bool = False) -> BookingWrite
Bookings.update(id, patch, *, expected_version=None, dry_run: bool = False) -> BookingWrite
Bookings.approve / decline / cancel(id, comment: str | None = None, *, expected_version: int | None = None) -> BookingOut
Bookings.history(id, *, limit: int = 100, cursor: str | None = None) -> Page[StatusChangeOut]
Bookings.list(..., statuses: Sequence[str] | None = None)
Context.write(*, dry_run: bool = False)       # rolls back instead of committing when dry_run
```

**Create:**
- `default = initial_status(type.approval)`; `chosen = data.status or default`.
- Authorize `booking.create` on the draft, which carries `status=chosen` and `created_by=user.id`. If
  `approve_needed(default, chosen)`, also authorize `booking.approve` on the same draft (403).
- Write one history entry: `chosen`, by the user, without a comment.

**Update:**
- After the lock and If-Match, an inactive booking gives 409 `booking.inactive` (params `status`).
- `changed` means the times, resources, amounts or type change.
  `default = updated_status(stored, new_type.approval, changed=…, type_changed=…)`;
  `chosen = patch.status or default`.
- The second authorization is on a draft with `status=chosen` and the stored `created_by`, plus `booking.approve`
  when `approve_needed`.
- A new status sets the column. `_apply` counts it as a change (`version` + 1) and writes a history entry without a
  comment.

**Actions:**
- First read, then authorize on its `BookingOut`: `booking.approve` for approve and decline, `booking.cancel` for
  cancel.
- Then lock and re-read, check If-Match (412), and apply `transition`. When it's None: 409
  `booking.invalid_transition` (`from`, `to`).
- Set the status, raise `version`, and write a history entry with the comment.
- Decline and cancel also delete the booking's usage rows (`drop_usage`, Task 7; until Task 7 it's a no-op stub
  in `quota_usage.py`). Approve runs no check.

**History:**
- Needs `workspace.view` on the booking's workspace. Oldest first, paginated.
- Comments are None unless the user is the booking's creator or `ctx.allowed("booking.approve", booking_out)`.

**List:** `statuses` filters with `IN`. A list needs a window, an `external_id` or `statuses` (otherwise the same 422,
reason `window_or_external_id`, kept as it is).

**Only active bookings count:**
- the check's `existing` query;
- the timeline's own bookings;
- the busy blocks from other workspaces.

**Deleting:**
- A booking also deletes its history (and its usage, Task 7).
- A workspace deletes its bookings' history (and its quotas, Task 7).

**Dry runs:** the same code path inside `ctx.write(dry_run=True)`, which flushes and then rolls back. The
`BookingWrite` gets `usage`, which is `[]` until Task 7 fills it.

- [ ] Write `test_statuses.py`:
  - **Create:** a type without approval gives `confirmed`; with approval, `requested`. Sending `confirmed` with
    approve allowed is fine; without it, 403. Sending `requested` on a type without approval gives `requested`.
    The draft carries `created_by` and `status` (a recording hooks object).
  - **Update:**
    - moving a confirmed booking of an approval type gives `requested`;
    - changing only the description keeps `confirmed` and raises `version`;
    - a type change to one without approval confirms a request;
    - sending `confirmed` on a move needs approve;
    - an inactive booking gives 409 `booking.inactive`;
    - a stale If-Match gives 412 before the 409.
  - **Actions:** each one's happy path; 409 `booking.invalid_transition` with `from`/`to` from every other status;
    403 without the action; 412 on a stale version; `version` + 1.
  - **History:**
    - the entries are in order, with user and comment;
    - comments are hidden from a third user who may not approve;
    - comments show to the creator and to an approver;
    - deleting the booking deletes the history;
    - cancelling keeps it.
  - **Counting:** declined and cancelled bookings don't count for capacity (a second booking fits), aren't busy
    blocks, aren't on the timeline, and don't trigger `overlap`.
  - **List:** filters by one status and by several; `status` alone works without a window.
  - **The Review Focus 3 case:** with `AllowAll`, a request stays `requested` after every kind of edit.
- [ ] Write `test_status_concurrency.py` (PostgreSQL): approve and cancel race on one booking behind a barrier.
  Exactly one succeeds; the other raises `Conflict` (`booking.invalid_transition`) or `Stale`.
- [ ] Write `test_dry_runs.py`:
  - a create dry run answers like the real call, and then nothing exists;
  - an update dry run changes nothing, and `version` stays;
  - a dry run that the rules refuse raises the same 422;
  - If-Match is honoured.
- [ ] Run → FAIL. Implement. Run the service suite on SQLite and PostgreSQL → PASS. Lint and pyright. Save progress.

### Task 7: Service — quotas, grants, allowances, usage, balances

**Files:**
- Source: `schemas.py`, `service/quota_usage.py` (new), `service/quotas.py` (new), `service/bookings.py`,
  `service/resources.py`, `service/workspaces.py`, `service/convert.py`, `service/context.py`,
  `service/__init__.py`.
- Tests: `tests/service/test_quotas.py`, `tests/service/test_quota_checks.py`,
  `tests/service/test_quota_concurrency.py` (PostgreSQL), `tests/service/test_quota_budget.py`.

**Consumes:** Tasks 2–6.

**Produces:**
```python
QuotaUnitName, QuotaPerName, QuotaPeriodName = Literal[...]               # the engine's values
class QuotaIn(_In): workspace_id; name; booking_type_ids: list[uuid.UUID] (1–50); unit; per; period
    year_start_month: int (1–12) = 1; allowance: NonNegativeAmount | None = None; on_exceed: OnViolation = "reject"
    description; metadata; external_id
class QuotaPatch(_Patch): every field of QuotaIn but workspace_id (unit and per only to their current value)
class QuotaOut(_Out): id, workspace_id, every field above, created_at, updated_at
class QuotaGrantIn(_In): subject: str = "" (≤ 255); amount: SignedAmount (≠ 0 not required); valid_from: LocalDate
    valid_until: LocalDate | None = None; note: str (≤ 2000) | None = None; metadata; external_id
class QuotaGrantPatch(_Patch): amount, valid_from, valid_until, note, metadata, external_id
class QuotaGrantOut(_Out): id, quota_id, subject, amount, valid_from, valid_until, note, metadata, external_id, created_at, updated_at
class QuotaAllowanceIn(_In): subject: str = ""; amount: NonNegativeAmount; valid_from: LocalDate
class QuotaAllowancePatch(_Patch): amount, valid_from
class QuotaAllowanceOut(_Out): id, quota_id, subject, amount, valid_from, created_at, updated_at
class ExpiringOut(_Out): amount: Number; on: date
class BalanceOut(_Out): subject; period_start; period_end; allowance: Number | None; granted; deducted; used
    requested; remaining; expiring: list[ExpiringOut]
class QuotaRecomputeIn(_In): subject: str | None = None; from_: LocalDate | None = Field(None, alias="from")
class QuotaRecomputeOut(_Out): bookings: int
class Quotas: list(workspace_id, *, external_id=None, limit, cursor); get; create; update; delete
    balances(id, *, day: date | None = None, subjects: Sequence[str] | None = None, limit=100, cursor=None) -> Page[BalanceOut]
    recompute(id, data: QuotaRecomputeIn) -> QuotaRecomputeOut
class QuotaGrants: list(quota_id, *, subject=None, limit, cursor); get; create(quota_id, data); update; delete
class QuotaAllowances: list(quota_id, *, subject=None, limit, cursor); get; create(quota_id, data); update; delete
SchedulerSession.quotas, .quota_grants, .quota_allowances
# quota_usage.py
def quotas_of(s, workspace_id: uuid.UUID, type_ids: Iterable[uuid.UUID]) -> list[Quota]
def quota_spec(quota: Quota) -> QuotaSpec
def usage_of(quotas: Sequence[QuotaSpec], booking: BookingSpec, calendars, tz) -> dict[str, dict[str, dict[date, Decimal]]]
def quota_checks(s, quotas, booking_id, stored: BookingSpec | None, candidate: BookingSpec, usage) -> list[QuotaCheck]
def write_usage(s, booking_id, usage) -> None;  def drop_usage(s, booking_id) -> None
def usage_out(quotas, usage) -> list[UsageOut];  def stored_usage(s, booking_id) -> dict[str, dict[str, dict[date, Decimal]]]
```

**Validation:**
- **Quota:**
  - types must be types of the workspace (`reference.not_found` with the path);
  - `unit` and `per` can't change (`value.invalid`, `reason: fixed`).
- **Subjects:**
  - per resource: a resource of the tenant (`reference.not_found`);
  - per user: 1–255 characters;
  - per workspace: `""` (`value.invalid`, `reason: subject`).
- **Grants:** `valid_until` can't be before `valid_from` (`value.invalid`, `reason: before_start`).
- **Allowances:** an allowance with the same subject and `valid_from` already exists (`value.invalid`,
  `reason: duplicate`).

**Permissions and locks:** writes need `workspace.admin` on the quota's workspace and lock the quota's row; reads need
`workspace.view`.

**Booking writes:**
- Lock the quotas of the old and the new type after the booking row and before the resources.
- In `_check`, compute `usage_of` with the resolved calendars and the workspace's zone, then put `quota_checks(...)`
  into the `BookingCheck`. The subjects are those of `stored` and of `candidate`. `others` are the subject's rows of
  other bookings, plus the deductions; `stored` are this booking's rows; the buckets come from `buckets(...)` over
  every date involved.
- After a successful check:
  - `write_usage` replaces the booking's rows;
  - decline, cancel and delete call `drop_usage`;
  - dry runs answer `usage_out` (or `stored_usage` when nothing was checked).

**Quota changes:**
- A change of `booking_type_ids` deletes the usage of bookings whose type left the quota, and writes the usage of
  active bookings of the types that joined. It uses today's calendars and re-checks nothing.
- **`recompute`:** for the quota's active bookings that have the subject (all of them when `subject` is None) and end
  after `from`, replace their rows dated `from` or later. Returns the number of bookings.

**Balances:**
- per resource: the workspace tree's resources;
- per user: the subjects of usage rows, grants and allowances;
- per workspace: `""`.

They're sorted, and paged with a text cursor (`encode_text_cursor` / `decode_text_cursor` in `context.py`). `day`
defaults to today in the workspace's zone. The `requested` part joins `os_booking.status`.

**Cascades:**
- deleting a quota deletes its grants, allowances and usage;
- deleting a workspace deletes its quotas with all of theirs;
- deleting a resource deletes its grants and allowances in per-resource quotas.

- [ ] Write `test_quotas.py`:
  - create, read, list and patch each entity;
  - every validation code with its path;
  - the cascades;
  - a change of the type list rewrites usage;
  - `recompute` after a part-timer's calendar changes;
  - balances: one subject, all subjects with pages, `day` defaulting to the clock's today, and the requested part;
  - another tenant's resource as a subject is `reference.not_found`.
- [ ] Write `test_quota_checks.py`, with "Annual leave" at 25 days a year per resource:
  - a request beyond what's left is 422 `quota.exceeded`, with path `("resources", 0)` and every param, including
    `resource_name`;
  - with `warn`, it's saved with the warning;
  - moving a vacation within the year doesn't break a full quota, and moving it from a full year into another full
    year does;
  - declining or cancelling frees the days;
  - `per: user` over two resources;
  - `per: workspace`;
  - `bookings` and `hours` units;
  - a grant added later frees an earlier over-quota amount in the balance;
  - dry runs answer `usage` per quota, subject and period (a vacation across New Year gives two entries).
- [ ] Write `test_quota_concurrency.py` (PostgreSQL), with a per-user quota of 1 booking: two creates by one user on
  two resources behind a barrier. Exactly one succeeds; the other gets `quota.exceeded`. Also a create and a grant
  write on the same quota at once: both finish (no deadlock).
- [ ] Write `test_quota_budget.py`: ten years of weekly vacations, inserted directly with their usage rows. One more
  create, with its quota check, takes under 3 seconds.
- [ ] Run → FAIL. Implement. Run the service suite on SQLite and PostgreSQL → PASS. Lint and pyright. Save progress.

### Task 8: API — routes, isolation, OpenAPI, client, messages

**Files:**
- Source: `api/routes/bookings.py`, `api/routes/quotas.py` (new), `api/app.py`, `api/routing.py`,
  `openapi.json`, `js/core/src/api/schema.ts`, `js/core/src/i18n/{en,de}.json`.
- Tests: `tests/api/test_approvals_api.py` (new), `tests/api/test_quotas_api.py` (new),
  `tests/api/test_tenant_isolation.py`, `tests/test_message_codes.py`.

**Routes:**
- **Bookings:**
  - `POST /v1/bookings?dry_run=true` answers 200, and its OpenAPI has the 200 response too;
  - `PATCH /v1/bookings/{id}?dry_run=true`;
  - `GET /v1/bookings?status=…` (repeatable);
  - `POST /v1/bookings/{id}/approve`, `/decline`, `/cancel`, with an optional `StatusChangeIn` body and `If-Match`.
    They answer `BookingOut` with an `ETag` (409 and 412 problems);
  - `GET /v1/bookings/{id}/history`.
- **Quotas:**
  - `GET`, `POST /v1/quotas`; `GET`, `PATCH`, `DELETE /v1/quotas/{id}`;
  - `GET /v1/quotas/{id}/balances` (`date`, repeatable `subject`, `limit`, `cursor`);
  - `POST /v1/quotas/{id}/recompute`.
- **Grants and allowances:**
  - `GET`, `POST /v1/quotas/{id}/grants` (`subject` filter); `GET`, `PATCH`, `DELETE /v1/quota-grants/{id}`;
  - `GET`, `POST /v1/quotas/{id}/allowances`; `GET`, `PATCH`, `DELETE /v1/quota-allowances/{id}`. The single `GET`
    is added for symmetry with grants.

New routes come after the existing ones, so `openapi.json` only grows.

**Messages (en and de):**
- `booking.inactive`, `booking.invalid_transition` and `quota.exceeded`, with `select`s for `hasResource`,
  `hasPeriod`, `status`, `from` and `to`;
- UI strings: `ui.approve`, `ui.decline`, `ui.cancel_booking`, `ui.pending`, `ui.comment`, `ui.back`,
  `ui.approve_title`, `ui.decline_title`, `ui.cancel_title`, `ui.bookings_count`.

- [ ] Write the API tests:
  - each new route: status code, `ETag`, problem codes and items;
  - a dry-run create answers 200 and saves nothing;
  - an action with no body, and one with a comment;
  - a body that isn't JSON is 415;
  - the balances' query parameters;
  - the isolation test gains every new route. A route it doesn't cover still fails the test.
- [ ] Run → FAIL. Implement. Then:
  - `just gen-client`, and `git diff --stat` shows only additions in `openapi.json`;
  - `uv run pytest open-scheduler/tests -q` → PASS on SQLite and PostgreSQL;
  - `test_message_codes` covers the new codes.

  Save progress.

### Task 9: `@open-scheduler/core` — status actions, pending mapping, quota messages

**Files:**
- Source: `js/core/src/timeline/controller.ts`, `js/core/src/timeline/mapping.ts`, `js/core/src/i18n/index.ts`,
  `js/core/src/index.ts`.
- Tests: `js/core/test/controller.test.ts`, `js/core/test/mapping.test.ts`, `js/core/test/i18n.test.ts`,
  `js/core/test/fixtures.ts`.

**Produces:**
```ts
export type StatusAction = 'approve' | 'decline' | 'cancel';
export type StatusResult = { ok: true; booking: Booking; shown: boolean } | Failure;
TimelineController.approve(id: string, comment?: string): Promise<StatusResult>
TimelineController.decline(id: string, comment?: string): Promise<StatusResult>
TimelineController.cancel(id: string, comment?: string): Promise<StatusResult>
export function isShown(status: Booking['status']): boolean      // requested or confirmed
// mapping: BookingEvent gains `status`; `cls` is 'os-pending' for requested bookings, '' otherwise
```

**Behaviour:**
- **Sending:** each action sends `If-Match` with the known version, and a body only when there's a comment.
- **On success:** a shown status updates the known booking, and any other forgets it.
- **On failure:** the problem, as with `update`.
- **`t()`:**
  - for `quota.exceeded`, `available` and `used` are written as amounts in the quota's unit:
    - `days` and `hours`/`working_hours` through `Intl.NumberFormat` with the units `day` and `hour`, long;
    - `bookings` through `ui.bookings_count`;
  - `period_start` and `period_end` are dates formatted in UTC (they're calendar dates);
  - it adds `hasPeriod` and `hasResource`.

- [ ] Write the tests:
  - each action's request (path, header, body) and its result for 200, 403, 409 and 412;
  - `known()` after approve and after decline;
  - `mapping` for requested and confirmed bookings;
  - `quota.exceeded` in en and de, with and without a period and a resource, and in each unit;
  - `booking.inactive` and `booking.invalid_transition`.
- [ ] Run `pnpm -C core test` → FAIL. Implement. Run → PASS, with `pnpm -C core test:zones` and `pnpm lint`. Save
  progress.

### Task 10: `<os-timeline>` — pending requests and their actions

**Files:**
- Source: `js/elements/src/os-timeline.ts`, `js/elements/src/status.ts` (new: which items a status offers, and the
  dialog texts), `js/elements/src/comment.ts` (new: the dialog), `js/elements/src/styles.css`,
  `js/elements/src/events.ts`.
- Tests: `js/elements/test/status.test.ts`.

**Produces:**
- **`status.ts`:** `statusItems(status) -> { approve: boolean; decline: boolean; cancel: boolean }` and
  `dialogTexts(action, t)`.
- **`comment.ts`:** `askComment(host, texts) -> Promise<{ comment?: string } | null>`, a `<dialog>` with an optional
  comment of at most 2,000 characters, a confirm button and Back. `null` means the user backed out.
- **The menu:** the event menu gains `approveBooking`, `declineBooking` and `cancelBooking`:
  - `processItems` sets their texts (current locale) and hides them by `statusItems`;
  - busy blocks still get no menu;
  - Delete stays.
- **An action:** ask for the comment, then call the controller.
  - On failure, show the toast.
  - On success, a shown booking goes through `#applyBooking`. Any other booking leaves the event and assignment
    stores.
  - Either way, `os-booking-saved` fires with `{ booking, warnings: [], created: false }`.
- **The look:**
  - `.os-pending` bars are hatched and lighter;
  - the tooltip adds "Waiting for approval";
  - the edits of part A (drag, resize, editor) apply the server's status, so a confirmed vacation that's moved
    turns pending.

- [ ] Write `status.test.ts`: which items each status offers, and the texts for each action in en and de.
- [ ] Run `pnpm -C elements test` → FAIL. Implement. Run → PASS. `pnpm lint`, `pnpm -C elements build`. Record what
  the menu items and `cls` need in `docs/bryntum.md`. Save progress.

### Task 11: Demo, end-to-end tests, docs

**Files:**
- Source: `examples/fastapi/src/demo_host/{hooks,seed}.py`, `examples/fastapi/README.md`,
  `docs/getting-started.md`, `docs/roadmap.md`, `docs/specs/2026-12-02-m1-walking-skeleton.md` (notes that point to
  M2 part B), `docs/bryntum.md`.
- Tests: `examples/fastapi/tests/test_seed.py`, `examples/fastapi/tests/test_app.py`,
  `js/e2e/tests/{helpers.ts,approvals.spec.ts,editor.spec.ts}`, `python/open-scheduler/tests/test_docs.py`.

**Demo (§11 B):**
- **Hooks:** `booking.approve` is allowed only for Alice; everything else stays allowed.
- **Vacation:** `approval: required`.
- **"Annual leave":**
  - a quota of 25 days a year per resource;
  - Chris gets an allowance of 15 from Jan 1 of the sample's year;
  - Alice gets a grant of 3, valid Jan 1 – Mar 31 of the next year, with the note "Carried over".
- **Seeded vacations:** they're `confirmed`, made by the seed user, which has no hooks.
- **Bob's request:** a `requested` vacation, made in Bob's own session, Monday to Friday three weeks after the
  sample's Monday.
- **The seed command:** prints the quota and the open requests.

**End to end:**
- `approvals.spec.ts`:
  - Bob's request is hatched, and its tooltip says it waits for approval;
  - Alice approves it from the menu with a comment. The bar turns solid, and the API history lists `requested` by
    Bob, then `confirmed` by Alice with the comment;
  - a request Alice declines from the menu leaves the timeline;
  - signed in as Bob, Approve on his own request shows the refusal, and the bar stays hatched;
  - Cancel on a confirmed booking leaves the timeline.
- `editor.spec.ts` (part A's deferred minor):
  - an allocation (day type) saved from the editor keeps whole days;
  - the lab booking's time fields step by 30 minutes;
  - a half-day vacation edited in the editor saves at noon.

**Docs:**
- **`getting-started.md`:** a new section 6, "Approvals and quotas", with two runnable examples:
  - a type with approval, a request, a host's `authorize` that refuses self-approval, approving with a comment, and
    the history;
  - "Annual leave" with a carry-over grant, a refused request with its numbers, and the balance.

  The Timeline section becomes 7. `test_docs` expects 9 blocks.
- **README:** the new sample data and things to try (approve and decline as Alice, a refusal as Bob, a dry run with
  `curl`, balances).
- **Roadmap:** the M2 status.

- [ ] Write the tests:
  - `test_seed.py`: the quota, the grant, Bob's request, and Alice's balance on Jan 15 of the next year (remaining
    28 minus her usage in it, and `expiring` 3 on Mar 31);
  - `test_app.py`: Bob can't approve, Alice can;
  - the end-to-end specs;
  - `test_docs`.
- [ ] Run → FAIL. Implement. Then `just lint`, `just test`, the PostgreSQL suites (15, 17, 19), `just e2e`, the
  drift checks → PASS. Save progress.

---

## After the last task

1. Prepare the review package from the working tree: `git diff HEAD`, the list of new files, and their contents.
2. Dispatch the Fable reviewer with:
   - this plan;
   - the spec;
   - the Review Focus, verbatim;
   - the ledger's rulings.
3. Re-grade the findings. Fix the Critical and Important ones in one TDD pass; Minors go to the ledger.
4. Run the whole suite again.
5. Commit the batch as tony158 straight to `main`, push, and watch CI.
