# M2: Rules engine in depth

> **Status:** spec (2026-12-02), reviewed independently the same day, with the review's findings settled (§15). Part
> of the [v1 roadmap](../roadmap.md). It builds on [M1](2026-12-02-m1-walking-skeleton.md) and doesn't repeat it; the
> overall design is in [`CLAUDE.md`](../../CLAUDE.md).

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
  advance, working time, and no overlap with bookings of the same types.
- **Approval states:** requested, confirmed, declined, cancelled, with a history.
- **Quotas and allowances:** per resource, user or workspace, per period, with per-person allowances and grants that
  have their own validity (carry-over, adjustments).
- **Recurrence:** series that the server expands into ordinary bookings.
- **Timeline:** a display time zone, non-working time, blocked periods, a current-time line, snapping to the type's
  grid, pending requests with approve, decline and cancel.
- **The `validate_booking` hook** takes one object, so it can grow; every built-in rule goes through it.

### 1.2 Out of scope

| Not in M2 | Comes in |
|---|---|
| A ready-made permission model (who may approve, book for others, see details elsewhere); a "booked for" user apart from the creator; a way around rules for admins | M3 |
| Domain events, email about requests and decisions, webhooks | M3, M7 (domain events: M3 part C, [M3 spec §5](2026-12-03-m3-permissions-events.md#5-events-part-c); webhooks: M3 part D, [M3 spec §7](2026-12-03-m3-permissions-events.md#7-jobs-and-webhooks-part-d)) |
| Rule kinds from plugins inside a type's `rules` list | M4 |
| Forms for calendars, quotas and series; a booking form with half-day pickers and recurrence; balances on screen; a year view; the utilization row | M5 |
| Template policies built on M2: pro-rating formulas, a yearly carry-over job, two-stage approval, substitute approvers, "max N away" limits, bridge-day suggestions; an equipment lifecycle (check-out, return, overdue), kept apart from the approval status | M8 |
| Series without an end, hourly rules, keeping an occurrence's own changes when its series changes; day bookings that follow each viewer's zone | later |

### 1.3 Three parts

M2 is too big for one careful review, so it ships in three parts. Each part has its own plan, its own review of the
whole branch and its own merge into `main`.

| Part | Delivers |
|---|---|
| **A: availability and rules** | time zones (§2), calendars (§3), booking-type rules, granularity and blocked periods (§4), the new hook (§8.1–8.4); on the timeline: display zone, non-working time, blocked periods, current-time line, snapping (§10.1–10.5) |
| **B: approvals and quotas** | statuses and history (§5), quotas, allowances, grants and balances (§6), dry runs (§8.5); on the timeline: pending requests and their actions (§10.6) |
| **C: recurrence** | series (§7); on the timeline: occurrences (§10.6) |

### 1.4 Done when

Part A, in the demo (`just demo`):

1. The lab's timeline shades nights, weekends and Bavarian public holidays, and names a holiday on hover. Dragging a
   microscope booking into the night snaps back with "outside working hours".
2. Vacations snap to half days and show at their true width. A second vacation for the same person on the same days
   is refused; one dropped into the year-end blocked period is saved with a warning.
3. The timeline shows the workspace's time zone, with a line at the current time; the `time-zone` attribute switches
   the display.
4. The getting-started guide shows calendars with inheritance and booking-type rules, through the API and without HTTP.

Part B:

5. Bob's vacation request is drawn as pending; Alice, who may approve, approves or declines it from its menu, and the
   history records who did it, when and why.
6. Alice has 25 days plus 3 carried-over days usable until March 31. A request beyond what's left is rejected with the
   numbers in the message, and the balance shows what's left and what runs out when.

Part C:

7. A weekly microscope series over 10 weeks, one of them already taken: by default it's rejected and that week is
   listed; with `on_conflict: skip`, the other 9 are booked.

Every part: all tests and CI checks pass, on SQLite and PostgreSQL.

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
- Day bookings are moments in the reference zone, not floating dates: a vacation on Monday in a Berlin workspace runs
  from Sunday 15:00 to Monday 15:00 in Los Angeles. A team across zones picks one reference zone.

### 2.2 Durations

Rules use ISO 8601 durations, `P[n]Y[n]M[n]W[n]D[T[n]H[n]M[n]S]`, with whole non-negative numbers and at least one
part: `PT30M`, `P2D`, `P6M`. Adding one to a time works the way calendars do: years, months, weeks and days move the
**local date** in the reference zone and keep the local time; hours, minutes and seconds are then added as elapsed
time. So `P1D` from 09:00 is 09:00 the next day even across a DST change, while `PT24H` is exactly 24 hours. A month
added to January 31 gives the last day of February. A duration longer than 10 years, measured from 2001-01-01 00:00
UTC, is invalid (`value.invalid`).

A `duration` rule's `min` (§4.2) counts from the earliest wall-clock time a start stands for. A start at the moment
the clocks jump forward stands for the times the jump skipped (§2.3), so a day that a gap at midnight starts at 01:00
still lasts `P1D` until the next midnight. Its `max` counts from the time the clocks show.

### 2.3 Local times that don't exist or exist twice

Where a local date and time become a UTC time (calendars, day boundaries, series):

- a local time inside a DST gap (02:30 when clocks jump from 02:00 to 03:00) moves forward by the gap, to 03:30;
- a local time that occurs twice (when clocks go back) means the first one;
- an interval of local times (working hours, a day) runs from the first moment the clocks show its start to the first
  moment they show its end. On that night, hours of 01:30–02:30 end when the clocks jump, hours of 02:30–03:15 start
  then, and hours that lie inside the gap (02:30–02:45) are empty.

The first two are what Python's `zoneinfo` does with `fold=0`, and what RFC 5545 prescribes for a single time; the
third keeps intervals from turning into times nobody named (02:30–02:45 moved forward would be 03:30–03:45). In a few
zones clocks change at midnight (for example `America/Santiago`, `Asia/Beirut`, `Africa/Cairo`): there, a day
without a 00:00 starts at 01:00. The TypeScript code follows the same rules when it turns display-zone times back into UTC
(§10.2).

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
| `holidays` | public-holiday regions (below); up to 10 |
| `exceptions` | dated overrides, `[{"start_date", "end_date", "hours", "name", "day_value"}]`; up to 2,000 |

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

Holidays come from the open-source [`holidays`](https://pypi.org/project/holidays/) library (MIT). A region is
`{"country", "subdivision", "categories", "observed"}`:

- `country`: an ISO 3166-1 alpha-2 code; `subdivision`: optional, a code the library lists for that country;
- `categories`: the library's holiday categories, default `["public"]`; in Bavaria, `catholic` adds Assumption Day;
- `observed`: default true, the library's substitute days (a US holiday on a Saturday is observed on the Friday).

A country, subdivision or category the library doesn't know is `calendar.unknown_region`. A region's holidays are
whole days off.

An exception covers `start_date` to `end_date`, both included (local dates). Its `hours` replace the working hours of
those dates, in the same format as a day in `weeks`; `[]` means closed. `name` (up to 200 characters) shows on the
timeline. `day_value` (0 to 1, default 1) is what a whole day off on those dates counts in day quotas (§6.2): a
Christmas Eve that's a half working day has `day_value` 0.5. Exceptions of one calendar don't overlap
(`calendar.exceptions_overlap`). They're for company days off, a short Christmas Eve, a working Saturday or a closed
lab.

### 3.2 Inheritance

A calendar with a parent:

- uses its own `time_zone`, or else its nearest ancestor's that has one;
- uses its own `weeks` if it has any, or else its nearest ancestor's (so a part-timer's calendar sets only `weeks`);
- has the holidays of itself and all its ancestors;
- has its ancestors' exceptions, overridden date by date by those nearer to it. An exception from farther up than
  the level its weeks come from can only shorten or close a day (§3.3): it was written for other weeks.

Every date and time a calendar has, its own and those it inherits, is read in the calendar's own resolved zone.

Cycles are rejected (`calendar.cycle`), and a chain is at most 5 calendars long (`calendar.too_deep`), counting the
calendars below the one that changes: hanging a calendar with two levels below it under a parent three levels deep
makes a chain of 6. A write that sets or changes a parent locks all of the tenant's calendars, in id order, before it
checks (§8.3). Reading a chain stops after 5 calendars, whatever the data says.

### 3.3 Working time

For a local date, in this order: an exception that covers it gives its hours (kind `exception`, with its name);
otherwise a holiday makes it a day off (kind `holiday`, with the holiday's name); otherwise the week pattern in force
gives the hours, and the rest of the day is kind `off`. A calendar without any pattern works 00:00–24:00 on days
without a holiday or exception.

An exception from the level the weeks come from, or a nearer one, replaces the day as above. One from farther up only
takes hours away: the day keeps what its holidays or its week give it within the exception's hours (kind `exception`),
and when that takes nothing away, the day stays as it was. So under a company calendar whose Christmas Eve is
09:00–12:00, a Monday-to-Wednesday part-time calendar is off when Christmas Eve is a Thursday and works 09:00–12:00
when it's a Wednesday; a lab open 08:00–18:00 opens 09:00–12:00; and a company's working Saturday doesn't open
either. A calendar without its own weeks takes its parent's exceptions as they are.

A calendar's **working time** in a window is the set of UTC intervals where it works: local times become UTC times as
in §2.3, `24:00` means the next day's 00:00, and intervals that touch are merged. Its **non-working time** is the rest
of the window, as segments with a `kind` (`off`, `holiday` or `exception`) and a `name` (empty for `off`); adjacent
segments with the same kind and name are merged, so a weekend is one segment.

Holiday names are in the language asked for (§10.1): the country's supported language that matches the locale exactly
or by its first part (`en` → `en_US`), or else the country's own language.

### 3.4 Which calendar a resource uses

`os_resource_type` and `os_resource` get an optional `calendar_id`. A resource uses its own calendar, otherwise its
type's, otherwise none. A resource without a calendar works all the time. A resource has the same calendar in every
workspace.

### 3.5 What working time does

- the `working_time` rule (§4.2)
- quota usage in days and working hours (§6.2)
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
| `minute_step` | 1–1440, a divisor of 1440, default 1 | with `minute`: start and end fall on a multiple of this many minutes after local midnight (15 → :00, :15, :30, :45); ignored otherwise |

- `any`: no restriction, as in M1.
- `minute`: whole minutes, on the step.
- `half_day`: local 00:00 or 12:00. A morning runs 00:00–12:00 and an afternoon 12:00–24:00, so a half day is drawn
  at its true width.
- `day`: local 00:00. A booking of December 24 runs from December 24 00:00 to December 25 00:00.

A time is **on the grid** when its wall-clock time in the workspace's zone is a grid time: a whole minute that's a
multiple of the step, 00:00 or 12:00, or 00:00, by granularity. Both occurrences of a repeated grid time are on the
grid. A grid time that a DST gap skips is replaced by the time it moves to (§2.3), so in Santiago a day can start at
01:00. A start or end off the grid is rejected with `booking.misaligned` (params `granularity`, `minute_step`,
`time_zone`; path `start` or `end`).

### 4.2 Rules

Booking types get `rules`: a list of up to 20 rules, each with a `kind` and `on_violation` (`reject` or `warn`):

| `kind` | Settings | Broken when | Code |
|---|---|---|---|
| `duration` | `min`, `max` (durations; at least one) | `end` is earlier than `start + min`, or later than `start + max` | `booking.too_short`, `booking.too_long` |
| `notice` | `min`, `max` (durations; at least one) | `start` is earlier than `now + min` (too little notice), or later than `now + max` (too far ahead) | `booking.too_soon`, `booking.too_far_ahead` |
| `working_time` | `scope`: `entire` or `endpoints` | `entire`: part of the booking lies outside a resource's working time; `endpoints`: its start or its end does (ending exactly when working time starts or ends is fine: a loan can come back when the counter opens) | `booking.outside_working_time` |
| `overlap` | `booking_type_ids`: types of the same workspace; empty = this type | one of the booking's resources has another booking of those types at the same time | `booking.overlap` |

- Durations are added in the workspace's zone (§2.2). `min` may not be greater than `max`, measured from 2001-01-01
  00:00 UTC (`value.invalid`).
- A kind may appear more than once: a warning above 4 hours and a rejection above 8.
- The params carry the setting; for `working_time`, also the resource and the first stretch outside working time; for
  `overlap`, the resource, the first stretch of overlap and the overlapping bookings' ids.
- Paths: `start` for `too_soon` and `too_far_ahead`; `end` for `too_short` and `too_long`; `resources/<index>` for
  `outside_working_time`, `overlap` and `blocked`.
- `reject` makes the request fail with 422 and the code; `warn` saves the booking and returns the code as a warning
  (§8.1).
- In M2 nobody can get around a rule; M3's permission model can add a way for admins (done: `override_rules`,
  M3 spec §3.7).
- Whatever its type's rules, a booking lasts at most ten years and lists at most 100 resources: the checks, quotas
  and a dry run's working time walk a booking day by day, once for each resource. A longer one is `booking.too_long`
  (`max` `P10Y`, path `end`); one whose length times its resources comes to more than ten years is
  `booking.too_large` (`max` `P10Y`, path `resources`): a year on ten resources goes, on eleven it doesn't. Both are
  refused before any calendar is read, on a create, a change and a dry run alike; nothing overrides them.

Examples: a microscope is booked in 30-minute steps, for 30 minutes to 8 hours, at least 1 hour and at most 90 days
ahead, within the lab's hours. A laptop loan starts and ends while the counter is open (`endpoints`). A vacation is
booked in half days and can't overlap another vacation of the same person. M1 left that last rule to M2 (M1 §3.6).

### 4.3 When the rules run

The service asks the rules on a create, and on an update that changes the times, resources, amounts or type (M1
§3.3). Each rule then compares the booking as stored with the booking as it would be saved, and checks only what the
update changes:

- granularity: the endpoints the update changes; both on a create or a type change. A booking left off the grid by a
  change of the workspace's zone can still be edited.
- `duration`: when the start, the end or the type changes.
- `notice`: on a create, and when the start changes. A type change doesn't run it, so a past booking can be
  reclassified.
- `working_time` with `entire`, `overlap` and blocked periods (§4.4): **the time the update adds**. Per resource,
  that's the new range minus the stored one; a resource the booking didn't have before, or a type change, adds the
  whole range. Moving the end of a booking that already reaches outside working time doesn't fail for the part that
  was there before. This is M1's rule that an update is rejected only for what it adds (M1 §3.3).
- `working_time` with `endpoints`: each endpoint the update changes, on every resource; both endpoints on a resource
  the booking didn't have before, or after a type change.

Changing a type's rules doesn't re-check existing bookings.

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
period: `booking.blocked` (params `blocked_period_id`, `name`, `start`, `end`). When the period is saved, its types
and nodes must belong to its workspace (`reference.not_found`); ids of types or nodes deleted later are ignored.

API: `GET /v1/blocked-periods?workspace_id=&from=&to=` (the window is optional), `POST /v1/blocked-periods`, and
`GET`, `PATCH`, `DELETE /v1/blocked-periods/{id}`. Writing needs `workspace.admin`, reading `workspace.view`.

## 5. Approval (part B)

### 5.1 Statuses

Booking types get `approval`: `none` (default) or `required`. Bookings get `status`:

| Status | Meaning | Counts for capacity, busy blocks, overlap and quotas | On the timeline |
|---|---|---|---|
| `requested` | waiting for a decision | yes: a request holds its place | drawn as pending |
| `confirmed` | approved, or needs no approval | yes | as usual |
| `declined` | turned down | no | hidden |
| `cancelled` | withdrawn | no | hidden |

Bookings from before M2 become `confirmed`.

### 5.2 How a booking's status changes

- **Create:** a type without approval gives `confirmed`; a type with approval gives `requested`. A request may send
  `status: "confirmed"` instead, which needs `booking.approve` on the draft (403 without it). Nothing is confirmed
  unless someone asks for it, whatever `authorize` answers for actions it doesn't know.
- **Update:** changing the times, resources, amounts or type of a `confirmed` booking whose new type needs approval
  sets it back to `requested`, unless the request sends `status: "confirmed"` (which needs `booking.approve`). A type
  change to a type without approval confirms a requested booking. Changing the description, fields or metadata keeps
  the status. An update's `status` may only be `requested` or `confirmed`; the other statuses come from the actions.
  Declined and cancelled bookings can't be changed (409 `booking.inactive`), only deleted.
- **Approve** (`requested` → `confirmed`) and **decline** (`requested` → `declined`) need `booking.approve` on the
  booking; **cancel** (`requested` or `confirmed` → `cancelled`) needs `booking.cancel`. Each takes an optional comment
  of up to 2,000 characters and `If-Match`. Any other starting status gives 409 `booking.invalid_transition` (params
  `from`, `to`). Approving runs no check, because the request already counted (§5.1).
- Every status change raises `version`.

`BookingDraft` gains `created_by` and `status`, so a host's `authorize` can refuse `booking.approve` to the person who
made the request. The getting-started guide shows how, and the demo host lets only Alice approve.

### 5.3 History

`os_booking_status_change` keeps every status a booking has had: `booking_id`, `status`, `comment`, `user_id` and
`created_at`, written in the same transaction as the change, starting with the first status.
`GET /v1/bookings/{id}/history` lists them, oldest first (`workspace.view`). Comments, such as a reason for declining,
show only to the booking's creator and to users allowed `booking.approve` on it; others see the entries without them.
Deleting a booking deletes its history; cancelling keeps it.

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
| `counted_days` | the days a type counts on, where that isn't always (below); read-only |
| `unit` | `days`, `hours`, `working_hours` or `bookings` (§6.2) |
| `per` | whose balance: `resource` (each resource of a booking, e.g. a person's vacation), `user` (the booking's creator, e.g. a borrower's microscope hours) or `workspace` (one balance for everyone) |
| `period` | `year`, `quarter`, `month`, `week` (Monday to Sunday), `day`, or `none` (one balance for all time); periods follow the workspace's zone |
| `year_start_month` | 1–12, default 1: the month years and quarters start in, for fiscal or leave years |
| `allowance` | what each subject gets per period (≥ 0), or empty for "only what grants give" |
| `on_exceed` | `reject` or `warn` |

`unit` and `per` can't change once the quota exists (`value.invalid`). Until M3 adds a "booked for" user, `per: user`
charges the booking's creator. (M3 added `booked_for`, which `per: user` counts now: M3 spec §2.2.)

**Types that join or leave as of a day** (added 2026-12-29). A plugin can change `booking_type_ids`, or create a quota,
as of a day (`counts_from` of the service's `Quotas.create` and `Quotas.update`; the API has no such parameter, its
changes hold for all time). The quota keeps the days, per type:
- **A type that joins** counts from the day on. One that comes back also keeps the days it counted on before.
- **A type that leaves** counts until the day before. It's no longer in `booking_type_ids`, but its earlier bookings
  still use the quota.
- **Everything that counts goes by the days:** a new booking, a change of an old one, counting again, a group that
  joins. A booking across the day uses the quota on its days on the right side. The change itself leaves the usage of
  the days before as it is.
- **Without a day** a type counts always, and one that leaves is forgotten, with its usage.
- **A type that is deleted** takes its days with it, out of the quotas it once left too (`quota.updated`). A type can
  only be deleted without bookings.
- `counted_days` lists `booking_type_id`, `counts_from` and `counts_until` (both included, null for no bound), only for
  types that don't count always. A quota's copy counts its type always, and an export and a template take no days.

### 6.2 Usage

Requested and confirmed bookings of the quota's types use it, per subject and per local date in the workspace's zone.
For `per: resource` the subject's working time is its resource's; for `per: user` and `per: workspace`, a moment
counts as working time when any of the booking's resources works then.

- `bookings`: 1, on the date the booking starts.
- `hours`: the booking's hours on that date, as elapsed time.
- `working_hours`: the hours of working time (§3.3) the booking covers on that date.
- `days`: for a date with working time W and value v (an exception's `day_value`, else 1), in this order: 0 if W is
  empty; v if the booking covers all of W; v / 2 if the booking's part of the date is exactly the morning
  (00:00–12:00) or the afternoon (12:00–24:00) and that half has working time; otherwise v times the share of W the
  booking covers (2 of 8 hours = 0.25), rounded to 4 decimal places. So a part-timer working 08:00–12:00 who books a
  morning uses a whole day.

Usage is **stored**: `os_quota_usage` rows (quota, subject, booking, date, amount) are written when a booking is
created, and rewritten when its times, resources, type or status change, with the calendars of that moment. Changing
a calendar later doesn't change the past. After someone's hours change, an admin can recompute the usage of their
bookings from a date on (`POST /v1/quotas/{id}/recompute`).

### 6.3 Allowances, buckets and grants

A subject's **allowance** per period is the quota's, unless the subject has its own: `os_quota_allowance` rows
(`quota_id`, `subject`, `amount`, `valid_from`) set it from the period that contains `valid_from` on, until a later
row replaces it. A part-timer gets 15 days, a senior 30.

What a subject may use comes in **buckets**, each with an amount and the dates it's valid on:

- the allowance, once per period, valid for that period;
- **grants**: `os_quota_grant` rows with `quota_id`, `subject` (a resource id, a user id, or empty for
  `per: workspace`), `amount`, `valid_from` and `valid_until` (dates, both included; an empty `valid_until` never
  ends), a `note` of up to 2,000 characters, and `metadata` and `external_id`.

A grant with a negative amount is a **deduction**: it uses its amount on `valid_from`, the way a booking would. Three
days carried over into 2027 and usable until March 31 are a grant of 3, valid 2027-01-01 to 2027-03-31. Someone who
joins in July gets a deduction for the part of the year before. A correction is a grant or a deduction.

Usage is taken from buckets date by date, in date order. Each date takes from the valid bucket that runs out first,
so carried-over days are used up before they expire; ties go to the bucket that started first, then to the allowance
before grants, then to older grants. One date's usage may be split across buckets. Usage that no valid bucket can take
is **over quota**. The allocation is computed when it's needed, from the stored usage, so a grant added later still
counts for earlier dates.

Deleting a resource deletes its grants and allowances.

### 6.4 The check

When a booking is created, or an update changes its times, resources, amounts, type or status, every quota of its old
and its new type is evaluated for every subject the booking has before or after the change: once with the stored
usage, once with the usage the booking would have. The booking breaks the quota when it **raises** the amount over
quota in some period; moving a day out of a period that's over quota into another full period still breaks it.

- `reject` → 422 `quota.exceeded`; `warn` → the warning `quota.exceeded`.
- Params: `quota_id`, `name`, `subject`, `unit`, the first period it raises over quota (`period_start`, `period_end`;
  empty for `period: none`), and that period's `available` (the amounts of its buckets) and `used`.
- Changing a quota, an allowance or a grant doesn't re-check bookings.

### 6.5 Balances

`GET /v1/quotas/{id}/balances?date=&subject=` (`subject` repeatable; `date` defaults to today in the workspace's zone)
returns one entry per subject, for the period that contains `date`:

| Field | Meaning |
|---|---|
| `period_start`, `period_end` | the period (empty for `period: none`) |
| `allowance` | the subject's allowance for it |
| `granted`, `deducted` | the subject's grants and deductions whose `valid_from` is in the period |
| `used`, `requested` | the usage of its bookings in the period; `requested` is the part still waiting for a decision |
| `remaining` | what the buckets valid on `date` still hold after all usage of the period, minus anything over quota |
| `expiring` | `[{"amount", "on"}]`: what's left in buckets that run out before the period ends |

Without `subject`, it returns every resource in the workspace's tree (`per: resource`), every user with bookings or
grants in the quota (`per: user`), or the one balance (`per: workspace`), paginated with `limit` and `cursor`.

### 6.6 API

`GET /v1/quotas?workspace_id=`, `POST /v1/quotas`, `GET`, `PATCH`, `DELETE /v1/quotas/{id}` (deleting a quota deletes
its grants, allowances and usage); `GET`, `POST /v1/quotas/{id}/grants` (filter `subject`); `GET`, `PATCH`,
`DELETE /v1/quota-grants/{id}`; `GET`, `POST /v1/quotas/{id}/allowances`; `PATCH`, `DELETE /v1/quota-allowances/{id}`;
`POST /v1/quotas/{id}/recompute` (`{"subject", "from"}`); and the balances. Writing needs `workspace.admin`, reading
`workspace.view`.

## 7. Recurrence (part C)

### 7.1 Series

A series is a booking that repeats. It stores a template and a rule; the server **expands** it into ordinary bookings,
its **occurrences**, which then behave like any other booking: each is checked, counted, approved and shown on its own.

`os_booking_series` is a main entity: `workspace_id`, `booking_type_id`, `rule`, `time_zone` (default: the
workspace's), `start` and `end` (those of the first occurrence; their local times set the pattern), its resources
(`os_booking_series_resource`, like a booking's), `fields`, `created_by`, `version`, and `excluded` (the occurrences
taken out of the series). Bookings get `series_id` and `recurrence_id`, the occurrence's start as the rule produced
it, which keeps identifying the occurrence after it's moved. A booking never moves to another series.

### 7.2 The rule

`rule` is a subset of an RFC 5545 `RRULE` value, such as `FREQ=WEEKLY;BYDAY=MO,WE;COUNT=10`, read by our own parser:

- Allowed parts: `FREQ` (`DAILY`, `WEEKLY`, `MONTHLY` or `YEARLY`), `INTERVAL`, exactly one of `COUNT` and `UNTIL`,
  `BYDAY`, `BYMONTHDAY`, `BYMONTH`, `BYSETPOS` and `WKST`. `UNTIL` is a date (`YYYYMMDD`), included, in the series'
  zone. Anything else, a part twice, or a line break is `series.invalid_rule`.
- Occurrences are expanded on local date-times without a zone, from the first occurrence's local start, by our own
  walk over the rule's periods, and then become UTC times by §2.3. (The tests check the walk against `dateutil.rrule`,
  which can't be used itself: it scans every period up to the year 9999 when a rule never matches, and reads
  `BYDAY=MO,-1FR` as Mondays that are also the last Friday.) `BYDAY`'s plain and numbered days add up, as RFC 5545
  says, and `BYSETPOS` counts over the whole period, a week starting on `WKST`. An occurrence's end is its local start
  plus the first occurrence's local length, turned into UTC the same way; where a DST gap would put the end before the
  start, it keeps the first occurrence's elapsed length.
- As RFC 5545 says, a monthly series from the 31st skips months without one; `BYMONTHDAY=-1` means the last day.
- At most 500 occurrences, the last one starting within 3 years of the first (`series.too_long`). A rule that gives no
  occurrence within 3 years of the start is `series.empty`.
- An occurrence lasts at most ten years, as any booking (`booking.too_long` at `end`, §4.2), and the occurrences
  together at most ten years too (`series.too_long_together` at `rule`, params `max_years`): each is checked and
  counted against quotas day by day. Their lengths, each counted as at least a day, times their resources come to
  ten years at most as well (`series.too_large` at `rule`, params `max_years`). A series' change counts its
  requested and confirmed occurrences as they would be after it, those it leaves too; so does a change of one
  occurrence's times or resources (at `end`, or `resources` for `series.too_large` when it changes them), which locks
  the series' row first.

### 7.3 Creating

`POST /v1/series` takes a booking's fields plus `rule`, `time_zone` and `on_conflict`: `fail` (default) or `skip`. Each
occurrence is authorized (`booking.create`) and checked like a new booking, in date order, with the earlier ones
already counting.

- `fail`: if any occurrence is rejected, nothing is saved: 409 `series.rejected`, whose `occurrences` lists every
  rejected occurrence with its start and its own problem (a rule or a conflict).
- `skip`: rejected occurrences go into `excluded`, and the response lists them in `skipped`. If none is left, it's 409
  `series.rejected` too.
- Warnings come per occurrence.

### 7.4 Changing

An occurrence **has started** when its stored start isn't after now.

- **One occurrence:** `PATCH`, `DELETE` and the status actions on the booking, as usual. Cancelling or deleting an
  occurrence adds it to `excluded`.
- **The template** (`PATCH /v1/series/{id}` with fields, description, metadata, resources or amounts; with
  `on_conflict` and `If-Match`): every requested or confirmed occurrence that hasn't started is updated in place, as
  an update of that booking: its id and history stay, what the patch sets overwrites what was changed on it alone,
  and its times and its type stay. An occurrence given a type of its own is checked against that type's rules. With
  `fail`, one rejection leaves everything as it was; with `skip`, a rejected occurrence stays as it was and is listed
  in `skipped`.
- **The schedule** (the rule, the start, the end or the zone): the series ends before its next occurrence that hasn't
  started (the cut: the first place in its pattern after now whose occurrence hasn't started, or that is excluded),
  and a new series with the new schedule starts there. The old series' requested and confirmed occurrences from the
  cut on that haven't started are deleted; declined and cancelled ones stay with it, and so does one moved past now
  from an earlier place. The dates excluded from the old series from the cut on stay out of the new one: they join
  its `excluded`. The new series' occurrences are created as in §7.3, and the response is the new series. Its first
  occurrence must be after now (`series.start_in_past`, at `start`): what has started stays as it is. With no place
  left to cut at (every one has passed, or a schedule change ended the series), the patch must give a `start`
  (`series.all_started`).
- **Ending it:** `DELETE /v1/series/{id}` deletes the occurrences that haven't started, and the series; earlier ones
  stay as plain bookings (`series_id` empty).
- `POST /v1/series/{id}/approve`, `/decline` and `/cancel` act on every occurrence that hasn't started and is in a
  status the action applies to. If any of them isn't allowed, nothing changes (403).

### 7.5 API

`GET /v1/series?workspace_id=`, `POST /v1/series`, `GET`, `PATCH`, `DELETE /v1/series/{id}`, and the three actions.
The booking list filters by `series_id`. Reading needs `workspace.view`; every occurrence a write creates, changes or
deletes is authorized with the booking actions.

## 8. The check, end to end

### 8.1 Order

M1's order of checks (M1 §4.7) stays. Its step 7 becomes:

1. field checks and tree rules → 422;
2. the `validate_booking` findings: if any **rule** finding rejects (granularity, booking-type rules, blocked periods,
   quotas, and plugins' rule findings), 422 with all rejecting rule findings as items; otherwise, if any **conflict**
   finding rejects, 409 with the first one's code (`booking.conflict` for the capacity check, as in M1); otherwise
   the booking is saved and every warning is returned.

### 8.2 The hook

`validate_booking(check: BookingCheck) -> list[Finding]` replaces M1's three arguments. `BookingCheck` is a frozen
object, so later milestones can add fields without breaking plugins:

| Field | Holds |
|---|---|
| `candidate`, `stored` | the booking as it would be saved, and as stored (None on a create); `BookingSpec` gains the type id, the creator and (part B) the status |
| `existing`, `capacities` | as in M1: the bookings that overlap it on its resources, and its resources' capacities; (B) only requested and confirmed ones |
| `booking_type` | the type's granularity, step and rules |
| `calendars` | per resource, its resolved calendar, or None |
| `time_zone`, `now`, `user` | the workspace's zone, the current time and the user making the change |
| `blocked_periods` | the workspace's blocked periods that overlap the booking, with the resources they cover |
| `quotas` (part B) | each quota of the old and new type, with every subject's other usage and buckets |

`Finding` gets `kind`, `conflict` (the default, as in M1: 409 when it rejects) or `rule` (422), and `path`, which
becomes the 422 item's path. The capacity check, the booking-type rules, the blocked periods and the quotas are each
a built-in plugin on this hook. The service calls the hook as §4.3 says, and each rule decides from `candidate` and
`stored` what to check. A plugin written for M1's signature has to be updated; hooks are experimental during 0.x (M1
§4.8).

### 8.3 Locks

Writes lock in one order: workspace rows (tree writes), the series row, booking rows (by id), quota rows (by id; every
quota of the old and new type), resource rows (by id).

- A write to one occurrence that changes its series (cancelling or deleting it adds it to `excluded`) locks the series
  row before the booking's; a booking never changes series, so the series it read first is the right one.
- Writing a quota, an allowance or a grant locks the quota's row. The quota lock makes writes of bookings that use the
  quota take turns, which per-user quotas need: two requests by one user on different resources.
- A calendar write that sets or changes a parent locks all of the tenant's calendars in id order (§3.2). Booking
  writes only read calendars.
- SQLite runs one write at a time anyway (M1 §3.5).

### 8.4 Time and caches

The service takes a clock (`create_app(..., clock=…)`, `Scheduler(..., clock=…)`) that returns the current UTC time
by default, so tests can fix "now". Holidays are computed per region, year and language and cached in the process.

### 8.5 Dry runs (part B)

`POST /v1/bookings?dry_run=true` and `PATCH /v1/bookings/{id}?dry_run=true` run every check and save nothing. They
answer as the real call would, except that a create answers 200 instead of 201, and that the answer adds `usage`: per
quota and subject, what the booking would use. Approvers see what a request costs, and the UI can warn before saving.

## 9. API summary

| What | Endpoints |
|---|---|
| Calendars (A) | `GET`, `POST /v1/calendars`; `GET`, `PATCH`, `DELETE /v1/calendars/{id}`; `GET /v1/calendars/{id}/working-time` |
| Blocked periods (A) | `GET`, `POST /v1/blocked-periods`; `GET`, `PATCH`, `DELETE /v1/blocked-periods/{id}` |
| Booking actions (B) | `POST /v1/bookings/{id}/approve`, `/decline`, `/cancel`; `GET /v1/bookings/{id}/history`; `?dry_run=true` on create and update |
| Quotas (B) | `GET`, `POST /v1/quotas`; `GET`, `PATCH`, `DELETE /v1/quotas/{id}`; `GET /v1/quotas/{id}/balances`; `POST /v1/quotas/{id}/recompute` |
| Allowances and grants (B) | `GET`, `POST /v1/quotas/{id}/allowances`; `PATCH`, `DELETE /v1/quota-allowances/{id}`; `GET`, `POST /v1/quotas/{id}/grants`; `GET`, `PATCH`, `DELETE /v1/quota-grants/{id}` |
| Series (C) | `GET`, `POST /v1/series`; `GET`, `PATCH`, `DELETE /v1/series/{id}`; `POST /v1/series/{id}/approve`, `/decline`, `/cancel` |

Changed records: workspaces get `time_zone`; resource types and resources `calendar_id`; booking types `granularity`,
`minute_step`, `rules` and (B) `approval`; bookings (B) `status` and (C) `series_id` and `recurrence_id`. The timeline
gets `non_working` and `blocked_periods` (§10.1). New `authorize` actions (B): `booking.approve` and
`booking.cancel`. Every new route is in the tenant-isolation test (M1 §8), which fails for a route it doesn't cover.

Deleting: a workspace also deletes its blocked periods, (B) its quotas with their grants, allowances and usage, and
(C) its series. (C) A booking type that a series uses is `booking_type.in_use`, and a resource in a series' template
is `resource.in_use`, as with bookings. Ids of deleted types and nodes left in quotas and blocked periods are ignored.

New codes:

| Kind | Codes |
|---|---|
| 409 problems | `calendar.in_use`; (B) `booking.inactive`, `booking.invalid_transition`; (C) `series.rejected` |
| 422 items | `time.unknown_zone`; `calendar.duplicate_week`, `calendar.hours_overlap`, `calendar.exceptions_overlap`, `calendar.unknown_region`, `calendar.cycle`, `calendar.too_deep`; `booking.misaligned`, `booking.too_short`, `booking.too_long`, `booking.too_large`, `booking.too_soon`, `booking.too_far_ahead`, `booking.outside_working_time`, `booking.overlap`, `booking.blocked`; (B) `quota.exceeded`; (C) `series.invalid_rule`, `series.too_long`, `series.empty`, `series.too_long_together`, `series.too_large` |
| Warnings | each rule code above when its `on_violation` is `warn`; (B) `quota.exceeded` |

Each code has an English and a German message (M1 §6.4; a test checks it).

## 10. Timeline

### 10.1 The timeline API

`GET /v1/workspaces/{id}/timeline?from=&to=&locale=` adds:

- `non_working`: `[{"calendar_id", "start", "end", "kind", "name"}]`, once for every calendar a resource in the tree
  uses, clipped to the window. The client knows each resource's calendar from `calendar_id` on the resource and its
  type.
- `blocked_periods`: the workspace's blocked periods that overlap the window.
- `locale`, a language code such as `en` (default) or `de`, picks the language of holiday names (§3.3).
- (B) `bookings` holds only requested and confirmed bookings, each with its `status`; busy blocks count both.

### 10.2 Display time zone

`<os-timeline>` gets a `time-zone` attribute: an IANA zone, or `local` for the browser's zone. The default is the
workspace's zone, so day bookings line up with the day columns for everyone. Bryntum Community has no time-zone
support, so `@open-scheduler/core` converts every time into the display zone's wall-clock time before handing it to
Bryntum, and back when it reads a change (by §2.3). Labels, tooltips, the editor and messages show display-zone times.

A known limit: Bryntum lays out its axis in the browser's own zone. When the display zone differs from it, on the
days the **browser's** clocks change one display-zone hour is missing or shown twice, and a display-zone time inside
the browser's gap shows an hour late. The tests cover display zones with and without DST in browsers in other zones.

### 10.3 Non-working time, blocked periods and the current time

- Non-working time is shaded on each resource's row; a holiday's or exception's name shows on hover, through Bryntum's
  schedule tooltip (`ScheduleTooltip.generateTipContent` gets the date and the resource).
- A blocked period is hatched on the rows it covers, with its name on hover.
- A vertical line marks the current time and moves every minute.
- These are drawn behind the bookings and never take part in dragging or in Bryntum's layout of overlapping bookings.

### 10.4 Snapping and day-based types

- Dragging and resizing snap to the booking's type: its minute step, half days or days.
- Drawing snaps to the finest grid among the workspace's types.
- On a drop or a resize, before calling the server, the element rounds each endpoint the change moves to the nearest
  grid time of the type **in the workspace's zone** (a tie goes to the later one); if the end is then not after the
  start, it moves one step past the start, unless only the start moved: then the start moves one step before the end,
  which nobody moved. So a display zone with other day boundaries still sends aligned times.
- For `day` and `half_day` types, tooltips and the editor show the last day included (a booking of Dec 24 reads
  "Dec 24", not "Dec 24 – Dec 25 00:00"), and the editor's time fields step by 12 hours or are hidden. Full forms
  arrive with `<os-booking-form>` in M5.

### 10.5 The spike

Bryntum Community lacks NonWorkingTime, TimeRanges and ResourceTimeRanges ([`CLAUDE.md`](../../CLAUDE.md) §3), so a
throwaway spike checked, in Community 8.0.2 inside a shadow root, with recycled rows and infinite scroll:

1. drawing our own ranges behind the bookings of a row, kept in place while rows are recycled, scrolled and zoomed;
2. a line across all rows at one time;
3. per-drag snapping (`timeResolution`).

All three passed on 2026-12-02. [`docs/bryntum.md`](../bryntum.md) says how: a `renderRow` listener draws a layer
into each row's time-axis cell, the current-time line is part of that layer, and `beforeEventDrag` sets the
resolution.

### 10.6 Requests (part B) and occurrences (part C)

- A requested booking is drawn as pending (hatched and lighter), and its tooltip says it waits for approval.
- The booking's menu gets **Approve** and **Decline** (requested bookings) and **Cancel** (requested and confirmed);
  **Delete** stays. The server decides who may; a refusal shows its message. A declined or cancelled booking leaves the
  timeline. These actions send `If-Match`, and fire `os-booking-saved` with the booking.
- (C) An occurrence shows a repeat marker. Dragging it changes that occurrence only.

## 11. Demo data

- Every workspace uses `Europe/Berlin`, and the sample bookings are placed in it.
- Calendars:
  - **Germany (Bavaria)**: Monday to Friday 09:00–17:00, the public holidays of DE-BY, and Christmas Eve and New
    Year's Eve as 09:00–12:00 exceptions with `day_value` 0.5.
  - **Lab hours**: inherits from it, Monday to Friday 08:00–18:00.
  - **Part-time (Mon–Wed)**: inherits from Germany, Monday to Wednesday 09:00–17:00.
- Person uses Germany; Chris uses the part-time calendar; Device uses Lab hours.
- Lab equipment's Booking: 30-minute steps, 30 minutes to 8 hours, within working time (all `reject`). Vacation:
  half days, no overlap with another vacation (`reject`). Allocation: days.
- A blocked period "Year-end closing" stops vacations in the last days of December (`warn`).
- (B) Vacation needs approval, and only Alice may approve; an "Annual leave" quota of 25 days a year per person, with
  a carry-over grant for Alice and a pending request from Bob.
- (C) A weekly microscope series.

## 12. Testing

- **Engine, with Hypothesis property tests:**
  - Durations: adding is monotonic; `P1D` keeps the local time and `PT24H` keeps the elapsed time, in zones with DST.
  - Calendars: working time equals a minute-by-minute evaluation on random small calendars (random patterns,
    exceptions, holidays, DST zones including ones that change at midnight, inheritance); working and non-working
    time cover the window exactly once.
  - Granularity: aligned times pass and times one minute off fail, including on DST days.
  - The time an update adds, and the rules that use it, equal a brute-force version.
  - (B) Quotas: the date-by-date bucket allocation equals a brute-force search on small cases; usage in days and hours
    equals a minute-by-minute count.
  - (B) M1's capacity properties still hold, and declined and cancelled bookings never count.
  - (C) Recurrence: occurrences are sorted, distinct, within `COUNT` and `UNTIL`, and keep their local times across
    DST; simple rules equal a naive day-by-day expansion; the parser refuses everything outside the allowed parts.
- **Service and API**, on SQLite and PostgreSQL: every new endpoint and code; every new route in the tenant-isolation
  test. On PostgreSQL: two calendars made each other's parent at the same time: one fails; (B) two requests by the
  same user on different resources against a per-user quota: exactly one succeeds; (C) a series and a single booking
  racing for one slot: exactly one gets it.
- **TypeScript:** time-zone conversion and rounding across DST, run under several process time zones; the mapping of
  non-working time and blocked periods; (B) the status actions.
- **End to end:** (A) shading and holiday names, the current-time line with Playwright's clock fixed, a drag into the
  night snapping back, half-day snapping, the blocked-period warning, the `time-zone` attribute with the browser in
  another zone; (B) approve and decline from the menu; (C) occurrences with their marker.

## 13. Docs

- `docs/getting-started.md` gains runnable sections (its examples are tested): calendars and rules in part A;
  approvals and quotas in part B, including how a host stops self-approval; series in part C.
- `docs/bryntum.md` records what the spike and the work find.
- The M1 spec's notes that point to M2 are updated as the parts land.

## 14. Risks

| Risk | Mitigation |
|---|---|
| Converting times for a display zone goes wrong around DST | Conversion in one place in `core`, tested across DST in several browser zones; the remaining limit is documented (§10.2). |
| The `holidays` library changes its data between versions | A minimum version; tests rely only on fixed holidays (New Year, Christmas). |
| Quota checks slow down with long histories | Usage is stored per booking and date (§6.2), so a check reads one subject's rows instead of recomputing them; a test with ten years of bookings sets a time budget. |
| Every booking write that uses a quota takes turns on the quota's row | Calendars are read, not locked; writes are short; a series (part C) is checked in one transaction, at most 500 occurrences. |
| Changing a series' template overwrites changes made to single occurrences | Documented (§7.4); a later milestone can keep them. |

## 15. Decisions

Made while writing this spec (2026-12-02), under the owner's go-ahead for the whole roadmap:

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
  corrections need no special cases.
- **Series are expanded into ordinary bookings** (at most 500, within 3 years), so every rule, quota and status
  applies to each occurrence without special cases.
- **One hook object** (`BookingCheck`), and every built-in rule is a plugin on it.

Settled after the independent review (2026-12-02). The owner can overturn any of these; each would change part B or
C, not part A:

- **Three parts:** recurrence is part C, after approvals and quotas.
- **Day quotas:** a booking that covers all of a date's working time uses the whole day, before the half-day rule; an
  exception's `day_value` makes a short day such as Christmas Eve count 0.5 (§3.1, §6.2).
- **Usage is stored** when a booking is written and recomputed only on request, so changing a calendar doesn't
  change the past (§6.2).
- **Explicit confirmation:** a type with approval gives `requested` unless the request sends `status: "confirmed"`
  and may approve (§5.2). Nothing is confirmed because `authorize` happens to allow everything.
- **Day bookings are moments in the workspace's zone** (§2.1); floating days come later, if teams across zones need
  them.
- **The approval status is only about approval.** An equipment lifecycle (check-out, return, overdue) and two-stage
  approval come with the templates in M8, as their own fields.
- **Quota hours:** `hours` is elapsed time and `working_hours` is working time; a quota picks one (§6.2).
- **Per-person allowances** are their own effective-dated rows (§6.3), rather than repeating grants.
- **Recurrence rules** go through our own parser with a short list of allowed parts; a change of schedule ends the
  series and starts a new one, so occurrences never need re-matching (§7.2, §7.4). The `split` endpoint is gone.
- **The `overlap` rule** joins part A; M1 left it to M2 (§4.2).
- **Dry runs** (§8.5) and **comments shown only to the creator and approvers** (§5.3) join part B.
- Kept as written: `min ≤ max` measured from 2001-01-01, though it refuses odd pairs such as `P1M` with `P30D`;
  `per: workspace`; up to 10 holiday regions.

Settled while building part A:

- **Intervals of local time run from the first moment the clocks show their start to the first moment they show their
  end** (§2.3). Moving both ends forward by a gap, as for single times, would turn 02:30–02:45 into 03:30–03:45.
