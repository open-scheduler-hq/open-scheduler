# M2: Rules engine in depth

> **Status:** spec (2026-12-02), not yet reviewed. Part of the [v1 roadmap](../roadmap.md). It builds on
> [M1](2026-12-02-m1-walking-skeleton.md) and doesn't repeat it; the overall design is in
> [`CLAUDE.md`](../../CLAUDE.md).

## 1. Goal and scope

M2 turns M1's capacity check into a rules engine that knows about time: when resources work, which days are holidays,
which bookings need someone's approval, how much of an allowance is left, and which bookings repeat. As in M1,
everything works through the API, without HTTP, and as plain engine functions, and every rule has property-based tests.

### 1.1 In scope

- **Time zones:** a reference zone per workspace, ISO 8601 durations, and fixed answers for local times that don't
  exist or exist twice.
- **Availability:** calendars with weekly working hours that can change over time, public holidays by country and
  region, dated exceptions, and inheritance; calendars on resource types and resources; blocked periods.
- **Booking-type rules:** granularity (minutes, half days, days), minimum and maximum length, minimum notice, maximum
  advance, working time.
- **Approval states:** requested, confirmed, declined, cancelled, with a history.
- **Quotas and allowances:** per resource, user or workspace, per period, with grants that have their own validity
  (carry-over, adjustments).
- **Recurrence:** series that the server expands into ordinary bookings.
- **Timeline:** a display time zone, non-working time, blocked periods, a today line, snapping to the type's grid,
  pending requests with approve, decline and cancel.
- **The `validate_booking` hook** takes one object, so it can grow; every built-in rule goes through it.

### 1.2 Out of scope

| Not in M2 | Comes in |
|---|---|
| A ready-made permission model (who may approve, book for others, see details elsewhere); a "booked for" user apart from the creator; a way around rules for admins | M3 |
| Domain events, email about requests and decisions, webhooks | M3, M7 |
| Rule kinds from plugins inside a type's `rules` list | M4 |
| Forms for calendars, quotas and series; a booking form with half-day pickers and recurrence; balances on screen; a year view; the utilization row | M5 |
| Template policies built on M2: pro-rating formulas, a yearly carry-over job, two-stage approval, substitute approvers, "max N away" limits, bridge-day suggestions | M8 |
| Series without an end, hourly rules, keeping an occurrence's own changes when its series changes | later |

### 1.3 Two parts

M2 is too big for one careful review, so it ships in two parts. Each part has its own plan, its own review of the whole
branch and its own merge into `main`.

| Part | Delivers |
|---|---|
| **A: availability and rules** | time zones (§2), calendars (§3), booking-type rules, granularity and blocked periods (§4), the new hook (§8); on the timeline: display zone, non-working time, blocked periods, today line, snapping (§10.1–10.5) |
| **B: approvals, quotas, recurrence** | statuses and history (§5), quotas, grants and balances (§6), series (§7); on the timeline: pending requests and their actions, occurrences (§10.6) |

### 1.4 Done when

Part A, in the demo (`just demo`):

1. The lab's timeline shades nights, weekends and Bavarian public holidays, and names a holiday on hover. Dragging a
   microscope booking into the night snaps back with "outside working hours".
2. Vacations snap to half days and show at their true width; one dropped into the year-end blocked period is saved with
   a warning.
3. The timeline shows the workspace's time zone, with a line at the current time; the `time-zone` attribute switches
   the display.
4. The getting-started guide shows calendars with inheritance and booking-type rules, through the API and without HTTP.

Part B:

5. A vacation request is drawn as pending; someone who may approve approves or declines it from its menu, and the
   history records who did it, when and why.
6. Alice has 25 days plus 3 carried-over days usable until March 31. A request beyond what's left is rejected with the
   numbers in the message, and the balance shows what's left and what runs out when.
7. A weekly microscope series over 10 weeks, one of them already taken: by default it's rejected and that week is
   listed; with `on_conflict: skip`, the other 9 are booked.
8. All tests and CI checks pass, on SQLite and PostgreSQL.

## 2. Time

### 2.1 Time zones

- `os_workspace` gets `time_zone`, an IANA name such as `Europe/Berlin`, default `UTC`. It's the workspace's
  **reference zone**: day and half-day boundaries (§4.1), rule durations (§2.2), quota periods and usage dates (§6),
  series without a zone of their own (§7) and the timeline's default display (§10.2) use it.
- Calendars have their own zone (§3.1).
- Times are still stored and returned in UTC (M1 §2.1).
- A zone must be one that Python's `zoneinfo` knows (`time.unknown_zone`). The `tzdata` package is a dependency, so
  every platform knows the same zones.
- Changing a workspace's zone doesn't move existing bookings; day bookings made before may then sit off the grid.

### 2.2 Durations

Rules use ISO 8601 durations, `P[n]Y[n]M[n]W[n]D[T[n]H[n]M[n]S]`, with whole non-negative numbers and at least one
part: `PT30M`, `P2D`, `P6M`. Adding one to a time works the way calendars do: years, months, weeks and days move the
**local date** in the reference zone and keep the local time; hours, minutes and seconds are then added as elapsed
time. So `P1D` from 09:00 is 09:00 the next day even across a DST change, while `PT24H` is exactly 24 hours. A month
added to January 31 gives the last day of February. A duration longer than 10 years, measured from 2001-01-01 00:00
UTC, is invalid (`value.invalid`).

### 2.3 Local times that don't exist or exist twice

Where a local date and time become a UTC time (calendars, day boundaries, series):

- a local time inside a DST gap (02:30 when clocks jump from 02:00 to 03:00) moves forward by the gap, to 03:30;
- a local time that occurs twice (when clocks go back) means the first one.

This is what Python's `zoneinfo` does with `fold=0`, and what RFC 5545 prescribes.

## 3. Calendars and availability

### 3.1 Calendars

A calendar says when something works. It's a main entity (`description`, `metadata`, `external_id`; M1 §2.1) that
belongs to the tenant, like resources.

| Column | Meaning |
|---|---|
| `name` | 1–200 characters |
| `parent_id` | a calendar to inherit from (§3.2), or empty |
| `time_zone` | an IANA zone; inherited when empty, but a calendar without a parent must have one (`value.invalid`) |
| `weeks` | the weekly working hours, which can change over time (below); empty = inherited, or around the clock for a calendar without a parent |
| `holidays` | public-holiday regions, e.g. `[{"country": "DE", "subdivision": "BY"}]`; up to 10 |
| `exceptions` | dated overrides, `[{"start_date", "end_date", "hours", "name"}]`; up to 2,000 |

`weeks` is a list of patterns, each in force from a date:

```json
[
  {"from": null, "days": {"mon": [{"start": "09:00", "end": "17:00"}], "tue": [{"start": "09:00", "end": "17:00"}]}},
  {"from": "2027-01-01", "days": {"mon": [{"start": "09:00", "end": "13:00"}]}}
]
```

- Exactly one pattern has `"from": null` and applies before all others; the other `from` dates differ from each other
  (`calendar.duplicate_week`). A date uses the pattern with the latest `from` that isn't after it. Up to 50 patterns.
- `days` keys are `mon` … `sun`; a day that's left out doesn't work. A day has up to 10 intervals of local time,
  `HH:MM`, with `start` before `end` and `end` at most `24:00`, sorted and not overlapping (`calendar.hours_overlap`).

Holidays come from the open-source [`holidays`](https://pypi.org/project/holidays/) library (MIT). A region is a
country code (ISO 3166-1 alpha-2) and optionally a subdivision code, as the library lists them
(`calendar.unknown_region`). Its public holidays are whole days off.

An exception covers `start_date` to `end_date`, both included (local dates). Its `hours` replace the working hours of
those dates, in the same format as a day in `weeks`; `[]` means closed. `name` (up to 200 characters) shows on the
timeline. Exceptions of one calendar don't overlap (`calendar.exceptions_overlap`). They're for company days off, a
short Christmas Eve, a working Saturday or a closed lab.

### 3.2 Inheritance

A calendar with a parent:

- uses its own `time_zone`, or else its nearest ancestor's that has one;
- uses its own `weeks` if it has any, or else its nearest ancestor's (so a part-timer's calendar sets only `weeks`);
- has the holidays of itself and all its ancestors;
- has its ancestors' exceptions, overridden date by date by those nearer to it.

Cycles are rejected (`calendar.cycle`), and a chain is at most 5 calendars long (`calendar.too_deep`), whenever a
calendar is created or its parent changes.

### 3.3 Working time

For a local date, in this order: an exception that covers it gives its hours (kind `exception`, with its name);
otherwise a holiday makes it a day off (kind `holiday`, with the holiday's name); otherwise the week pattern in force
gives the hours, and the rest of the day is kind `off`. A calendar without any pattern works 00:00–24:00 on days
without a holiday or exception.

A calendar's **working time** in a window is the set of UTC intervals where it works: local times become UTC times as
in §2.3, `24:00` means the next day's 00:00, and intervals that touch are merged. Its **non-working time** is the rest
of the window, as segments with a `kind` (`off`, `holiday` or `exception`) and a `name` (empty for `off`); adjacent
segments with the same kind and name are merged, so a weekend is one segment.

Holiday names are in the language asked for (§10.1) when the library has it, otherwise in the library's default for
that country.

### 3.4 Which calendar a resource uses

`os_resource_type` and `os_resource` get an optional `calendar_id`. A resource uses its own calendar, otherwise its
type's, otherwise none. A resource without a calendar works all the time. A resource has the same calendar in every
workspace.

### 3.5 What working time does

- the `working_time` rule (§4.2)
- quota usage in days and hours (§6.2)
- non-working time on the timeline (§10)

It **doesn't change capacity**: the capacity check (M1 §3) is unchanged and looks at all time, so a 60 % allocation
over a weekend still counts 60 % on the weekend.

### 3.6 API

`GET`, `POST /v1/calendars`; `GET`, `PATCH`, `DELETE /v1/calendars/{id}`; and
`GET /v1/calendars/{id}/working-time?from=&to=&locale=`, which returns
`{"working": [{"start", "end"}], "non_working": [{"start", "end", "kind", "name"}]}` for a window of up to 400 days
(the calendar as resolved, with inheritance). Writing needs `tenant.admin`; reading needs a signed-in user, like
resources. The list filters by `external_id`. Deleting a calendar fails with `calendar.in_use` while a resource, a
resource type or another calendar uses it.

## 4. Booking rules

### 4.1 Granularity and half days

Booking types get:

| Column | Values | Meaning |
|---|---|---|
| `granularity` | `any` (default), `minute`, `half_day`, `day` | where bookings may start and end, in the workspace's zone |
| `minute_step` | 1–1440, default 1 | with `minute`: start and end fall on a multiple of this many minutes after local midnight (15 → :00, :15, :30, :45); ignored otherwise |

- `any`: no restriction, as in M1.
- `minute`: whole minutes, on the step.
- `half_day`: local 00:00 or 12:00. A morning runs 00:00–12:00 and an afternoon 12:00–24:00, so a half day is drawn
  at its true width.
- `day`: local 00:00. A booking of December 24 runs from December 24 00:00 to December 25 00:00.

A start or end off the grid is rejected with `booking.misaligned` (params `granularity`, `minute_step`,
`time_zone`). Where local midnight or noon doesn't exist, §2.3 applies.

### 4.2 Rules

Booking types get `rules`: a list of up to 20 rules, each with a `kind` and `on_violation` (`reject` or `warn`):

| `kind` | Settings | Broken when | Code |
|---|---|---|---|
| `duration` | `min`, `max` (durations; at least one) | `end` is earlier than `start + min`, or later than `start + max` | `booking.too_short`, `booking.too_long` |
| `notice` | `min`, `max` (durations; at least one) | `start` is earlier than `now + min` (too little notice), or later than `now + max` (too far ahead) | `booking.too_soon`, `booking.too_far_ahead` |
| `working_time` | `scope`: `entire` or `endpoints` | `entire`: part of the booking lies outside a resource's working time; `endpoints`: its start or its end does (ending exactly at closing time is fine) | `booking.outside_working_time` |

- Durations are added in the workspace's zone (§2.2). `min` may not be greater than `max`, measured from 2001-01-01
  00:00 UTC (`value.invalid`).
- A kind may appear more than once: a warning above 4 hours and a rejection above 8.
- The params carry the setting; for `working_time`, also the resource and the first stretch outside working time.
- `reject` makes the request fail with 422 and the code; `warn` saves the booking and returns the code as a warning
  (§8.1).
- In M2 nobody can get around a rule; M3's permission model can add a way for admins.

Examples: a microscope is booked in 30-minute steps, for 30 minutes to 8 hours, at least 1 hour and at most 90 days
ahead, within the lab's hours. A laptop loan starts and ends while the counter is open (`endpoints`). A vacation is
booked in half days, with no time rules.

### 4.3 When the rules run

- On create, every rule runs.
- On update, a rule runs only when the update changes what it looks at: granularity and `duration` when the start or
  the end changes, `notice` when the start changes, `working_time` when the times or the resources change, and all of
  them when the type changes.
- `working_time` and blocked periods (§4.4) look only at **the time the update adds**: per resource, the new range
  minus the stored one. A resource the booking didn't have before adds its whole range, and a type change adds
  everything. Moving the end of a booking that already reaches outside working time doesn't fail for the part that was
  there before. This is M1's rule that an update is rejected only for what it adds (M1 §3.3).
- Changing a type's rules doesn't re-check existing bookings.

### 4.4 Blocked periods

A blocked period stops bookings in a workspace for a while: the lab is closed for renovation, or there's no vacation
during the year-end closing. It's a main entity:

| Column | Meaning |
|---|---|
| `workspace_id` | its workspace |
| `name` | 1–200 characters, shown on the timeline and in the message |
| `start`, `end` | the period, `[start, end)` |
| `booking_type_ids` | the types it stops; empty = every type of the workspace |
| `node_ids` | the parts of the tree it covers: a node covers its own resource and every resource below it; empty = the whole tree |
| `on_violation` | `reject` or `warn` |

A booking breaks it when its type is stopped and some of the time it adds (§4.3) on a covered resource lies in the
period: `booking.blocked` (params `blocked_period_id`, `name`, `start`, `end`). Ids are checked when the period is
saved (`reference.not_found`); ids of types or nodes deleted later are ignored.

API: `GET /v1/blocked-periods?workspace_id=&from=&to=` (the window is optional), `POST /v1/blocked-periods`, and
`GET`, `PATCH`, `DELETE /v1/blocked-periods/{id}`. Writing needs `workspace.admin`, reading `workspace.view`.

## 5. Approval (part B)

### 5.1 Statuses

Booking types get `approval`: `none` (default) or `required`. Bookings get `status`:

| Status | Meaning | Counts for capacity, busy blocks and quotas | On the timeline |
|---|---|---|---|
| `requested` | waiting for a decision | yes: a request holds its place | drawn as pending |
| `confirmed` | approved, or needs no approval | yes | as usual |
| `declined` | turned down | no | hidden |
| `cancelled` | withdrawn | no | hidden |

Bookings from before M2 become `confirmed`.

### 5.2 How a booking's status changes

- **Create:** a type without approval gives `confirmed`. A type with approval gives `confirmed` when `authorize` allows
  `booking.approve` on the draft (for example an approver's own booking, if the host allows that), and `requested`
  otherwise. A request may also send `status`: `requested` always works; `confirmed` on a type with approval needs
  `booking.approve`, and gets 403 without it.
- **Update:** changing the times, resources, amounts or type of a `confirmed` booking whose new type needs approval
  sets it back to `requested`, unless `authorize` allows `booking.approve` on the new draft. Changing the description,
  fields or metadata keeps the status. `status` can be sent as on create. Declined and cancelled bookings can't be
  changed (409 `booking.inactive`), only deleted.
- **Approve** (`requested` → `confirmed`) and **decline** (`requested` → `declined`) need `booking.approve` on the
  booking; **cancel** (`requested` or `confirmed` → `cancelled`) needs `booking.cancel`. Each takes an optional comment
  of up to 2,000 characters and `If-Match`. Any other starting status gives 409 `booking.invalid_transition` (params
  `from`, `to`). Approving runs no check, because the request already counted (§5.1).
- Every status change raises `version`.

`booking.approve` is asked as a plain question during create and update: a host that doesn't want people to approve
their own requests answers no when the draft's resource is the user, or when the user is the creator. The
getting-started guide shows how.

### 5.3 History

`os_booking_status_change` keeps every status a booking has had: `booking_id`, `status`, `comment`, `user_id` and
`created_at`, written in the same transaction as the change, starting with the first status.
`GET /v1/bookings/{id}/history` lists them, oldest first (`workspace.view`). Deleting a booking deletes its history.

### 5.4 API

`POST /v1/bookings/{id}/approve`, `/decline` and `/cancel`, each with an optional `{"comment": "…"}`, return the
booking. The booking list filters by `status` (repeatable). It still needs `workspace_id`, plus at least one of: a
window (`from` and `to`), `external_id`, `series_id` or `status`. "Every open request" is
`?workspace_id=…&status=requested`.

## 6. Quotas and allowances (part B)

### 6.1 Quotas

A quota limits how much the bookings of some types may use per period. It's a main entity of a workspace:

| Column | Meaning |
|---|---|
| `name` | 1–200 characters, e.g. "Annual leave" |
| `booking_type_ids` | the types that use it: one or more types of the workspace |
| `unit` | `days`, `hours` or `bookings` (§6.2) |
| `per` | whose balance: `resource` (each resource of a booking, e.g. a person's vacation), `user` (the booking's creator, e.g. a borrower's microscope hours) or `workspace` (one balance for everyone) |
| `period` | `year`, `quarter`, `month`, `week` (Monday to Sunday), `day`, or `none` (one balance for all time); periods follow the workspace's zone |
| `year_start_month` | 1–12, default 1: the month years and quarters start in, for fiscal or leave years |
| `allowance` | what each subject gets per period (≥ 0), or empty for "only what grants give" |
| `on_exceed` | `reject` or `warn` |

### 6.2 Usage

Requested and confirmed bookings of the quota's types use it, counted per local date in the workspace's zone:

- `bookings`: 1, on the date the booking starts.
- `hours`: the booking's working time (§3.3) on that date, in hours. For `per: user` and `per: workspace`, a moment
  counts when any of the booking's resources works then.
- `days`: per date, in this order: 0 if the date has no working time (a weekend, a holiday, a part-timer's day off);
  1 if the booking covers the whole date; 0.5 if it covers exactly the morning (00:00–12:00) or the afternoon
  (12:00–24:00) and there's working time in that half (else 0); otherwise the share of that date's working time the
  booking covers (2 of 8 hours = 0.25), rounded to 4 decimal places.

For `per: resource`, every resource of a booking is a subject of its own, with its own calendar.

### 6.3 Buckets and grants

What a subject may use comes in **buckets**, each with an amount and the dates it's valid on:

- the quota's `allowance`, once per period, valid for that period;
- **grants**: `os_quota_grant` rows with `quota_id`, `subject` (a resource id, a user id, or empty for
  `per: workspace`), `amount`, `valid_from` and `valid_until` (dates, both included; an empty `valid_until` never
  ends), a `note` of up to 2,000 characters, and `metadata` and `external_id`.

A grant with a negative amount is a **deduction**: it uses its amount on `valid_from`, the way a booking would. Three
days carried over into 2027 and usable until March 31 are a grant of 3, valid 2027-01-01 to 2027-03-31. Someone who
joins in July gets a deduction for the part of the year before. A correction is a grant or a deduction.

Usage is taken from buckets date by date, in date order. Each date takes from the valid bucket that runs out first,
so carried-over days are used up before they expire; ties go to the bucket that started first, then to the period's
allowance before grants, then to older grants. Usage that
no valid bucket can take is **over quota**.

### 6.4 The check

When a booking is created, or an update changes its times, resources, amounts or type, every quota of its old and its
new type is evaluated for every subject the booking has before or after the change. The subject's whole history for
that quota is replayed twice: once with the booking as stored (or without it, on a create), and once as it would be
saved. The booking breaks the quota when it **raises** the amount over quota.

- `reject` → 422 `quota.exceeded`; `warn` → the warning `quota.exceeded`.
- Params: `quota_id`, `name`, `subject`, `unit`, the first period over quota (`period_start`, `period_end`; empty for
  `period: none`), and that period's `available` (the amounts of its buckets) and `used`.
- Changing a quota or a grant doesn't re-check bookings.

### 6.5 Balances

`GET /v1/quotas/{id}/balances?date=&subject=` (`subject` repeatable; `date` defaults to today in the workspace's zone)
returns one entry per subject, for the period that contains `date`:

| Field | Meaning |
|---|---|
| `period_start`, `period_end` | the period (empty for `period: none`) |
| `allowance` | the quota's allowance for it |
| `granted`, `deducted` | the subject's grants and deductions that count in it |
| `used`, `requested` | the usage of its bookings in the period; `requested` is the part still waiting for a decision |
| `remaining` | what the buckets valid on `date` still hold after all usage of the period, minus anything over quota |
| `expiring` | `[{"amount", "on"}]`: what's left in buckets that run out before the period ends |

Without `subject`, it returns every resource in the workspace's tree (`per: resource`), every user with bookings or
grants in the quota (`per: user`), or the one balance (`per: workspace`).

### 6.6 API

`GET /v1/quotas?workspace_id=`, `POST /v1/quotas`, `GET`, `PATCH`, `DELETE /v1/quotas/{id}` (deleting a quota deletes
its grants); `GET`, `POST /v1/quotas/{id}/grants` (filter `subject`); `GET`, `PATCH`, `DELETE /v1/quota-grants/{id}`;
and the balances. Writing needs `workspace.admin`, reading `workspace.view`.

## 7. Recurrence (part B)

### 7.1 Series

A series is a booking that repeats. It stores a template and a rule; the server **expands** it into ordinary bookings,
its **occurrences**, which then behave like any other booking: each is checked, counted, approved and shown on its own.

`os_booking_series` is a main entity: `workspace_id`, `booking_type_id`, `rule`, `time_zone` (default: the
workspace's), `start` and `end` (those of the first occurrence; their local times set the pattern), its resources
(`os_booking_series_resource`, like a booking's), `fields`, `created_by`, `version`, and `excluded` (the occurrences
taken out of the series). Bookings get `series_id` and `recurrence_id`: the occurrence's start as the rule produced it,
which keeps identifying the occurrence after it's moved.

### 7.2 The rule

`rule` is an RFC 5545 `RRULE` value, such as `FREQ=WEEKLY;BYDAY=MO,WE;COUNT=10`:

- `FREQ` is `DAILY`, `WEEKLY`, `MONTHLY` or `YEARLY`. The rule has `COUNT` or `UNTIL` (a date, or a UTC time ending in
  `Z`). Anything else, or a rule Python's `dateutil` (BSD licence) can't read, is `series.invalid_rule`.
- At most 500 occurrences, the last one starting within 3 years of the first (`series.too_long`). A rule that gives no
  occurrence is `series.empty`.
- Occurrences keep their local start time and their local length across DST: 09:00–11:00 stays 09:00–11:00 local time
  (§2.3).

### 7.3 Creating

`POST /v1/series` takes a booking's fields plus `rule`, `time_zone` and `on_conflict`: `fail` (default) or `skip`. Each
occurrence is authorized (`booking.create`) and checked like a new booking, in date order, with the earlier ones
already counting.

- `fail`: if any occurrence is rejected, nothing is saved: 409 `series.rejected`, whose `occurrences` lists every
  rejected occurrence with its start and its problem.
- `skip`: rejected occurrences go into `excluded`, and the response lists them in `skipped`. If none is left, it's 409
  `series.rejected` too.
- Warnings come per occurrence.

### 7.4 Changing

- **One occurrence:** `PATCH`, `DELETE` and the status actions on the booking, as usual. Cancelling or deleting an
  occurrence adds it to `excluded`.
- **From now on:** `PATCH /v1/series/{id}` (with `on_conflict` and `If-Match`) changes the template or the rule. The
  occurrences that haven't started are recomputed: an occurrence with the same `recurrence_id` is updated in place (its
  id and history stay; changes made to it alone are overwritten), new ones are created, and ones that no longer occur
  are deleted. Excluded ones stay out, and occurrences that have started are left alone.
- **This one and the rest:** `POST /v1/series/{id}/split` with `{"at": recurrence_id}` ends the series before that
  occurrence and starts a new series there with the same template, which can then be changed. It returns the new series.
- **Ending it:** `DELETE /v1/series/{id}` deletes the occurrences that haven't started, and the series; earlier ones
  stay as plain bookings.
- `POST /v1/series/{id}/approve`, `/decline` and `/cancel` act on every occurrence that hasn't started and is in a
  status the action applies to.

### 7.5 API

`GET /v1/series?workspace_id=`, `POST /v1/series`, `GET`, `PATCH`, `DELETE /v1/series/{id}`,
`POST /v1/series/{id}/split` and the three actions. The booking list filters by `series_id`. Reading needs
`workspace.view`; every occurrence a write creates, changes or deletes is authorized with the booking actions.

## 8. The check, end to end

### 8.1 Order

M1's order of checks (M1 §4.7) stays. Its step 7 becomes:

1. field checks and tree rules → 422;
2. the `validate_booking` findings: if any **rule** finding rejects (granularity, booking-type rules, blocked periods,
   quotas, and plugins' rule findings), 422 with all of them; otherwise, if any **conflict** finding rejects (the
   capacity check), 409 `booking.conflict`; otherwise the booking is saved and every warning is returned.

### 8.2 The hook

`validate_booking(check: BookingCheck) -> list[Finding]` replaces M1's three arguments. `BookingCheck` is a frozen
object, so later milestones can add fields without breaking plugins:

| Field | Holds |
|---|---|
| `candidate`, `stored` | the booking as it would be saved, and as stored (None on a create); `BookingSpec` gains the type id, the creator and (part B) the status |
| `existing`, `capacities` | as in M1: the bookings that overlap it on its resources, and its resources' capacities |
| `booking_type` | the type's granularity, step and rules |
| `calendars` | per resource, its resolved calendar, or None |
| `time_zone`, `now` | the workspace's zone and the current time |
| `blocked_periods` | the workspace's blocked periods that overlap the booking, with the resources they cover |
| `quotas` (part B) | each quota of the old and new type, with every subject's other usage and buckets |

`Finding` gets `kind`: `conflict` (the default, as in M1: 409 when it rejects) or `rule` (422). The capacity check, the
booking-type rules, the blocked periods and the quotas are each a built-in plugin on this hook. A plugin written for
M1's signature has to be updated; hooks are experimental during 0.x (M1 §4.8).

### 8.3 Locks

Writes lock in one order: workspace rows (tree writes), the series row, booking rows (by id), quota rows (by id; every
quota of the old and new type), resource rows (by id). A write to one occurrence that changes its series (cancelling or
deleting it adds it to `excluded`) locks the series row before the booking's. Writing a quota or a grant locks the
quota's row. The quota
lock makes two requests by the same user on different resources take turns, which per-user quotas need. SQLite runs
one write at a time anyway (M1 §3.5).

### 8.4 Time and caches

The service takes a clock (`create_app(..., clock=…)`, `Scheduler(..., clock=…)`) that returns the current UTC time
by default, so tests can fix "now". Holidays are computed per region, year and language and cached in the process.

## 9. API summary

| What | Endpoints |
|---|---|
| Calendars (A) | `GET`, `POST /v1/calendars`; `GET`, `PATCH`, `DELETE /v1/calendars/{id}`; `GET /v1/calendars/{id}/working-time` |
| Blocked periods (A) | `GET`, `POST /v1/blocked-periods`; `GET`, `PATCH`, `DELETE /v1/blocked-periods/{id}` |
| Booking actions (B) | `POST /v1/bookings/{id}/approve`, `/decline`, `/cancel`; `GET /v1/bookings/{id}/history` |
| Quotas (B) | `GET`, `POST /v1/quotas`; `GET`, `PATCH`, `DELETE /v1/quotas/{id}`; `GET /v1/quotas/{id}/balances` |
| Grants (B) | `GET`, `POST /v1/quotas/{id}/grants`; `GET`, `PATCH`, `DELETE /v1/quota-grants/{id}` |
| Series (B) | `GET`, `POST /v1/series`; `GET`, `PATCH`, `DELETE /v1/series/{id}`; `POST /v1/series/{id}/split`, `/approve`, `/decline`, `/cancel` |

Changed records: workspaces get `time_zone`; resource types and resources `calendar_id`; booking types `granularity`,
`minute_step`, `rules` and (B) `approval`; bookings (B) `status`, `series_id` and `recurrence_id`. The timeline gets
`non_working` and `blocked_periods` (§10.1). New `authorize` actions (B): `booking.approve` and `booking.cancel`.
Every new route is in the tenant-isolation test (M1 §8), which fails for a route it doesn't cover.

Deleting: a workspace also deletes its blocked periods and (B) its quotas with their grants, and its series. (B) A
booking type that a series uses is `booking_type.in_use`, and a resource in a series' template is `resource.in_use`,
as with bookings. Ids of deleted types and nodes left in quotas and blocked periods are ignored.

New codes:

| Kind | Codes |
|---|---|
| 409 problems | `calendar.in_use`; (B) `booking.inactive`, `booking.invalid_transition`, `series.rejected` |
| 422 items | `time.unknown_zone`; `calendar.duplicate_week`, `calendar.hours_overlap`, `calendar.exceptions_overlap`, `calendar.unknown_region`, `calendar.cycle`, `calendar.too_deep`; `booking.misaligned`, `booking.too_short`, `booking.too_long`, `booking.too_soon`, `booking.too_far_ahead`, `booking.outside_working_time`, `booking.blocked`; (B) `quota.exceeded`, `series.invalid_rule`, `series.too_long`, `series.empty` |
| Warnings | each rule code above when its `on_violation` is `warn`; (B) `quota.exceeded` |

Each code has an English and a German message (M1 §6.4; a test checks it).

## 10. Timeline

### 10.1 The timeline API

`GET /v1/workspaces/{id}/timeline?from=&to=&locale=` adds:

- `non_working`: `[{"calendar_id", "start", "end", "kind", "name"}]` for every calendar a resource in the tree uses,
  clipped to the window. The client knows each resource's calendar from `calendar_id` on the resource and its type.
- `blocked_periods`: the workspace's blocked periods that overlap the window.
- `locale`, a language code such as `en` (default) or `de`, picks the language of holiday names.
- (B) `bookings` holds only requested and confirmed bookings, each with its `status`; busy blocks count both.

### 10.2 Display time zone

`<os-timeline>` gets a `time-zone` attribute: an IANA zone, or `local` for the browser's zone. The default is the
workspace's zone, so day bookings line up with the day columns for everyone. Bryntum Community has no time-zone
support, so `@open-scheduler/core` converts every time into the display zone's wall-clock time before handing it to
Bryntum, and back when it reads a change. Labels, tooltips, the editor and messages show display-zone times. A known
limit: when the display zone differs from the browser's, a time inside the **browser's** DST gap can show an hour off;
the tests cover the usual zones.

### 10.3 Non-working time, blocked periods and the current time

- Non-working time is shaded on each resource's row; a holiday's or exception's name shows on hover.
- A blocked period is hatched on the rows it covers, with its name on hover.
- A vertical line marks the current time and moves every minute.
- These are drawn behind the bookings and never take part in dragging or in Bryntum's layout of overlapping bookings.

### 10.4 Snapping and day-based types

- Dragging and resizing snap to the booking's type: its minute step, half days or days.
- Drawing snaps to the finest grid among the workspace's types.
- On a drop or a resize, before calling the server, the element rounds the start and the end to the type's grid **in
  the workspace's zone**, so a display zone with other day boundaries still sends aligned times.
- For `day` and `half_day` types, tooltips and the editor show the last day included (a booking of Dec 24 reads
  "Dec 24", not "Dec 24 – Dec 25 00:00"), and the editor's time fields step by 12 hours or are hidden. Full forms
  arrive with `<os-booking-form>` in M5.

### 10.5 A spike first

Bryntum Community lacks NonWorkingTime, TimeRanges and ResourceTimeRanges ([`CLAUDE.md`](../../CLAUDE.md) §3), so the
TypeScript work of part A starts with a short spike that checks, in Community 8.0.2 inside the shadow DOM, with virtual
rows and infinite scroll:

1. drawing our own ranges behind the bookings of a row, kept in place while rows are recycled, scrolled and zoomed;
2. a line across all rows at one time;
3. per-drag snapping (`timeResolution`) and rounding before the server call.

If one fails, the work stops and the owner decides before anything is built around it. What the spike finds goes into
[`docs/bryntum.md`](../bryntum.md).

### 10.6 Requests and occurrences (part B)

- A requested booking is drawn as pending (hatched and lighter), and its tooltip says it waits for approval.
- The booking's menu gets **Approve** and **Decline** (requested bookings) and **Cancel** (requested and confirmed);
  **Delete** stays. The server decides who may; a refusal shows its message. A declined or cancelled booking leaves the
  timeline. These actions send `If-Match`, and fire `os-booking-saved` with the booking.
- An occurrence shows a repeat marker. Dragging it changes that occurrence only.

## 11. Demo data

- Every workspace uses `Europe/Berlin`, and the sample bookings are placed in it.
- Calendars: **Germany (Bavaria)**: Monday to Friday 09:00–17:00, the holidays of DE-BY, and Christmas Eve and New
  Year's Eve as 09:00–12:00 exceptions. **Lab hours**: inherits from it, Monday to Friday 08:00–18:00.
  **Part-time (Mon–Wed)**: inherits from Germany, Monday to Wednesday 09:00–17:00.
- Person uses Germany; Chris uses the part-time calendar; Device uses Lab hours.
- Lab equipment's Booking: 30-minute steps, 30 minutes to 8 hours, within working time (all `reject`). Vacation:
  half days. Allocation: days.
- A blocked period "Year-end closing" stops vacations in the last days of December (`warn`).
- (B) Vacation needs approval; an "Annual leave" quota of 25 days a year per person, with a carry-over grant for
  Alice; a weekly microscope series; a pending request from Bob.

## 12. Testing

- **Engine, with Hypothesis property tests:**
  - Durations: adding is monotonic; `P1D` keeps the local time and `PT24H` keeps the elapsed time, in zones with DST.
  - Calendars: working time equals a minute-by-minute evaluation on random small calendars (random patterns,
    exceptions, holidays, DST zones, inheritance); working and non-working time cover the window exactly once.
  - Granularity: aligned times pass and times one minute off fail.
  - The time an update adds, and the rules that use it, equal a brute-force version.
  - (B) Quotas: the date-by-date bucket allocation equals a brute-force search on small cases; usage in days and hours
    equals a minute-by-minute count.
  - (B) Recurrence: occurrences are sorted, distinct, within `COUNT` and `UNTIL`, and keep their local times across
    DST; simple rules equal a naive day-by-day expansion.
  - (B) M1's capacity properties still hold, and declined and cancelled bookings never count.
- **Service and API**, on SQLite and PostgreSQL: every new endpoint and code; every new route in the tenant-isolation
  test; on PostgreSQL, (B) two requests by the same user on different resources against a per-user quota: exactly one
  succeeds; a series and a single booking racing for one slot: exactly one gets it.
- **TypeScript:** time-zone conversion and rounding across DST, run under several process time zones; the mapping of
  non-working time and blocked periods; (B) the status actions.
- **End to end:** (A) shading and holiday names, the current-time line with Playwright's clock fixed, a drag into the
  night snapping back, half-day snapping, the blocked-period warning, the `time-zone` attribute; (B) approve and decline
  from the menu, occurrences with their marker.

## 13. Docs

- `docs/getting-started.md` gains runnable sections (its examples are tested): calendars and rules in part A;
  approvals, quotas and series in part B, including how a host stops self-approval.
- `docs/bryntum.md` records what the spike and the work find.
- The M1 spec's notes that point to M2 are updated as the parts land.

## 14. Risks

| Risk | Mitigation |
|---|---|
| Bryntum Community can't draw ranges behind a row's bookings without the paid features | The spike (§10.5) comes first; the owner decides on a gap before anything is built around it. |
| Converting times for a display zone goes wrong around DST | Conversion in one place in `core`, tested across DST in several browser zones; the remaining limit is documented (§10.2). |
| The `holidays` library changes its data between versions | A minimum version; tests rely only on fixed holidays (New Year, Christmas). |
| Replaying a subject's quota history is slow for long histories | Only the subject's bookings of the quota's types, with calendars cached; a test with ten years of bookings sets a time budget. |
| Recomputing a series overwrites changes made to single occurrences | Documented (§7.4); a later milestone can keep them. |

## 15. Decisions

Made while writing this spec (2026-12-02), under the owner's go-ahead for the whole roadmap; the independent review
of this spec comes next.

- **Two parts**, each reviewed and merged on its own (§1.3).
- **Calendars inherit**, rather than resources overriding hours, so a part-timer's calendar keeps the company's
  holidays and exceptions; week patterns carry a `from` date, so a change of hours doesn't rewrite the past.
- **Working time doesn't change capacity** (§3.5); availability is a rule (`working_time`) and a quota measure, and
  the M1 capacity check stays as it is.
- **The workspace's zone is the reference** for day grids, durations and quota dates; the display defaults to it.
- **Rules are a typed list on the booking type**, so a kind can appear twice with different effects; plugins add
  checks through the hook, and plugin kinds inside the list can come in M4.
- **An update is checked only for what it adds** (§4.3, §6.4), as in M1.
- **Requests hold their place** (§5.1) and approving doesn't re-check them.
- **Quotas use buckets with validity dates**, filled earliest-expiring first, so carry-over with expiry, joiners and
  corrections need no special cases; usage is computed from bookings, not stored.
- **Series are expanded into ordinary bookings** (at most 500, within 3 years), so every rule, quota and status
  applies to each occurrence without special cases.
- **One hook object** (`BookingCheck`), and every built-in rule is a plugin on it.
