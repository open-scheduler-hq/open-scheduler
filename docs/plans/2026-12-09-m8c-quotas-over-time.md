# M8 Part C: Quotas Over Time Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Execution method chosen by the owner:** native (implemented in one session). A sub-agent on the Fable model
> reviews this plan before it is committed. After the last task, another reviews and tests the whole batch
> thoroughly, **before anything is committed**. The findings are fixed, and only then is the batch committed to `main`
> and pushed.

**Goal:** The third part of M8 (spec §4). Part C adds:

- **schedules**: periodic jobs, for the library and for plugins, queued once per slot by whichever worker gets there
  first;
- **carry-over**: what's left of a period becomes a grant in the next, capped and expiring, kept right by an hourly
  schedule;
- **pro-rating**: a person's allowance by the part of the period they're employed and the days a week they work;
- **`weight: "share"`**: hours quotas that count a booking's share of a resource's capacity;
- **balances' privacy**: `balances: "own"`;
- **bridge days**: short stretches of working days that join holidays into a longer break;
- **`<os-balances>`** and React's `Balances`, the admin screens for all of it, and the app's balances panels;
- done-when 4 and 5.

**Architecture:**

- **The engine stays pure.** Three new pure modules:
  - `engine/prorate.py`: the employed share, the part-time share and the rounding;
  - `engine/carry.py`: what's left of the buckets that end with a period;
  - `engine/bridges.py`: bridge-day suggestions from a calendar's day plans.

  `engine/quotas.py`'s allowance takes an optional pro-rating, so the check, the balances and carry-over all use the
  pro-rated allowance through the one function they already share (`allowance_for`). `engine/usage.py`'s hours units
  take the share weight.
- **Schedules** are a declaration (`Schedule(name, job_kind, every)`) collected from the plugins' `schedules()` hook,
  the library's own included. `Scheduler.queue_schedules(now)` inserts each schedule's job for the current slot with
  a unique `key`. The worker loop and `run_due_jobs()` both call it first. It fans out at queue time: one job per
  tenant the schedule's `tenants` query returns, each keyed by schedule, slot and tenant, so kinds always run in a
  tenant (decision 2).
- **Carry-over** is one service function, `carry_over(s, quota, period)`, that makes the grants of `period` right for
  every subject. The hourly `quotas.carry_over` schedule and `POST /v1/quotas/{id}/carry-over` both call it.
- **Balances' privacy** is a new action, `quota.view_balance`, asked with the existing `QuotaSubject` facts, so the
  host keeps the last word.
- **Bridge days** read the resource's resolved calendar and the holidays through `day_plan`, and nothing else.
- **`<os-balances>`** is a small framework-free element in the style of `<os-booking-form>`'s parts. It reads quotas,
  balances, bridge days and the person's bookings through core's API client, and refreshes on live events.

**Tech Stack:**
- Python 3.13: FastAPI, SQLAlchemy 2, Alembic, Pydantic 2, pluggy, pytest with Hypothesis, on SQLite and PostgreSQL;
  ruff; pyright strict.
- TypeScript 5.9 strict: `@open-scheduler/core`, `elements` (Vitest, happy-dom), `react`; the app's web (React 19,
  Vitest); Playwright 1.65.2; Biome 2.6.9.
- No new dependency. The `holidays` library is already one.

**Spec:** `docs/specs/2026-12-08-m8-templates.md`. The parts that bind this plan:
- §1.3 (part C's row), §1.4 done-when 4 and 5, §4.1–§4.7, §9, §10 (part C's rows), §11 (part C), §12, §13 (rows on
  carry-over and pro-rating), §14 decisions 8, 9, 10 and 14's carry-over and privacy points;
- `docs/specs/2026-12-02-m2-rules-engine.md` §3 (calendars, working time), §6 (quotas: §6.1 units, §6.2 usage, §6.3
  buckets, §6.4 the check, §6.5 balances, §6.6 API);
- `docs/specs/2026-12-03-m3-permissions-events.md` §3 (permissions, `decide()`), §4.5 (quotas and privacy), §5
  (events), §7 (jobs);
- `docs/specs/2026-12-05-m5-ui.md` §16.1 (the elements' common attributes, narrow layout) for `<os-balances>`.

## Global Constraints

- **Library first** (CLAUDE.md §4.1). Schedules, carry-over, pro-rating, weight, privacy, bridge days and
  `<os-balances>` are the library's. The app adds only its admin fields, the "Carry over now" button and where it
  places `<Balances>`.
- **The host keeps the last word.** Balances' privacy is an action the host's `authorize` decides; `decide()` is one
  answer.
- **Tenant isolation:** every query is the tenant's. **`POST /v1/schedules/{name}/run`, `POST /v1/quotas/{id}/carry-over`
  and `GET /v1/workspaces/{id}/bridge-days` get isolation tests** (CLAUDE.md §4.12), and the privacy sweep's probes.
- **Stable error codes** (M1 spec §5.6). Every new code's message goes in **core's** message files (ICU, German formal
  "Sie"), added by the task that introduces it: `schedule.not_found` (Task 2), `grant.carried_over` and
  `quota.no_carry_over` (Task 4), `bridge.window` (Task 5). Validation reuses `value.invalid` with new `reason`s.
- **OpenAPI is the contract.** Every new or changed route, model and field has a description; `just gen-client`
  regenerates `openapi.json` and the TS clients; `test_openapi_drift` passes.
- **Every test runs on SQLite and PostgreSQL** (`just test`, `just test-pg`).
- **Code style:** pyright strict and ruff clean; Biome and strict TypeScript.
- **No commit and no push** until the Fable review of the whole batch and its fix pass. Snapshots go to the ledger
  folder after each task.
- **M2 exactly without the new settings.** A quota without `carry_over`, `pro_rate`, `weight` (or with `"time"`) and
  `balances` (or with `"everyone"`) behaves as it does today. Every existing test stays green unchanged, except where
  a decision below says otherwise, with a ruling. The library's own schedule queues nothing for a tenant without a
  carry-over quota (decision 3), so job counts in existing tests don't change.
- **Time zones:** periods are in the workspace's zone (M2 §6.1); "now" for a schedule is the clock's UTC instant,
  turned into each workspace's local date.

## Decisions made while planning (ledgered as rulings in Task 1)

### Schedules

Revised after the plan's independent review (2026-12-09); notes in `private/ledgers/2026-12-09-m8c-plan-review.md`.
Decisions 1–7, 8–14, 15–19, 22–31 are amended in place for its findings C1 and I1–I9; decisions 32–36 are new.

1. **The slot.** A schedule's slot starts at the UTC instant `floor((now − epoch) / every) × every + epoch`, with the
   Unix epoch. `every` is parsed with the library's ISO duration parser (`engine/durations.py`), and must be from
   `PT5M` to `P1D` and divide a day evenly (`PT7M` is refused at load time, as a declaration error), so slots line up
   with midnight UTC.
2. **Queuing once, fanned out at queue time** (amends spec §4.1's "system job"; review I1, I2). `queue_schedules(now)`
   does, for each schedule whose current slot this process hasn't handled yet (an in-memory "last slot" per schedule,
   so the work is at most once per slot per process):
   - asks the schedule's `tenants(engine) -> list[str]` (a Core query on the engine, never a tenant session; the
     default is the tenants with workspaces);
   - inserts one job per tenant, in that tenant, of the schedule's kind, keyed `schedule:<name>:<slot>:<tenant>`, with
     `INSERT … ON CONFLICT (key) DO NOTHING` (both databases support it through SQLAlchemy's dialect inserts), in one
     `db.system_write()`, then `db.jobs_queued()`.

   The job table gains `key` (`String(200)`, nullable, unique). With several workers and instances, only one insert per
   key wins. A missed slot isn't queued. There is no job with the tenant `""`: kinds always run in a tenant with a
   `Context`, and `Running` stays as it is (the plugin API doesn't change). The spec's "system job" with tenant `""` is
   replaced by this; its purpose (one tenant's failure doesn't stop the others; one queue per slot) is kept. Keys of
   done jobs are kept 7 days by the existing prune, longer than `P1D`.
3. **The library's own schedule** is a core declaration, as `_CORE_JOB_KINDS` is for job kinds
   (`plugins/manager.py`): `CORE_SCHEDULES` collected with the plugins' through the same `Schedule` type (amends spec
   §4.1's "the library's own schedules use the same hook": same type and same queuing, not a named plugin). Its
   `tenants` asks for tenants having a quota with `carry_over`, so a tenant without one gets no job, and **every
   existing test keeps its job counts** (review I2).
4. **Where they're queued.** The in-process `Worker._loop` and the CLI worker call `scheduler.queue_schedules(now)`
   before each claim round; `run_due_jobs()` calls it once at its start. Tests use a fake clock.
5. **Switching off.** `Scheduler(schedules=True)`, `create_app(..., schedules=True)`, `OPEN_SCHEDULER_SCHEDULES=off` in
   the engine image's settings, the CLI worker **and the app's own library call** (`open_scheduler_app/app.py`, review
   I7). Off means `queue_schedules` queues nothing; the kinds stay registered, so the route still queues them.
6. **`POST /v1/schedules/{name}/run`** needs `tenant.admin`. It queues the schedule's job for the caller's tenant only
   (keyed `schedule:<name>:manual:<tenant>:<now>`) and answers 202 `{"name", "job_id"}`; the worker runs it (review
   minor: no whole-tenant work inside a request). Unknown name: 404 `schedule.not_found`. A host with its own cron
   calls it per tenant (documented).
7. **The hook.** `HookSpec.schedules() -> Iterable[Schedule]`. `Schedule(name, job_kind, every, tenants=None)` is a
   declaration in `plugins/declarations.py`, its name checked like a job kind's (`<plugin>.<thing>`), its `job_kind`
   required to be a kind the same plugin declares. RESERVED gains `schedule` and `schedules`. Internally the
   declaration is called a "periodic schedule" in messages, so it isn't confused with a kind's retry schedule.

### Carry-over

8. **The grant's amount**, for a subject, quota and the period `P` that ended:
   - the buckets that end with `P`: `P`'s allowance bucket (pro-rated, decision 15) and every positive grant whose
     `valid_until` is `P`'s last day, carry-over grants included;
   - allocate the subject's stored usage (active bookings only, confirmed and requested, as the check counts) plus
     deductions, up to `P`'s last day, over all the subject's buckets, with `engine.quotas.allocate`;
   - the amount is the sum of what those buckets have left, capped at `max`, never below 0, quantized to 4 places.

   Usage of requested bookings counts, so a December request declined in January raises the carry-over at the next
   run (done-when 4). Grants that end after `P` (or never) aren't carried: they're still valid on their own (spec).
9. **One grant per (quota, subject, `carried_from`).** `os_quota_grant.carried_from` (`Date`, nullable) with a unique
   constraint `(tenant_id, quota_id, subject, carried_from)`; nulls don't collide on either database. The grant is
   valid from the next period's first day until `expires_after` later minus a day (`P3M` from 2028-01-01 →
   2028-03-31), or without end. `expires_after` takes date parts only and is at least `P1D` (review minor: `P0D`
   would break the grant's date CHECK).
10. **Kept right while valid** (review I9). For each quota with `carry_over`, a run looks at:
    - the period before the current one (in the workspace's zone, on the clock's date), and
    - every older period whose carry-over grant is still valid today (or has no end), oldest first.

    For each such period and subject:
    - no grant and amount 0 → nothing;
    - no grant and amount > 0 → creates it;
    - a grant still valid → updates its amount, `valid_until` and note if any differs (amount 0 too: kept at 0);
    - a grant that has expired → left as it is.

    Each write goes through the grants' service functions, so it emits `quota_grant.created`/`updated` with the
    system actor; grants never re-check bookings (M2 §6.4).
11. **Which subjects and periods** (review I3). The quota's subjects as balances list them (`_every_subject`: the
    tree's resources, users with usage or grants, or `""`), plus every subject with a carry-over grant for that
    period. A scheduled run skips a period that ended before the quota was created (its `created_at`, in the
    workspace's zone), and, for `per: "resource"`, a resource created after the period ended: the system never saw that
    period. The route (decision 12) may force them.
12. **`POST /v1/quotas/{id}/carry-over`** with `{"period": "YYYY-MM-DD", "force": false}` (any date in the period to
    carry *from*; default: the period before the current one) runs decision 10 for that one period, whatever its
    grants' validity, with decision 11's skips unless `force`. It answers `{"created", "updated", "unchanged"}`. It
    needs `workspace.admin`. A quota without `carry_over` or with `period: "none"`: 409 `quota.no_carry_over`; a
    period that hasn't ended: 422 `value.invalid` (`reason: "period_not_ended"`).
13. **Refused edits.** `PATCH` and `DELETE` of a grant with `carried_from` while its quota has `carry_over`: 409
    `grant.carried_over`. Once `carry_over` is removed from the quota, they're ordinary grants again and may be edited
    or deleted (review I9). Deleting the quota still deletes them.
14. **The note's language** (review I7). The library has no tenant language. A new optional hook protocol,
    `TenantLocale` with `tenant_locale(tenant_id) -> str | None`, picks it, read from `scheduler.hooks` (jobs run
    without request hooks); without it, the engine's `OPEN_SCHEDULER_LOCALE` (default `en`). **The app implements
    `TenantLocale`** from its organization's language (`open_scheduler_app/org_settings.py`). The note's text comes
    from the server's texts (`i18n/en.json`, `de.json`: `quota.carried_over_note`, "Carried over from {period}"), with
    `{period}` the year (`2027`) for yearly quotas and `start – end` otherwise. Clients wanting their own language
    read `carried_from`.
32. **Serialized and bounded** (review I6). The tenant's `quotas.carry_over` job queues one `quotas.carry_over_quota`
    job per quota with `carry_over` (keyed `<schedule key>:<quota id>`, so a retry doesn't duplicate). Each takes the
    quota's lock (`db.lock_quotas`, as grant writes do) before reading usage, and works through subjects in batches of
    500, committing each batch (taking the lock again). The route takes the same lock. A route-versus-job test on
    PostgreSQL ends with one grant.

### Pro-rating

15. **Where it applies.** The pro-rated amount replaces the allowance bucket's amount wherever buckets are made: the
    check (`quota_checks`), the balances, carry-over and the CSV export. It applies to the quota's allowance and to a
    subject's own allowance row, unless that row says `pro_rate: false`. Grants are never pro-rated. **Existing
    allowance rows are migrated to `pro_rate: false`**: they were entered as final amounts (M2 §6.3's part-timer with
    15 days), so turning pro-rating on doesn't reduce them again (review minor). New rows default to `true`.
16. **The inputs.** `QuotaSpec.pro_rate: ProRate | None`. For each resource subject, the service reads the resource's
    `start_field` and `end_field` values (dates; missing or not a date: no bound; an end before the start: employed
    for no day of it) and its resolved calendar's week patterns, and passes `Employment(start, end, weeks)` to the
    engine. A resource whose type lacks the fields counts as employed the whole period, full time.
17. **The part-time share's week.** "The week pattern current on the first day of the period or of the employment,
    whichever is later": the count of weekdays with any working hours in that pattern (a holiday doesn't change the
    pattern). No calendar or no working day in it: the share is 1 (no information, not "works never").
18. **Rounding** applies to the pro-rated result only, in the quota's unit; `"half_or_more_up"` keeps fractions below
    0.5 as they are (BUrlG §5(2)), `"up_day"` is `ceil`. When both shares are 1 the amount is returned untouched, and
    every result is clamped to the full allowance (review I4); a property test holds `0 ≤ result ≤ amount`.
19. **Validation** (`value.invalid` with a `reason`): `pro_rate` only with `per: "resource"` (`pro_rate_per`), never
    with `period: "none"`, and `full_months`/`months_15` only with `year`, `quarter` or `month` periods
    (`pro_rate_period`; review I4); `start_field`/`end_field` keys matching the field key pattern, at least one, not
    equal; `part_time_days` 1–7; `by` and `round` from their lists. Whether the fields exist and are `date` fields
    isn't checked at save (resource types change).

### Weight

21. **`weight`** (`"time"` default, `"share"`) only for `hours` and `working_hours` (`reason: "weight_unit"`), set at
    creation and fixed like `unit` and `per` (`reason: "fixed"`). For each resource of the booking, its measured time
    is multiplied by `amount on that resource / resource capacity` (capacity ≤ 0 or missing, or no amount: weight 1).
    `BookingSpec` (the plugins' candidate type) isn't widened: `booking_usage` takes `capacities: Mapping[str,
    Decimal]` from its two callers (`service/booking_steps.py`, `service/quota_usage.py`), and reads the weight from
    `QuotaSpec.weight` (review minor).
    - `per: "resource"`: the resource's own weighted time.
    - `per: "workspace"` and `per: "user"`: the sum of each resource's weighted time on its own calendar, instead of
      the union's time once.
    Stored usage is recomputed only when a booking changes or on `recompute`, as for every unit.

### Balances' privacy

22. **`balances`** (`"everyone"` default, `"own"`). A new action `quota.view_balance`, asked with `QuotaSubject` facts
    for each subject of an `own` quota whose type isn't private (a quota counting a private type keeps M3 §4.5's
    `quota.view_private`, whatever `balances` says). `decide()`: `workspace.view` and one of: the subject is the
    user; `workspace.admin`; `booking.view_private`. ACTIONS and the `decide()` docs gain it.
23. **Where it's asked** (review C1; amends spec §4.5, which names only balances): everywhere a subject's amounts
    are read, as M3 §4.5's private-type check already is:
    - `GET /v1/quotas/{id}/balances` (listing filters out what the caller can't see; a named `subject` that isn't
      visible is 403);
    - grants and allowances: their lists (filtered), gets (403) and `?subject=` reads;
    - the events of grants and allowances in the event log, the live stream and webhooks/plugin handlers
      (`service/event_reads.py`, `service/webhook_rules.py`): `_subject_facts` gains `balances_own`, and those readers
      ask `quota.view_balance` with it, as they ask `counts_private` today;
    - the CSV balances export; the elements through all of them.

    The booking check's `quota.exceeded` params and the form's usage lines stay as they are (spec §4.5's last point).
    Privacy-sweep probes cover the grant and allowance lists and gets, `/v1/events` and the stream for an `own`
    quota.

### Bridge days

24. **The rule.** A suggestion is a maximal run of working days of length 1 to `max_days`, with days off on both
    sides, such that the days off it joins (the run of days off before, the run itself, the run after) are at least
    twice its length, and those days off include at least one holiday or calendar exception day off **on a weekday the
    week pattern in force would have the person work** (review I5: a holiday on a part-timer's day off, or on a
    Saturday, doesn't count). "Working day": a `day_plan` with working hours. Its cost is the number of days taken,
    whatever their `day_value` (a half-day exception costs a day; ruling). Each suggestion has `take` (dates), `off` (`from`, `to`, `days`), `holidays`
    (names, in the order they fall). Runs off are measured up to 14 days beyond the window on each side, and a
    suggestion is listed when all of its `take` dates are in the window.
25. **The window:** `from` and `to` default to the workspace's current year; `to − from` at most 366 days, `from ≤ to`,
    else 422 `bridge.window`. `max_days` 1–3, default 2. `resource` required, in the workspace's tree, else 404.
    Holidays' names come in the `locale` query parameter's language where the holiday library has it, as the
    calendar routes do (`localized(locale)`; review minor).
26. **No bookings read.** The element leaves out suggestions where the person already has an active booking of any
    type on a `take` date. It asks from today for 12 months (not the calendar year, so December shows next year's).

### `<os-balances>` and the app

27. **Attributes:** `api-base`, `workspace`, `resource` (the subject for `per: "resource"` quotas), `date`,
    `locale`, `theme`, `credentials`, `live`, `bridge-days` (`on` by default; `off` hides them). `per: "user"`
    quotas use the signed-in user from `GET /v1/me`; `per: "workspace"` quotas show the one balance. `date` defaults
    to today in the workspace's zone; the demo pins it (review I8). Rows the reader
    may not see (403) are left out; no quotas: the element shows nothing and sets `hidden`.
28. **Live:** it subscribes like the views (`subscribe`), and refetches (debounced 500 ms) on `booking.*`,
    `series.*`, `quota.*`, `quota_grant.*` and `quota_allowance.*` events of its workspace.
29. **React:** `Balances = component('os-balances', …)` with props `workspace`, `resource`, `date`, `apiBase`,
    `locale`, `theme`, `credentials`, `live`, `bridgeDays`, `getHeaders`.
30. **The app** shows `<Balances>` on a workspace's page for the signed-in person's own resource (the first resource
    of the tree whose `user_id` is theirs) when the workspace has quotas, and in the "New booking" dialog beside the
    form (below it on narrow screens), for the resource the form is booking for: it follows the form's
    `change`/draft event, and shows nothing while the form has no single person resource (review minor). The booking form element doesn't gain a side panel:
    spec §4.7's "booking form's side panel" is the app's dialog (ruling).
31. **The admin screens:** the quota form gains "Carry over" (max, expires after), "Pro-rating" (start and end field
    from the workspace's resource types' `date` fields, how to count, part-time days, rounding), "Count by share"
    (`weight`, on create only, for hours units) and "Balances visible to" (`balances`); the allowance rows gain "Don't
    pro-rate"; the grants list marks carried-over grants and disables their edit and delete; the balances list shows
    the full allowance beside a pro-rated one, with a person picker that previews one subject's pro-rated allowance
    (`?subject=`; spec §4.3's preview, after the quota's settings are saved: ruling); "Carry over now" posts
    `carry-over` for a chosen period, with "Include people added later" for `force`.
33. **The e2e tests don't depend on today** (review I8). The demo seed makes last year's usage and runs the carry-over
    service for it with `force`, and its page pins `<os-balances date>` to 1 February of the seeded year; the app's
    flow uses a carry-over without expiry, so it's visible whatever the date.
34. **`year_start_month` changed after carry-over grants exist** can make periods overlap earlier grants: documented,
    not prevented (the admin removes the old grants once `carry_over` is off, decision 13).
35. **New error codes:** `schedule.not_found`, `quota.no_carry_over`, `grant.carried_over`, `bridge.window`, with
    core messages in English and German.
36. **The engine image** gains `OPEN_SCHEDULER_LOCALE` (decision 14) and `OPEN_SCHEDULER_SCHEDULES` (decision 5),
    listed by `describe` and in `docs/self-hosting.md`.

## File Structure

**Library** (`python/open-scheduler/src/open_scheduler/`):
- `engine/prorate.py` (new): `ProRate`, `Employment`, `pro_rated(amount, period, employment, rule) -> Decimal`.
- `engine/carry.py` (new): `CarryOver`, `carried(quota, allowances, grants, usage, period, employment) -> Decimal`.
- `engine/bridges.py` (new): `Bridge`, `bridge_days(calendar, start, end, max_days, holidays, language) -> list[Bridge]`.
- `engine/quotas.py`: `QuotaSpec` gains `pro_rate`, `weight`, `carry_over`, `balances`; `AllowanceSpec` gains
  `pro_rate: bool = True`; `allowance_for` and `buckets` take `employment`; `Balance` gains `allowance_full`.
- `engine/usage.py`: the share weight.
- `plugins/declarations.py`, `plugins/spec.py`, `plugins/manager.py`: `Schedule`, the hook, `plugins.schedules`.
- `service/jobs.py`, `service/worker.py`, `service/__init__.py`: `key`, `queue_keyed`, `queue_schedules`,
  `schedules=`.
- `service/schedules.py` (new): running a schedule for one tenant; the route's service.
- `service/carry_over.py` (new): `carry_over(s, quota, period, *, today, rerun)`; the `quotas.carry_over` kind.
- `service/quotas.py`, `service/quota_usage.py`: the new fields, validation, employment reads, refusals,
  `allowance_full`, privacy.
- `service/visibility.py`, `permissions.py`, `hooks.py`: `quota.view_balance`, `TenantLocale`.
- `service/bridges.py` (new) and `api/routes/bridges.py` (new); `api/routes/schedules.py` (new); `api/routes/quotas.py`
  (carry-over route).
- `storage/models.py`, `storage/migrations/versions/0015_quotas_over_time.py` (new).
- `schemas.py`, `i18n/en.json`, `i18n/de.json`, `api/app.py`, `server/settings.py`, `cli.py`.
- `service/template_apply.py`, `service/template_export.py`, `data_out/csv_exports.py`: the new quota fields and
  `allowance_full`.

**Tests** (`python/open-scheduler/tests/`):
- `engine/test_prorate.py`, `engine/test_carry.py`, `engine/test_bridges.py` (new; tables and properties).
- `engine/test_usage_examples.py` (share weight cases).
- `service/test_schedules.py`, `service/test_carry_over.py`, `service/test_pro_rating.py`,
  `service/test_quota_weight.py`, `service/test_balances_privacy.py`, `service/test_bridges.py` (new).
- `api/test_schedules_api.py`, `api/test_carry_over_api.py`, `api/test_bridges_api.py` (new);
  `api/test_tenant_isolation.py`, `api/test_privacy_sweep.py`, `api/test_quotas_api.py`.
- `storage/test_upgrade_0015.py` (new).
- `test_docs.py`.

**TypeScript:**
- `js/core/src/i18n/en.json`, `de.json`: the new codes and `ui.balances.*`.
- `js/elements/src/os-balances.ts` (new), `js/elements/src/balances/*.ts` (new: model, render), `index.ts`,
  `standalone.ts`; tests `js/elements/test/balances-*.test.ts`.
- `js/react/src/index.ts`, `types.ts`; a React test.
- `examples/fastapi/static/balances.html` (new), `examples/fastapi/src/demo_host/app.py` (route),
  `examples/fastapi/src/demo_host/seed.py` (a quota with carry-over and pro-rating, a holiday calendar);
  `js/e2e/tests/balances.spec.ts` (new).
- `js/app-web/src/admin/quotas.tsx`, `quota-grants.tsx`, `quota-balances.tsx`, `src/pages/workspace.tsx`, the booking
  dialog, `src/i18n/en.json`, `de.json`; their tests; `js/e2e/tests-app/` (an admin carry-over/pro-rating step).

**Docs:** `docs/getting-started.md` (schedules, carry-over, pro-rating with examples, weight, privacy, bridge days,
`<os-balances>`), `docs/self-hosting.md` (`OPEN_SCHEDULER_SCHEDULES`, schedules and the worker), the spec's
amendments, `docs/roadmap.md`.

## Review Focus

1. **Year boundaries in zones far from UTC.** A workspace in `Pacific/Auckland` or `America/Los_Angeles` gets its
   carry-over grant within an hour of its own local midnight, from the right period, and a run at 23:30 UTC on Dec 31
   doesn't carry a year that hasn't ended locally. Test in Task 4 with a fake clock on both sides of local midnight.
2. **Two workers queue one slot.** Two threads calling `queue_schedules` for the same instant on PostgreSQL end with
   one job; a duplicate never retries forever or poisons the transaction around it. Test in Task 2 (PostgreSQL threads).
3. **Pro-rating with odd data.** An end date before the start date, a start after the period, a leaver on the
   period's first day, a non-date string in the field, a calendar with no working days, `part_time_days` smaller than
   the pattern's days: none raises; the share is 0..1 and the result never exceeds the full allowance. Property test
   in Task 1, examples in Task 3.
4. **Carry-over feeding itself.** A carry-over grant that ends exactly at the next period's end is carried again
   (decision 8, capped); one with no expiry never is; rerunning twice changes nothing; a deleted subject's resource
   (its grants deleted with it) doesn't break the run. Tests in Task 4.
5. **Bridge days at the window's edges and with long holidays.** A holiday on the window's first day, Christmas to New
   Year spanning two years, a calendar where every weekday is off, `max_days=3` with two holidays in one week: the
   suggestions are right and none falls outside the window. Tests in Task 1 (engine) and Task 5 (route).

---

### Task 1: Ledger, rulings, and the engine: pro-rating, carry-over, bridge days, share weight

**Files:** `engine/prorate.py`, `engine/carry.py`, `engine/bridges.py` (new); `engine/quotas.py`, `engine/usage.py`;
tests `engine/test_prorate.py`, `engine/test_carry.py`, `engine/test_bridges.py` (new), `engine/test_usage_examples.py`,
`engine/test_quotas_properties.py`.

**Interfaces:**
- Produces:
  - `ProRate(start_field: str | None, end_field: str | None, by: Literal["full_months","months_15","days"],
    part_time_days: int | None, round: Literal["none","up_half_day","half_up_half_day","half_or_more_up","up_day"])`;
  - `Employment(start: date | None, end: date | None, weeks: Sequence[WeekPattern])`;
  - `employed_share(period, employment, by) -> Fraction`, `part_time_share(period, employment, days) -> Fraction`,
    `pro_rated(amount: Decimal, period: Period, employment: Employment, rule: ProRate) -> Decimal`;
  - `allowance_for(quota, allowances, period, employment=None) -> Decimal | None` (pro-rated when the quota has
    `pro_rate` and the applying row allows it) and `full_allowance_for(...)`; `buckets(..., employment=None)`;
  - `CarryOver(max: Decimal | None, expires_after: str | None)`;
    `carried(quota, allowances, grants, usage, period, employment=None) -> Decimal`;
    `carry_valid_until(period, expires_after) -> date | None`;
  - `Bridge(take: tuple[date, ...], off_from: date, off_to: date, off_days: int, holidays: tuple[str, ...])`;
    `bridge_days(calendar: Calendar, start: date, end: date, max_days: int, *, holidays=holiday_names,
    language=None) -> list[Bridge]`;
  - `booking_usage(..., weight="time")` with resources' capacity and amounts in `BookingSpec`.

- [ ] **Step 1:** Create the ledger (its first line names this plan) with decisions 1–36 as `Task 1: Ruling: …`
  lines, each with its cost if wrong.
- [ ] **Step 2: failing tests:**
  - `test_prorate.py`, against a table (spec done-when 4): Carol, joined 2027-07-01, three days a week, 30 a year,
    full months, five-day reference → 9; Dave, joined 2027-07-02, full time → 30 × 5/12 = 12.5 → `half_or_more_up` → 13;
    joiners on the 1st, 2nd, 15th and 16th under each `by`; leavers on the 14th, 15th, last day; a leaver and joiner
    in one period; each `round` on 2.25, 2.5, 2.75; `months_15` and `days` cases; a monthly period; the pattern current
    on the employment's first day, not the period's. Review Focus 3's odd data. Shares of 1 return the amount untouched
    (12.5 with `up_day` stays 12.5); a weekly period with `days` works.
  - A Hypothesis property: for any period, employment and rule, `0 ≤ pro_rated(a) ≤ a` for `a ≥ 0`.
  - `test_carry.py`: the cap; nothing used → the allowance (capped); a grant ending with the period carried, one
    lasting beyond it not; a carry-over grant ending at the period end carried again (capped); usage taken first
    from the bucket that runs out first; requested and confirmed alike (the caller passes usage); deductions; negative
    leftovers never below 0; `carry_valid_until` for `P3M`, `P1Y`, `None`, and a monthly period.
  - `test_bridges.py`: German 2027 (Bavaria) and 2026 holiday years: Ascension Thursday → the Friday (1 for 4);
    an ordinary Friday isn't one; a Tuesday holiday → Monday; `max_days=3` Mon–Wed before a Thursday holiday (3 for
    6); Christmas–New Year across two years; a holiday on the window's first day; a calendar with no working days
    → none; an exception day off counts like a holiday; part-day exceptions are working days; a three-day part-timer
    (Mon–Wed) with Good Friday → nothing from it (`max_days=3`); a full-timer's Saturday holiday → nothing.
  - `test_usage_examples.py`: `weight="share"`: half of a person's capacity for a 40-hour week → 20 hours per
    resource; `per: workspace` two people half-time → 40; capacity 0 → weight 1; `time` unchanged.
  - `test_quotas_properties.py`: the existing properties still hold with `employment=None`.
- [ ] **Step 3:** `uv run pytest open-scheduler/tests/engine -q` → FAIL (no modules).
- [ ] **Step 4:** implement.
- [ ] **Step 5:** tests and pyright → PASS. Snapshot and the ledger line.

### Task 2: Schedules

**Files:** `plugins/declarations.py`, `plugins/spec.py`, `plugins/manager.py`, `service/jobs.py`, `service/worker.py`,
`service/__init__.py`, `service/schedules.py` (new), `api/routes/schedules.py` (new), `api/app.py`,
`server/settings.py`, `cli.py`, `python/open-scheduler-app/src/open_scheduler_app/app.py` and settings,
`storage/models.py`, `storage/migrations/versions/0015_quotas_over_time.py` (new: the job `key` first; Task 3 adds the
quota columns to the same migration before its upgrade test), `schemas.py`,
core i18n; tests `service/test_schedules.py`, `api/test_schedules_api.py`, `tests/plugins/…` (the declaration's
checks), the isolation and privacy-sweep probes.

**Interfaces:**
- Produces: `Schedule(name: str, job_kind: str, every: str, tenants: Callable[[Engine], list[str]] | None = None)`;
  `CORE_SCHEDULES`; `Plugins.schedules: dict[str, Schedule]`; `Scheduler.queue_schedules(now: datetime) -> list[str]`
  (the keys it inserted); `jobs.queue_keyed(engine, tenant, kind, payload, key, now) -> bool` (Core insert, on
  conflict nothing); `Scheduler(schedules: bool = True)`, `create_app(..., schedules=True)`;
  `POST /v1/schedules/{name}/run` → 202 `ScheduleRunOut{name, job_id}`. `Running` doesn't change.
- Consumes: nothing new.

- [ ] **Step 1: failing tests:**
  - a test plugin's schedule `PT5M` with a kind that records its runs: `run_due_jobs()` at 10:02 queues
    `schedule:<name>:…T10:00:00Z` once; a second call at 10:04 queues nothing; at 10:06 the next slot; a clock jumping
    from 10:02 to 11:31 queues only 11:30's slot (missed slots aren't queued);
  - the slot fans out to the tenants the schedule's `tenants` returns (default: tenants with workspaces), each job
    keyed per tenant and running in its tenant with a context; one tenant's failure retries alone and the other's
    job finishes; no job with tenant `""` exists;
  - the library's carry-over schedule queues nothing in a tenant without a carry-over quota (existing tests' counts
    stay);
  - `schedules=False` queues nothing; the route still queues;
  - **two threads** queue the same slot on PostgreSQL: one job (Review Focus 2); on SQLite, sequential calls;
  - declarations: `every` outside `PT5M`–`P1D` or not dividing a day, a `job_kind` the plugin doesn't declare, a
    reserved name → the plugin is refused with its reason, as other declarations are;
  - the route: `tenant.admin` queues it for its own tenant only (202; the job runs in that tenant; another tenant's
    rows untouched); without `tenant.admin` 403; unknown name 404 `schedule.not_found`; isolation and privacy-sweep
    probes;
  - `OPEN_SCHEDULER_SCHEDULES=off` and `OPEN_SCHEDULER_LOCALE` read by the engine settings and the CLI worker, and
    passed by the app's own library call (`python/open-scheduler-app/…/app.py`, with an app test); `describe` lists
    them.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3:** implement (migration 0015 with the job `key` and its unique index).
- [ ] **Step 4:** the tests, the plugin tests, `just gen-client` → PASS. Snapshot and the ledger line.

### Task 3: The quota's new settings: pro-rating, weight, privacy flag, carry-over config

**Files:** `storage/models.py` and migration 0015 (quota columns `carry_over` JSON, `pro_rate` JSON, `weight`
`String(16)` default `"time"` with a CHECK, `balances` `String(16)` default `"everyone"` with a CHECK; allowance
`pro_rate` `Boolean` default true; grant `carried_from` and its unique constraint), `schemas.py`, `service/quotas.py`,
`service/quota_usage.py`, `engine` callers, `service/template_apply.py`, `service/template_export.py`,
`data_out/csv_exports.py`; tests `service/test_pro_rating.py`, `service/test_quota_weight.py`, `api/test_quotas_api.py`,
template round-trip tests, `storage/test_upgrade_0015.py`.

**Interfaces:**
- Produces: `QuotaIn|Patch|Out.carry_over: CarryOverIn | None`, `.pro_rate: ProRateIn | None`,
  `.weight: Literal["time","share"]`, `.balances: Literal["everyone","own"]`; `QuotaAllowanceIn|Patch|Out.pro_rate:
  bool`; `QuotaGrantOut.carried_from: date | None`; `BalanceOut.allowance_full: Decimal | None`;
  `employments(s, quota, subjects) -> dict[str, Employment]` in `quota_usage.py`.
- Consumes: Task 1's engine.

- [ ] **Step 1: failing tests:**
  - validation reasons (decisions 19 and 21): `pro_rate_per`, `weight_unit`, `fixed` for `weight`, field keys,
    `part_time_days`, `expires_after` an ISO period, `max ≥ 0`; `carry_over` refused with `period: "none"`
    (`reason: "carry_over_period"`);
  - pro-rating through the service: a resource type with `joined`/`left` date fields and a three-day calendar, a
    30-day yearly quota → Carol's balance `allowance` 9, `allowance_full` 30; Dave 13; an allowance row with
    `pro_rate: false` → 30; the quota check rejects Carol's 10th day; the CSV balances export has both;
  - `weight: "share"` through the service: a 50% booking on a 40-hour week → 20 hours used (resource); a project
    quota `per: workspace` with two people at 50% → 40;
  - template export and apply round-trip the new fields; a pre-0015 template (without them) applies with defaults;
  - `pro_rate_period` (with `none`, and the month rules with `week`/`day`); `expires_after` `P0D` and `PT5H` refused;
  - the upgrade test: 0014 → 0015 keeps quotas, allowances (migrated to `pro_rate: false`) and grants with the
    defaults, the diff is empty, and the downgrade removes every column, the job key and the unique constraint.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3:** implement.
- [ ] **Step 4:** the tests, the whole library suite on SQLite, `just gen-client` → PASS. Snapshot and the ledger
  line.

### Task 4: Carry-over

**Files:** `service/carry_over.py` (new), `service/quotas.py` (refusals, the route's service), `api/routes/quotas.py`,
the core schedule and its two kinds, `python/open-scheduler-app/…` (`TenantLocale`), `hooks.py` (`TenantLocale`), `i18n/en.json`, `de.json`, core i18n; tests
`service/test_carry_over.py`, `api/test_carry_over_api.py`, isolation and privacy-sweep probes.

**Interfaces:**
- Produces: `carry_over(s, quota, period_day: date, *, today: date, rerun: bool) -> CarryOverOut`;
  the job kind and schedule `quotas.carry_over` (`PT1H`); `POST /v1/quotas/{id}/carry-over` (`CarryOverIn{period}`
  → `CarryOverOut{created, updated, unchanged}`); `TenantLocale` protocol.
- Consumes: Tasks 1–3.

- [ ] **Step 1: failing tests** (a fake clock; done-when 4's table):
  - Bob used 26 of 30 in 2027, `max: 5`, `expires_after: P3M`: a run at 2028-01-01T00:30 local makes a grant of 4,
    valid 2028-01-01 to 2028-03-31, `carried_from` 2027-01-01, note "Carried over from 2027"; a December request
    declined on 2028-01-05 → the next run updates it to the new amount (capped at 5);
  - the cap, no expiry, nothing to carry (no grant), a grant that drops to 0 (kept at 0), an expired grant left
    alone, a rerun with `rerun=True` fixing an expired one, two runs in a row changing nothing;
  - zones: Review Focus 1 (Auckland and Los Angeles around local midnight);
  - grants that end after the period aren't carried; a carry-over grant ending at the next period's end is carried
    again (Review Focus 4);
  - skips (decision 11): a quota created this year carries nothing from last year; a resource created after the
    period ended gets nothing; the route with `force` does both;
  - revisits (decision 10): an older still-valid grant (no expiry) is corrected; a changed `expires_after` updates
    `valid_until`; removing `carry_over` makes the grants editable and deletable;
  - per-quota jobs with the quota's lock; 2,000 resources complete in batches; the route and the job at once on
    PostgreSQL → one grant; a period that hasn't ended → 422 `period_not_ended`;
  - the app's `TenantLocale` from the organization's language (an app test);
  - refused: `PATCH`/`DELETE /v1/quota-grants/{id}` of a carried grant → 409 `grant.carried_over`;
  - events: the run emits `quota_grant.created`/`updated` with the system actor;
  - the schedule: `run_due_jobs()` at a slot fans out and makes the grants in each tenant; a tenant with
    `TenantLocale` returning `de` gets "Übertrag aus 2027";
  - the route: `workspace.admin` only (403 otherwise), 409 `quota.no_carry_over`, counts in the answer; isolation and
    privacy-sweep probes.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3:** implement.
- [ ] **Step 4:** the tests, the library suite, `just gen-client` → PASS. Snapshot and the ledger line.

### Task 5: Balances' privacy and bridge days

**Files:** `permissions.py`, `hooks.py`, `service/visibility.py`, `service/quotas.py`, `data_out/csv_exports.py`,
`service/bridges.py` (new), `api/routes/bridges.py` (new), `api/app.py`, core i18n; tests
`service/event_reads.py`, `service/webhook_rules.py`;
`service/test_balances_privacy.py`, `service/test_bridges.py`, `api/test_bridges_api.py`, `tests/test_permissions.py`,
isolation and privacy-sweep probes.

**Interfaces:**
- Produces: the action `quota.view_balance`; `bridge_days(ctx, workspace_id, resource_id, start, end, max_days,
  language) -> BridgeDaysOut`; `GET /v1/workspaces/{id}/bridge-days` → `BridgeDaysOut{items: [BridgeOut{take, off:
  {from, to, days}, holidays}]}`.
- Consumes: Task 1's `bridge_days`, Task 3's `balances` column.

- [ ] **Step 1: failing tests:**
  - `own`: the subject's user reads their balance; a colleague doesn't (listing leaves them out; naming them 403);
    `workspace.admin` and `booking.view_private` holders read all; a private type's quota keeps M3's rule (an admin
    without `view_private` still doesn't see it); `per: "user"` subjects; the CSV export follows; a host's
    `authorize` overriding `quota.view_balance` wins; for an `own` quota the grants and allowances (lists, gets,
    `?subject=`), `/v1/events`, the live stream and webhooks hide a colleague's (review C1), with privacy-sweep
    probes;
  - `decide()` unit tests for the new action;
  - bridge days: Thursday holiday → Friday; the resource's own calendar and holidays; an exception day off; the
    window defaults to the workspace's year; `locale=de` names; `bridge.window` for more than 366 days or `from > to`; `max_days` out of
    range → 422; a resource outside the tree → 404; no `workspace.view` → 403/404 as the workspace routes do;
    Review Focus 5's edges; isolation and privacy-sweep probes.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3:** implement.
- [ ] **Step 4:** the tests, the library suite, `just gen-client` → PASS. Snapshot and the ledger line.

### Task 6: TypeScript: `<os-balances>`, React's `Balances`, the demo

**Files:** `js/core/src/i18n/*.json` (`ui.balances.*`: allowance, of full, used, requested, left, expires on, bridge
days, "1 day for 4 off" with ICU plurals); `js/elements/src/os-balances.ts` and `js/elements/src/balances/` (new),
`index.ts`, `standalone.ts`; `js/react/src/index.ts`, `types.ts`; tests in elements and react;
`examples/fastapi/static/balances.html`, `src/demo_host/app.py`, `seed.py`; `js/e2e/tests/balances.spec.ts`.

**Interfaces:**
- Produces: `<os-balances>` (decisions 27–28), `BalancesModel` (pure: load, rows, bridges, the reader's subject),
  `Balances` in React (decision 29).
- Consumes: the regenerated client (Tasks 2–5).

- [ ] **Step 1: failing tests:**
  - the model: one row per visible quota, a 403 row left out, `per: user` uses `/v1/me`, `allowance_full` shown only
    when it differs, expiring amounts with dates in the locale, bridge days without already-booked ones, `date`
    picks the period, no quotas → hidden;
  - the element: renders the rows in English and German, narrow layout under 600 px, theme sheets, refreshes on a
    live `quota_grant.updated` event (debounced), stops live when disconnected;
  - React: `Balances` passes its props through;
  - the demo's e2e (decision 33: `date` pinned to 1 February of the seeded year): `/demo/balances` shows the seeded
    person's carry-over expiring on 03-31, a pro-rated allowance "13 of 30", and a bridge day; German; a phone width.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3:** implement.
- [ ] **Step 4:** Vitest in core, elements and react, typecheck, lint, `just e2e balances` → PASS. Snapshot and the
  ledger line.

### Task 7: The app, end to end, docs

**Files:** `js/app-web/src/admin/quotas.tsx`, `quota-grants.tsx`, `quota-balances.tsx`, `src/pages/workspace.tsx`,
the booking dialog, `src/i18n/en.json`, `de.json`; their tests; `js/e2e/tests-app/quotas-over-time.spec.ts` (new) and
`playwright.app.config.ts` (the German project's `testMatch`); `docs/getting-started.md`, `docs/self-hosting.md`,
`deploy/compose/.env.example`, the spec's amendments, `docs/roadmap.md`, `tests/test_docs.py`.

**Interfaces:**
- Consumes: everything above.

- [ ] **Step 1: failing tests:**
  - the quota form (decision 31): carry-over, pro-rating (the date fields offered from the resource types), weight
    only on create and only for hours units, balances; a stored value the lists don't offer stays "as saved"; the
    body sends only what changed;
  - allowance rows' "Don't pro-rate"; carried grants marked and not editable; balances show "13 of 30";
    "Carry over now" posts the period and reports the counts; a 409 `quota.no_carry_over` shown through `problemOf`;
  - the workspace page shows `<Balances>` for the person's own resource when there are quotas and not otherwise; the
    booking dialog shows it beside the form for the person the form books for, and nothing without one; the balances
    screen's person picker previews a pro-rated allowance;
  - e2e in English and German: an admin sets carry-over (no expiry) and pro-rating on a quota, runs "Carry over now"
    for last year with "Include people added later", and the person sees their carried days and pro-rated allowance
    on the workspace page;
  - `test_docs`: the guide's new examples run (block count updated) and a phrase test for part C.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3:** implement; the guide's sections on schedules, carry-over, pro-rating (with the BUrlG example),
  weight, balances' privacy, bridge days and `<os-balances>`; self-hosting's `OPEN_SCHEDULER_SCHEDULES` and the
  per-tenant route for hosts with their own cron; the spec's "Amended in part C" notes for every ruling that differs
  from its text; the roadmap's M8 row.
- [ ] **Step 4:** app-web Vitest, typecheck, lint, `just e2e-app`, `test_docs` → PASS. Snapshot and the ledger line.

### Task 8: Whole-batch verification and review (no code of its own)

- [ ] **Step 1:** `just lint`, `just test`, `just test-pg`, `just e2e`, `just e2e-ui-only`, `just e2e-app`, Vitest in
  every package, under a stall watch → all green.
- [ ] **Step 2:** the review package; a Fable sub-agent reviews and tests the whole batch with this plan's Review
  Focus and the ledger's rulings.
- [ ] **Step 3:** re-grade; one fix pass for Critical and Important findings, each RED → GREEN; minors and rulings to
  the ledger; the suites again.
- [ ] **Step 4:** commits as tony158 (`-s`, a blank line after each subject), `scan_push` read, push as a fast-forward,
  the ledger backed up, memory updated.
