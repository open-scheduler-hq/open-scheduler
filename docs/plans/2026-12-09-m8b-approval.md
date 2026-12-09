# M8 Part B: Approval Stages, Field Approvers and Substitutes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Execution method chosen by the owner:** native (implemented in one session). A sub-agent on the Fable model
> reviews this plan before it is committed. After the last task, another reviews and tests the whole batch
> thoroughly, **before anything is committed**. The findings are fixed, and only then is the batch committed to `main`
> and pushed.

**Goal:** The second part of M8 (spec §3). Part B adds:

- approval in stages on a booking type, each stage approved by a permission's holders or by the people a resource's
  `principals` field names;
- named substitutes who approve for someone while they're away;
- the history, events and notices of each stage;
- "Waiting for: Team lead (1 of 2)" in the elements, the stage editor, and the app's "Substitutes" settings;
- done-when 3.

**Architecture:** The booking type stores `approval_stages`. A requested booking stores `approval_stage`, the key of
the stage it waits at.

`POST /v1/bookings/{id}/approve` approves the current stage: an earlier stage moves the booking on, with a
`booking.stage_approved` event; the last one confirms it, as today.

Who may act is still the host's `authorize`. For `booking.approve`, the library adds two facts:
- `stage_permission`, the permission whose holders approve the current stage;
- `stage_approver`, whether the user is named in the stage's field, or substitutes for someone who may act on it.

The ready-made `decide()` combines them with `workspace.admin`'s escalation. Every place that already asks
`booking.approve` picks this up through `Context.allowed`: the endpoint, the timeline's `allowed`, the inbox, the
comments' visibility and the notices' recipient checks.

Substitutes are a new table with its own routes and events.

On the TypeScript side:
- core gains a `waitingFor()` helper and its texts;
- the elements show it;
- the app edits stages in the booking-type editor and substitutes in the organization's settings.

**Tech Stack:**
- Python 3.13: FastAPI, SQLAlchemy 2, Alembic, Pydantic 2, pluggy, pytest with Hypothesis, on SQLite and PostgreSQL;
  ruff; pyright strict.
- TypeScript 5.9 strict: `@open-scheduler/core` and `elements` (Vitest, happy-dom); the app's web (React 19, Vitest);
  Playwright 1.65.2; Biome 2.6.9.
- No new dependency.

**Spec:** `docs/specs/2026-12-08-m8-templates.md`. The parts that bind this plan:
- §1.3 (part B's row), §1.4 done-when 3, §3.1–§3.5, §9, §10 (part B's rows), §11 (part B), §12, §13 (rows 3 and 4), §14
  decisions 2, 3 and 14's first point;
- `docs/specs/2026-12-02-m2-rules-engine.md` §5 (statuses, history) and §7 (series);
- `docs/specs/2026-12-03-m3-permissions-events.md` §2.3 (facts), §3 (permissions, `decide()`), §4 (privacy), §5
  (events);
- `docs/specs/2026-12-06-m7-app.md` §2 (notices), §3.5 (the inbox), §6 (settings);
- part A's plan for `principals` values (`docs/plans/2026-12-08-m8a-fields-and-rules.md`).

## Global Constraints

- **Library first** (CLAUDE.md §4.1). Stages, field approvers and substitutes are the library's. The app adds only the
  "Substitutes" screen and the stage editor.
- **The host keeps the last word** (spec §3.2). The library computes facts; `authorize` decides; `decide()` is one
  answer.
- **Tenant isolation:** every query is the tenant's. **`GET|POST|DELETE /v1/approval-substitutes` get isolation
  tests** (CLAUDE.md §4.12).
- **Privacy** (M3 §4):
  - A field approver or a substitute never reads a private field without `booking.view_private`. This is tested as a
    property (Task 3).
  - Substitution never carries `booking.view_private`, `booking.self_approve` or admin rights.
- **Stable error codes** (M1 spec §5.6). Every new code's message goes in **core's** message files (ICU, German formal
  "Sie"), added by the task that introduces the code: `booking.stale_stage` (Task 2); `substitute.self`,
  `substitute.too_long`, `substitute.no_view` (Task 4). Stage validation reuses `value.invalid` with new `reason`s, which need no message of their own.
- **OpenAPI is the contract.** Every new or changed route, model and field has a description; `just gen-client`
  regenerates `openapi.json` and the TS client; `test_openapi_drift` passes.
- **Every test runs on SQLite and PostgreSQL** (`just test`, `just test-pg`).
- **Code style:** pyright strict and ruff clean; Biome and strict TypeScript.
- **No commit and no push** until the Fable review of the whole batch and its fix pass. Snapshots go to the ledger
  folder after each task.
- **M2 exactly without stages.** A type with no `approval_stages` behaves as it does today, through the implicit stage
  `{"key": "approval", "approvers": {"permission": "booking.approve"}}`. Every existing test stays green unchanged,
  except where a decision below changes behaviour on purpose (decision 3's escalation); such tests change in the
  task that makes the change, with a ruling.

## Decisions made while planning (ledgered as rulings in Task 1)

Revised after the plan's independent review (2026-12-09); notes in `private/ledgers/2026-12-09-m8b-plan-review.md`.
Decisions 18–31 answer its findings, and decisions 1, 4, 5, 7, 11, 13–16 are amended in place.

1. **Two facts, not one.** `BookingFacts` gains two fields:
   - `stage_approver: bool = False` (spec §3.2);
   - `stage_permission: str | None = "booking.approve"`: the permission whose holders approve the current stage.
     It's None for a field stage that has a current principal, and `booking.approve` when the stage falls back.

   - `escalation: bool = True`: whether `workspace.admin` counts. The library sets it false only when it asks as the
     person a substitute stands in for (decision 11), so substitution never carries admin rights (spec §3.3).

   The spec names only `stage_approver`. But `decide()` sees nothing but the check, so it needs the stage's permission
   to answer "the stage's permission is held". The defaults keep M3's behaviour for hosts and tests that build facts by
   hand. The facts are computed only when the action is `booking.approve` (and on `workspace.approve`, decision 4), so
   every other check reads nothing new. For a booking that isn't requested, see decision 19.
2. **`decide()` for `booking.approve`:**
   - involved: `booking.self_approve`, as today, at any stage;
   - otherwise: `stage_approver`, or `stage_permission` held, or `workspace.admin` held when `escalation`.

   All three also need `workspace.view`, as today.
3. **Escalation goes through `decide()`.** `workspace.admin` approving or declining at any stage is a `decide()` rule.
   A custom role with `workspace.admin` and without `booking.approve` can now approve, which it couldn't before. That
   is spec §3.1's escalation; any test asserting otherwise changes in Task 3, with this ruling.
4. **`workspace.approve`** (what UIs offer, and the inbox's scope) is allowed by `booking.approve`,
   `booking.self_approve` or `workspace.admin`. It's also allowed when its facts' `stage_approver` is true.
   - The service passes those facts, with `stage_approver` meaning one of:
     - the user is named, by id or by one of their groups, in a stage's field of one of the workspace's booking types,
       on a resource of its tree;
     - the user has a current substitute row there (any workspace, or this one).
     - the user's permissions there (from their role assignments) include a stage permission of one of the
       workspace's types, such as a plugin's `hr.approve`.
   - This over-approximates, which is fine: it's a hint and a scope, and each booking is still checked.
   - It's computed once per operation: the field scan is skipped for workspaces whose types have no field stage, and
     the types, trees and fields are read for all the workspaces asked about in one query each.
   - `hooks.py` documents that `workspace.approve` now carries facts.
5. **Where the stage lives.** The new `os_booking.approval_stage` column (`String(64)`, nullable) holds the key a
   request waits at, and is null for every other status.
   - Migration `0014` backfills `"approval"` for requested rows and adds the other columns and the table (Task 2).
   - A series' `approval_stage` isn't stored. It's computed over the set the series' approve acts on: its requested
     occurrences that haven't started. It's the stage of the earliest of them by start, or null when there's none
     (decision 22). `series_stages(s, ids)` computes it for many series in one query, and the callers of `series_out`
     pass it in.
6. **A changed request starts again at the first stage.** This covers moving it, resizing it, its resources, amounts or
   type, and whom it's for: the `changed` of `Bookings.update` and the series' equivalent. It applies whether the
   booking was confirmed (M2 §5.2's "approval again") or still requested, since earlier stages approved other times.
7. **Changing a type's stages** re-stages its requests in the type update's transaction:
   - requests whose key is gone move to the first stage;
   - their ids are read, locked in id order (`db.lock_bookings`, M2 §8.3), and each is updated with a version bump and
     a `booking.updated` event whose `changes` hold `approval_stage`, so `If-Match`, clients and notices see it
     (decision 23);
   - the same applies when stages appear or disappear, and when `approval` is switched, since both change the
     effective stages: the implicit key is `approval`.
8. **Stages are stored whatever `approval` is,** and used only while it's `required`. An admin can switch approval
   off and on without losing the stages. Spec §3.1 says "a required one may list"; this is more permissive and
   harmless.
9. **Validating `approval_stages`** (`value.invalid` at `approval_stages.<i>.<part>`, each with a `reason`):
   - at most 5 (`too_many`, `max: 5`);
   - keys match `^[a-z][a-z0-9_]{0,63}$` (`key_pattern`), and are unique (`duplicate`);
   - `label` is 1–100 characters;
   - `approvers` holds exactly one of `permission` and `field`, a Pydantic union;
   - a `permission` must be one of the role model's permissions, core's or an active plugin's (`unknown_permission`);
   - a `field` must be a `principals` field of at least one of the tenant's resource types when the type is saved
     (`stage_field_type`), as part A's `concurrent` scope is checked.

   A field removed later makes its stage fall back (decision 10).
10. **Field approvers** (spec §3.2):
    - The stage's principals are the union of the field's values over the booking's resources, as stored.
    - Values of the wrong shape, and reserved user ids (`open-scheduler:*`, such as part A's `PURGED_PRINCIPAL`), are
      left out.
    - "Current principals" are what's left after taking out the involved users. Groups always count, since the
      library can't list their members without the host.
    - With none left, the stage falls back to `stage_permission: "booking.approve"`.
    - A user matches when they're named, or when one of `ctx.user.groups` is named.
    - Involved users never match: `stage_approver` is false for them, and decision 2 sends them to `self_approve`.
11. **Substitutes** (spec §3.3):
    - A row is current when "today" in the booking's workspace's zone is within `[start, end]`.
    - The substitute must be allowed `workspace.view` there, asked as themselves.
    - They act for `user_id` (V) when V isn't involved and one of these holds:
      - V matches the stage's field (decision 10);
      - V is allowed `booking.approve` by the host, asked as V with V's own facts (field only, never substitution,
        so it isn't transitive). V is read through `get_user` (`UserLookup`). Without it, only field stages are
        substituted (spec §3.3).
    - V must also be allowed `booking.view` on it, as `Visibility.may` asks: a substitute can't approve what V could
      not see (review P1).
    - The check as V is built with `AuthCheck` directly in the same session: `Context.allowed_as(user, …)`, with V's
      assignments read by `access.load_assignments` once per operation and user. It never opens another context's
      operation. The as-V facts have `escalation: False` (decision 1).
    - V's `User` comes from the host's `get_user` **before** the operation opens (decision 20).
    - `on_behalf_of` is V when the actor isn't allowed in their own right, and the first by id when there are several.
12. **The history** gains two columns:
    - `stage`: the stage the action was at, for approve, decline, and cancelling a request;
    - `on_behalf_of`.

    A stage approval that doesn't confirm is a history row with status `requested` and that `stage`. The history read
    shows both.
13. **Events:**
    - A stage approval is `events.acted(..., "stage_approved", ...)`: `data.approval_stage` is the next stage and
      `changes.approval_stage` the one done, which is spec §3.4's "the stage done and the next one".
    - A series approve or decline acts on the occurrences that haven't started and are at the series' stage.
      Occurrences approved alone may be ahead (spec §3.1); they're left out.
    - It's `series.approved` when no requested occurrence that hasn't started remains, and `series.stage_approved`
      otherwise.
    - `schemas.EVENT_ACTIONS` gains `stage_approved` for `booking` and `series`, and the kind `approval_substitute`
      (`created`, `deleted`), so webhooks can subscribe to them; `tests/api/test_event_types.py` and the app's event
      picker follow.
14. **Notices** (spec §3.4, §3.3). The audience `"approvers"` resolves to the subject's current stage:
    - the stage permission's holders, as today;
    - the field's principals, users and groups' members through `UserDirectory`;
    - the current substitutes of the users found so far, read from the table;
    - involved holders of `booking.self_approve`, as today.

    Each candidate is checked by `may_as(..., "booking.approve", ...)`, as today. New kinds `booking.stage_approved`
    and `series.stage_approved` (email on) go to the approvers (of the next stage) and to the people.

    "For <user>": the write stores `on_behalf_of` in the event's facts (`events.acted(..., facts=...)`). The core adds
    it to the draft's `values` when it plans the notice, and the delivery resolves the name as it does the actor's
    (`_actor_name`). Tests use display names that differ from ids.

    A request cancelled or declined at a later stage resolves "approvers" from the stage it was at
    (`changes.approval_stage`, else `data.approval_stage`). A request that moves to another stage while requested
    (decisions 6 and 7) makes `booking.requested` again, to the new stage's approvers: `builtin.py` fires on
    `approval_stage` in the changes while the status is `requested`.
15. **Managing substitutes:**
    - `GET /v1/approval-substitutes` lists the rows naming the caller on either side, plus those they may manage, with
      `?user=` and `?workspace_id=` filters. It answers a page with a `users` map naming both sides through
      `get_user`.
    - `POST` and `DELETE /v1/approval-substitutes/{id}` follow spec §3.3's permission.
    - The three refusals are:
      - `substitute.self`: naming oneself;
      - `substitute.too_long`: `end - start` over 365 days, or `end` before `start`;
      - `substitute.no_view`: a substitute not allowed `workspace.view` in the row's workspace, asked as them through
        `get_user`. A row without a workspace isn't checked here, and is checked when it's used.
    - Rows have no update: delete and create.
    - Events `approval_substitute.created` and `.deleted` carry the row without its note, since a note may hold a
      health reason (review P4), with `workspace_id` the row's. The live stream reloads on them for the viewer who is
      the row's substitute or user, so approve buttons follow.
    - `purge_user` deletes the rows naming the user on either side, with a `.deleted` event each, and counts them in a
      new `PurgeReport.approval_substitutes`.
    - Who manages a row is asked through a new core action, `substitute.manage`, with the row as its target (decision
      24). The caller also needs `workspace.view` in the row's workspace; without it the workspace is a 404, so the
      refusals can't probe it.
    - The row's substitute may delete it, to decline the duty (review G7).
    - `end` before `start` is `value.invalid` (`reason: end_before_start`); a user has at most 50 rows that haven't
      ended (`value.invalid`, `reason: too_many`).
    - `substitute.no_view` is skipped without `UserLookup`, and checked when the row is used.
16. **Finding the substitute in the app.** `GET /v1/principals` stays for admins (spec decision 12), so a member
    choosing a colleague gives the colleague's **exact email**. A new app route `POST
    /api/app/v1/organization/member-lookup`, on the signed-in router with the app's throttle, takes `{"email": …}` in
    its body, so the address never reaches an access log. It answers `{id, name}` for an enabled member of the
    organization with that address, and 404 otherwise. It confirms membership only to someone who already knows the
    address, the same rule as the app's people search. Admins get the people picker.
17. **Done-when 3 end to end.** One Playwright spec, `approval-stages.spec.ts`, in Chromium and the German project:
    - an admin edits the stages in the type editor;
    - the lead sees "Waiting for: Team lead (1 of 2)" and approves;
    - HR sees "(2 of 2)" and approves;
    - with a substitute set in the settings, the substitute approves, and the history says "for <lead>".

    The privacy part is covered by the Task 3 and Task 4 property tests.
18. **The lock decides (review C1).** `_act` authorizes on the row read before the lock, as today, and again after
    `_lock_and_reread` when the fresh row's `approval_stage` or `version` differs from what was authorized: it asks
    `booking.approve` (or `.cancel`) on the fresh row, and a refusal is 409 `booking.stale_stage`. So two approves
    racing without `If-Match` can't carry a stage-1 approver through stage 2. Tested deterministically (a patched
    reread) and with threads on PostgreSQL, as M1's conflict test.
19. **Facts for a booking that isn't requested (review I3).** Stage facts are computed only for a requested booking.
    For any other status, `stage_permission` is `booking.approve` and `stage_approver` is whether the user is a
    current principal of any field stage of its type, in their own right. So whoever approved a stage still sees the
    history's comments after it's confirmed or declined, and the timeline asks nothing new of confirmed bookings
    beyond one cached field read.
20. **The host is never asked inside an operation for a substitute (review I6).** `Context.prepare_stages()`, called
    by the public methods that may ask `booking.approve` (the booking and series reads, lists, the timeline, history,
    status actions, create, update), runs a short read of the caller's current substitution rows, closes it, and then
    asks `get_user` for each person they stand in for, caching the users on the Context. Inside operations the as-V
    checks read that cache. Paths that weren't prepared (the live stream, notices, a host's own plugin sessions)
    have no prepared users, so substitution through a permission isn't offered there until a read is made; the
    endpoint, which is prepared, still decides. The new `s.info` keys join `_KEPT` (`context.py`).
21. **Facts from events (review I1).** `event_facts` stores, for a requested booking, its stage's `stage_permission`
    and its principals (users, groups, as decision 10 finds them, before taking out the involved), and for any status
    the principals of every field stage. `asked()` computes `stage_approver` and `stage_permission` from them for the
    user, as `stage_facts` does from rows. Substitution isn't part of event facts (it's about now, not then), so
    the live stream and the event log offer and show what the user may do in their own right.
    `test_live_property.py` gains staged types, so the live `allowed` equals the timeline's for users who aren't
    substitutes.
22. **Series checks see the series' stage (review I2, I8).** `_template()` and `template_draft()` take the series'
    computed stage, so `_find`, `series_actions`, the timeline's `series_allowed` and `Series.get` ask about the right
    stage. A series with no requested occurrence that hasn't started has a null stage and nothing to approve.
23. **Re-staging notifies (review I7, I9).** Decision 7's per-row updates with events make `booking.requested`
    notices to the new stage's approvers, through decision 14.
24. **`substitute.manage`** joins `hooks.ACTIONS` and `decide()`: for a row with a workspace, `workspace.view`,
    `workspace.admin` and `booking.approve` there; for a tenant-wide one, `tenant.admin`; and always for the caller's
    own rows. The service asks it on create and delete, and to list others' rows.
25. **A private booking type with a field stage (review R2).** Field approvers can't view a private type's bookings
    without `booking.view_private`, so such a request waits for someone who has it (an owner, or a role of the
    tenant's). The type editor and the guide warn about it. Tested: the named manager gets 403 and no notice, an owner
    approves.
26. **Stages sent back as stored pass (part A's exemption).** A type whose stage names a field that's gone, or a
    plugin's permission whose plugin is off, can still be saved when its stages are sent unchanged.
27. **The history's encoding.** A stage approval that doesn't confirm is a row with status `requested` and the
    `stage` done; `StatusChangeOut` documents it. A restart at the first stage (decisions 6, 7) adds no history row:
    the event records it.
28. **The app shows stages in the history.** `js/app-web/src/pages/booking.tsx` renders a stage approval as "Carol
    approved Team lead" and adds "for Dana" when `on_behalf_of` is set; `pages/approvals.tsx` shows "Waiting for".
    The texts are the app's, since no element renders the history.
29. **The timeline's menu** shows "Waiting for: Team lead (1 of 2)" as a disabled first item on a requested booking
    with stages (spec §3.5's "menu").
30. **Notice kinds' values.** `booking.stage_approved` and `series.stage_approved` declare the value `on_behalf_of`
    on their `NoticeKind`, as startup's `check_texts` requires, and the app's `app.notifications.kind.*` texts gain
    both kinds in English and German.
31. **Service mode.** The guide's service-mode section says that without `get_user` substitutes act only through
    field stages, and that `substitute.no_view` isn't checked.

## File Structure

**Library** (`python/open-scheduler/src/open_scheduler/`):
- `engine/approval.py` (new): `ApprovalStage`, `IMPLICIT_STAGE`, `stages_of(raw, approval)`, `stage_at(stages, key)`,
  `next_stage(stages, key)`, `field_principals(values)`, `named(users, groups, user_id, user_groups)`.
- `hooks.py`: `BookingFacts.stage_approver`, `BookingFacts.stage_permission`.
- `permissions.py`: `decide()` for `booking.approve` and `workspace.approve`.
- `schemas.py`:
  - `ApprovalStageIn`/`Out`, and `approval_stages` on `BookingTypeIn`, `Patch` and `Out`;
  - `approval_stage` on `BookingOut`, `SeriesOut` and `BookingDraft`;
  - `stage` and `on_behalf_of` on `StatusChangeOut`;
  - `ApprovalSubstituteIn`/`Out`/`Page`;
  - `PurgeReport.approval_substitutes`.
- `storage/models.py`, `storage/migrations/versions/0014_approval_stages.py` (new).
- `service/stages.py` (new): `StageFacts`, i.e. computing the two facts for a booking, draft or series and a user,
  the substitutes in force, `allowed_as`, `on_behalf_of`.
- `service/context.py`: `allowed()` adds the stage facts on `booking.approve`, and the workspace facts on
  `workspace.approve`; `prepare_stages()`; `allowed_as()`.
- `service/booking_steps.py`: `Plan`, `Plan.draft()`, `insert`, `apply` carry `approval_stage`.
- `service/event_facts.py`, `service/event_reads.py`, `service/live.py`: stage facts in events (decision 21).
- `schemas.py`'s `EVENT_ACTIONS` (decision 13).
- `service/booking_status.py`, `service/bookings.py`, `service/series.py`, `service/booking_types.py`: moving
  through stages, re-staging, validation.
- `service/substitutes.py` (new): `ApprovalSubstitutes` (`s.approval_substitutes`).
- `service/notices.py`, `notices/builtin.py`, `notices/texts.py`: the approvers of a stage, the new kinds.
- `service/live.py`: reloading on `approval_substitute`; `service/purge.py`.
- `api/routes/bookings.py` (history shape), `api/routes/substitutes.py` (new), `api/routes/__init__.py`.

**Tests** (`python/open-scheduler/tests/`):
- `engine/test_approval.py`;
- `service/test_approval_stages.py`, `service/test_stage_approvers.py`, `service/test_stage_privacy_property.py`,
  `service/test_substitutes.py`, `service/test_stage_notices.py`, `service/test_stage_series.py`;
- `api/test_substitutes_api.py`;
- additions to `test_permissions.py` and `storage` migration tests.

**App:** `python/open-scheduler-app/src/open_scheduler_app/` (the `members/lookup` route, beside the members routes);
its test.

**TypeScript:**
- `js/core/src/approval.ts` (new): `waitingFor(booking, type)`;
- core's i18n;
- `js/elements/src/bar.ts` (tooltip), `os-list.ts` (status cell), `calendar/*` (tooltip), `form/os-booking-form.ts`
  (status line);
- `js/app-web/src/admin/booking-types.tsx` and a new `admin/approval-stages.tsx`; `pages/booking.tsx` (the
  history), `pages/approvals.tsx`; the event picker's kinds;
- `js/app-web/src/settings/substitutes.tsx` (new), `settings/layout.tsx`, `routing/routes.tsx`, the app's messages;
- `js/e2e/tests-app/approval-stages.spec.ts` (new), `playwright.app.config.ts`.

**Docs:** `docs/getting-started.md` ("Approval in stages", "Substitutes", and the service-mode note of decision 31);
the spec's amendments (decisions 1, 4, 7, 8, 16, 19, 24, 25); the roadmap's M8 row.

## Review Focus

The five input classes or failure modes most likely to bite people that no task's tests would otherwise catch; each
has its test in the owning task.

1. **A team lead requesting their own leave, where the `manager` field names only them.** The stage falls back to
   `booking.approve`, never waits forever, and they can't approve it themselves without `self_approve` (Task 3:
   `test_field_naming_only_the_requester_falls_back`).
2. **A substitute whose own booking is pending at a stage they substitute for.** They're involved, so they can't
   approve it, through the field or the substitution (Task 4: `test_substitute_never_approves_own_booking`).
3. **An admin removes a stage while requests wait at it.** Those requests move to the first stage and stay
   approvable; requests at surviving keys stay put (Task 2: `test_removed_stage_moves_requests_to_first`).
4. **A weekly series where one occurrence was approved alone.** Approving the series moves only those at its stage;
   the one ahead isn't moved twice; the series' stage follows its earliest pending occurrence (Task 2:
   `test_series_with_an_occurrence_ahead`).
5. **Two approves of one request racing without `If-Match`** (a double click, a retry): the second never carries the
   first stage's approver through the next stage (Task 2: `test_racing_approves_dont_skip_a_stage`, deterministic and
   on PostgreSQL with threads).

Also tested, beyond the five: **a host with its own `authorize` that ignores the new facts** (an M3 host). A field stage's request is approvable
   by `booking.approve` holders, as today, and never by nobody. Field approvers only appear in hosts that read the
   fact (Task 3: `test_host_ignoring_facts_keeps_m3`).

---

### Task 1: Ledger, rulings, and the stage model in the engine

**Files:** Create the ledger `.superpowers/sdd/2026-12-09-m8b-approval/progress.md`; create `engine/approval.py`.
Test: `tests/engine/test_approval.py`.

**Interfaces:** Produces:
- `ApprovalStage(key: str, label: str | None, permission: str | None, field: str | None)` (frozen);
- `IMPLICIT_STAGE = ApprovalStage("approval", None, "booking.approve", None)`;
- `stages_of(raw: Sequence[Mapping[str, Any]], approval: str) -> tuple[ApprovalStage, ...]`, which gives
  `(IMPLICIT_STAGE,)` for none (and the stages only matter while `approval` is `required`, decision 8);
- `stage_at(stages, key: str | None) -> tuple[int, ApprovalStage]`: an unknown or None key gives index 0;
- `next_stage(stages, key) -> ApprovalStage | None`;
- `field_principals(values: Iterable[object]) -> tuple[frozenset[str], frozenset[str]]`, the user ids and group ids
  from a field's values over resources, without wrong shapes and reserved ids;
- `named(users, groups, user_id, user_groups) -> bool`.

- [ ] **Step 1:** Create the ledger (its first line names this plan) with decisions 1–31 as `Task 1: Ruling: …`
  lines, each with its cost if wrong.
- [ ] **Step 2: failing tests:**
  - `stages_of([])` is `(IMPLICIT_STAGE,)`;
  - two stages parse in order;
  - `stage_at` with a gone key gives 0;
  - `next_stage` at the last is None;
  - `field_principals` over `[[user u1, group g1], "junk", None, [user open-scheduler:purged]]` gives
    `({"u1"}, {"g1"})`;
  - `named` by id and by group.
- [ ] **Step 3:** `uv run pytest open-scheduler/tests/engine/test_approval.py -q` → FAIL (no module).
- [ ] **Step 4:** implement.
- [ ] **Step 5:** tests and pyright → PASS. Snapshot and the ledger line.

### Task 2: Storage, schemas, the type's stages, and moving through them

**Files:**
- Modify `storage/models.py`; add `storage/migrations/versions/0014_approval_stages.py`.
- Modify `schemas.py` (with `EVENT_ACTIONS`), `service/booking_types.py`, `service/booking_status.py`,
  `service/bookings.py`, `service/booking_steps.py`, `service/series.py`, `service/convert.py` (`booking_out`,
  `series_out`, `status_change_out`), `api/routes/bookings.py`.
- Tests: `service/test_approval_stages.py`, `service/test_stage_series.py`, and the migration test (upgrade and
  downgrade, the backfill).

**Interfaces:** Consumes Task 1. Produces:
- `BookingType.approval_stages` (JSON list, default `[]`);
- `Booking.approval_stage`;
- `BookingStatusChange.stage` and `.on_behalf_of`;
- the `os_approval_substitute` table and model, used in Task 4;
- `record_status(..., stage=None, on_behalf_of=None)`;
- `StatusAction.APPROVE` on a non-final stage, which leads to `requested` at the next stage, decided by
  `booking_status.stage_step(stages, current_key) -> (target_status, next_key)`.

At this task's end, who may approve is unchanged: the plain `booking.approve`. Task 3 adds the facts, so
`approve_needed`'s confirm-directly loop is written here asking `booking.approve` once per stage, with the draft's
`approval_stage` set.

- [ ] **Step 1: failing tests:**
  - A type with two stages: create → `requested` at `lead`. Approve → `requested` at `hr`, version +1, a
    `booking.stage_approved` event with `changes.approval_stage == "lead"`, and a history row
    `(requested, stage=lead)`. Approve → `confirmed`, `approval_stage` null, `booking.approved`.
  - Decline at either stage ends it (`declined`, history `stage` set).
  - Cancel a request at `hr` (history `stage=hr`).
  - Moving a confirmed booking → `requested` at `lead`.
  - Moving a request at `hr` → back to `lead` (decision 6).
  - `test_removed_stage_moves_requests_to_first` (Review Focus 3): PATCHing stages to `[hr2, lead]` moves the `hr`
    requests to `hr2`, and keeps `lead`.
  - A type without stages behaves exactly as M2: one approve confirms, `approval_stage` is `"approval"` while
    requested.
  - Confirming directly asks `booking.approve` once per stage.
  - Validation, each refusal of decision 9 at its path, and stages saved while `approval: none` (decision 8).
  - `test_series_with_an_occurrence_ahead` (Review Focus 4): a weekly series at `lead`; one occurrence approved alone
    to `hr`. Approving the series moves the others to `hr` (`series.stage_approved`), and leaves the one ahead. The
    series' `approval_stage` is `hr`. Approving again confirms all of them (`series.approved`).
  - The migration test: a requested row gets `approval`, and a confirmed one stays null.
  - `test_racing_approves_dont_skip_a_stage` (Review Focus 5, decision 18).
  - A series whose earliest requested occurrence has started: the series' stage ignores it (decision 22).
  - Re-staging bumps versions, emits `booking.updated` with `approval_stage`, and locks by id.
  - A template exported with stages applies back (M4's round trip).
  - Webhook patterns `booking.stage_approved` and `approval_substitute.*` are accepted.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: implement:**
  - the columns, the migration, the schemas (with descriptions), and the conversions;
  - setting `approval_stage` on create and update (first key, or null);
  - re-staging on type update (decision 7);
  - `_act`'s stage step, the series' `_act` (occurrences at the series' stage only), and the series' computed stage;
  - the history read's columns.
- [ ] **Step 4:** the new tests, `uv run pytest open-scheduler/tests/service -q -x`, and `just gen-client` →
  PASS, no drift. Snapshot and the ledger line.

### Task 3: Who approves a stage: the facts, `decide()`, the inbox and privacy

**Files:**
- Create `service/stages.py`.
- Modify `hooks.py`, `permissions.py`, `service/context.py`, `service/bookings.py` and `service/series.py` (the
  inbox's scope, the template's stage), `service/event_facts.py`, `service/event_reads.py`, `service/live.py`.
- Tests: `service/test_stage_approvers.py`, `service/test_stage_privacy_property.py`; additions to
  `test_permissions.py` and `service/test_decide_flows.py`.

**Interfaces:** Consumes Task 2. Produces:
- `stage_facts(ctx, s, target, base: BookingFacts) -> BookingFacts` (decisions 1 and 10; substitution is added in
  Task 4 through a hook point `substituted(ctx, s, target, stage) -> str | None`, which returns None until then);
- `workspace_approvers(ctx, s, workspace_ids) -> set[uuid.UUID]` (decision 4);
- the stage parts of the event facts and `asked()` (decision 21).

- [ ] **Step 1: failing tests:**
  - With `decide()`:
    - Carol, named in Bob's resource's `manager`, approves `lead` and not `hr`;
    - Dana (`booking.approve`) approves `hr`, and `lead` only when it falls back;
    - an admin (`workspace.admin` without `booking.approve`, a custom role) approves either (decision 3);
    - a group named in `manager` lets its members approve;
    - a member not named gets 403.
  - `test_field_naming_only_the_requester_falls_back` (Review Focus 1), with a positive control: a field naming
    Carol, in the same test, lets Carol approve, so the test fails before the facts exist.
  - Every test that a plain `booking.approve` would already pass is paired with a positive control in the same test
    (review D2).
  - A host whose own `authorize` allows on `stage_approver` alone (spec §11).
  - Escalation: a custom role with `workspace.admin` approves either stage; with the facts' `escalation` false it
    doesn't.
  - Series: HR approves a series at `hr` and the lead can't; `GET /v1/series?approvable=true` for Carol.
  - Comments after confirming (decision 19); a private type with a field stage (decision 25).
  - The live stream's `allowed` for Carol on a staged request, and `test_live_property` with staged types
    (decision 21).
  - An empty field falls back. A field holding only `PURGED_PRINCIPAL` falls back.
  - `test_host_ignoring_facts_keeps_m3` (Review Focus 5): a host whose `authorize` answers `booking.approve` by the
    permission alone.
  - The inbox (`approvable=true`, with and without `workspace_id`) lists Carol's `lead` requests and not the `hr`
    ones. `GET /v1/workspaces?include=actions` gives Carol `approve`, and a holder of a plugin's stage permission too.
  - Timeline `allowed` includes `approve` for Carol on the `lead` request.
  - Comments: Carol sees the history comments of a request she may approve.
  - `test_stage_privacy_property` (Hypothesis, as M3's privacy property): over any type with private fields, any
    stages, any naming of the user in fields, and any role without `booking.view_private`:
    - every read path the user can take shows no private field value: the booking, the list, the timeline, the
      history, the events, the live stream and the notices' views;
    - approving changes nothing about that.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: implement:**
  - the two facts and `decide()`'s two branches (decisions 2–4);
  - `Context.allowed` computing the stage facts for `booking.approve` from `target.approval_stage`. A draft uses its
    own `approval_stage`; a series its computed one. The computation reads the type's stages and the resources'
    fields once per operation, cached in `s.info` as the resource users are.
  - `workspace.approve`'s facts;
  - the inbox's scope, which adds workspaces where `workspace_approver` is true.
- [ ] **Step 4:** the tests, the whole library suite on SQLite, pyright → PASS. Snapshot and the ledger line.

### Task 4: Substitutes

**Files:**
- Create `service/substitutes.py` and `api/routes/substitutes.py`.
- Modify `service/stages.py` (`substituted`), `service/context.py` (`prepare_stages`, `allowed_as`),
  `hooks.py` and `permissions.py` (`substitute.manage`), `service/__init__.py` (`s.approval_substitutes`),
  `service/purge.py`, `service/live.py`, `schemas.py`, core's i18n (the three codes).
- Tests: `service/test_substitutes.py`, `api/test_substitutes_api.py`; an addition to `service/test_purge_user.py`.

**Interfaces:** Consumes Tasks 2–3. Produces:
- `Context.allowed_as(s, user: User, action, target, *, booking: BookingFacts) -> bool`, `Context.prepare_stages()`;
- `ApprovalSubstitutes.list(*, user=None, workspace_id=None, limit, cursor) -> ApprovalSubstitutePage`;
- `.create(ApprovalSubstituteIn) -> ApprovalSubstituteOut`;
- `.delete(id)`;
- `current_substitutions(s, substitute_id, workspace_id, today) -> list[row]`;
- `history`'s `on_behalf_of`.

- [ ] **Step 1: failing tests:**
  - Ed substitutes for Carol for this week, in the workspace:
    - he approves `lead` on Bob's request; the history says `on_behalf_of: carol`;
    - outside the dates he gets 403, and on the zone's boundary days the row counts.
  - A tenant-wide row works in every workspace.
  - Dana away with Ed as substitute, through a permission stage: allowed with `get_user`, refused without
    `UserLookup` (decision 11).
  - Not transitive: Ed's substitute gets nothing, while Ed, in the same test, does (positive control).
  - No `view_private` through substitution.
  - An admin's substitute doesn't approve a stage the admin holds only by escalation (decision 1).
  - V must view the booking: a substitute for someone who can't see a private type gets nothing (decision 11).
  - `get_user` is never called while a transaction is open (a hook that raises when one is), decision 20.
  - The privacy property of Task 3 extended with generated substitute rows (review G1).
  - `test_substitute_never_approves_own_booking` (Review Focus 2).
  - Management:
    - one's own rows;
    - an admin's for others: `booking.approve` and `workspace.admin` in the workspace, or `tenant.admin` for a
      tenant-wide row;
    - the three refusals and their codes;
    - a refusal for someone holding less;
    - events `approval_substitute.created` and `.deleted`;
    - GET's `users` map;
    - the filters.
  - Isolation: another tenant's rows are never listed, created against or deleted (404).
  - Purge deletes the rows on either side and counts them.
  - The live stream reloads on a row's event.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3:** implement.
- [ ] **Step 4:** the tests, the library suite, and `just gen-client` → PASS. Snapshot and the ledger line.

### Task 5: Notices per stage

**Files:**
- Modify `service/notices.py`, `notices/builtin.py`, `notices/texts.py` (en and de), `service/events.py` (facts),
  and the notice views that render `values`.
- Test: `service/test_stage_notices.py`; additions to `service/test_notices_builtin.py`.

**Interfaces:** Consumes Tasks 2–4. Produces:
- `stage_approvers(scheduler, tenant, target, known) -> set[str]`: the candidates of decision 14;
- the kinds `booking.stage_approved` and `series.stage_approved`.

- [ ] **Step 1: failing tests** (with `get_user`, `UserDirectory`):
  - `booking.requested` goes to Carol only, the `lead`'s approvers, and not to Dana.
  - Carol approves: `booking.stage_approved` goes to Dana and to Bob, not to Carol, the actor.
  - Dana approves: `booking.approved` goes to Bob.
  - A group in `manager` reaches its members.
  - Ed, Carol's current substitute, also gets `booking.requested`.
  - Ed approves for Carol: the notice's `values.on_behalf_of` is `carol`, and its text in en and de says "for".
  - A series' stage approval is one `series.stage_approved`.
  - A fallback stage reaches `booking.approve`'s holders, as today, while the same test's field stage doesn't.
  - A request moved back to `lead` notifies Carol again; a re-staged one notifies the new stage's approvers.
  - Cancelling at `hr` notifies HR, not the lead.
  - The display name in "for …" differs from the id.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3:** implement.
- [ ] **Step 4:** the tests and the library suite → PASS. Snapshot and the ledger line.

### Task 6: TypeScript: core's `waitingFor`, and the elements

**Files:**
- Create `js/core/src/approval.ts` and export it.
- Modify core's i18n en and de (`ui.waiting_for`: "Waiting for: {stage} ({index} of {count})" / "Wartet auf: {stage}
  ({index} von {count})"; `ui.history.on_behalf_of`), `js/elements/src/bar.ts`, `os-list.ts`, the calendar's tooltip,
  and `form/os-booking-form.ts`.
- Tests in `js/core/test/approval.test.ts` and `js/elements/test/` (bar, list, form, calendar).

**Interfaces:** Produces `waitingFor(booking: {status, approval_stage}, type?: {approval, approval_stages}) -> {label,
index, count} | null`. It returns null unless the booking is requested and the type has explicit stages, so the
implicit single stage shows nothing new.

- [ ] **Step 1: failing tests:**
  - `waitingFor` for the first and second stage, a gone key (shown as stage 1), no stages, and not requested;
  - the timeline's tooltip shows "Waiting for: Team lead (1 of 2)";
  - the list's status cell and the inbox show it;
  - the form's status line shows it, and its approve button still says "Approve";
  - the calendar's tooltip shows it;
  - the timeline's menu shows it as a disabled first item (decision 29);
  - German texts;
  - the `en-XA` pseudo-locale tour includes the new code.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3:** implement.
- [ ] **Step 4:** `pnpm exec vitest run` in core and elements, typecheck, lint → PASS. Snapshot and the ledger line.

### Task 7: The app: stage editor, substitutes, end to end, docs

**Files:**
- `js/app-web/src/admin/approval-stages.tsx` (new), `admin/booking-types.tsx`;
- `js/app-web/src/settings/substitutes.tsx` (new), `settings/layout.tsx` (`ORGANIZATION_SECTIONS` gains
  `substitutes`), `routing/routes.tsx`;
- the app's i18n en and de;
- the app's `member-lookup` route and its test (decision 16);
- `js/app-web/src/pages/booking.tsx` and `pages/approvals.tsx` (decision 28), the event picker, the notification
  kinds' texts (decision 30);
- `js/e2e/tests-app/approval-stages.spec.ts` (new), `js/e2e/playwright.app.config.ts` (the German project's
  `testMatch`);
- `docs/getting-started.md`, the spec's amendments, `docs/roadmap.md`.

- [ ] **Step 1: failing tests:**
  - The stage editor:
    - adds, reorders and removes stages (at most 5);
    - picks a permission from the role model or a `principals` field of the resource types;
    - keeps a stored unknown field "As saved", with a value stable before and after the fields load (part A's I1
      lesson);
    - sends `approval_stages` only when changed.
  - The substitutes page:
    - lists rows with names;
    - a member adds one by exact email, workspace or all, and dates; deletes one;
    - an admin sees the rows in scope and picks people with the picker;
    - shows the refusals' messages.
  - `member-lookup`: found, not a member (404), a disabled member (404), another organization's (404), case and
    whitespace in the email, throttled, POST only.
  - The booking page's history shows "Carol approved Team lead" and "for Dana"; the approvals page shows "Waiting
    for".
  - The type editor warns about a field stage on a private type (decision 25).
  - E2E, decision 17.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3:** implement.
  - Docs: "Approval in stages" and "Substitutes" in getting-started, with a runnable Python example added to
    `test_docs`' blocks.
  - The spec amendments (§3.1: stages stored whatever `approval` is, and changed requests restart; §3.2: the two
    facts and `workspace.approve`; §3.3: finding the substitute by email in the app);
  - The roadmap's M8 row: "Part B done (…)".
- [ ] **Step 4:** app-web Vitest, typecheck, lint, `just e2e-app`, `test_docs` → PASS. Snapshot and the ledger line
  `Task 7: complete …`.

### Task 8: Whole-batch verification and review (no code of its own)

- [ ] `just lint`, `just test`, `just test-pg`, `just e2e-app`, `just e2e`, `just e2e-ui-only`, under a watchdog (stall
  = a log not growing for 25 minutes).
- [ ] The Fable review of the whole batch. Then one fix pass, each fix RED → GREEN, the suites green again. Then the
  commits as tony158, scan_push read separately, the push, the ledger backup and the memory update.
