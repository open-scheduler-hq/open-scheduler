# M8 Part A: Fields and Rules Across Resources Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Execution method chosen by the owner:** native (implemented in one session). A sub-agent on the Fable model
> reviews this plan before it is committed. After the last task, another reviews and tests the whole batch
> thoroughly, **before anything is committed**. The findings are fixed, and only then is the batch committed to `main`
> and pushed.

**Goal:** The first part of M8 (spec §2). Part A adds:

- a `principals` field type for users and groups, on resources;
- several values for `select`;
- a host hook to find and name principals, and `GET /v1/principals`;
- a read-only view of the workspace for rule kinds (`RuleCheck.read`);
- two built-in rule kinds, `concurrent` ("at most N at once", race-safe when it rejects) and `allowed_users` ("only
  these people");
- the screens and elements that edit, filter and show these;
- done-when 1 and 2.

**Architecture:** The engine's field module learns two value shapes. The service checks where a `principals` field
may be, and refuses changing `multiple` under stored values.

The new kinds are engine rule dataclasses evaluated by the built-in rules plugin. They're evaluated through a
`WorkspaceRead` the service attaches to every `BookingCheck`. Plugins' kinds reach the same object through
`RuleCheck.read`.

The service takes the workspace's lock first when a write's old or new type has a rejecting `concurrent` rule. That
follows M2 §8.3's lock order.

On the TypeScript side:
- core's filter keys principals;
- the elements get two field editors, through a `PrincipalSource`;
- the booking form marks resources the type's `allowed_users` rules refuse;
- the app implements the hook and edits the new options and kinds in its admin screens.

**Tech Stack:**
- Python 3.13: FastAPI, SQLAlchemy 2, Pydantic 2, pluggy, pytest with Hypothesis, on SQLite and PostgreSQL; ruff;
  pyright strict.
- TypeScript 5.9 strict: `@open-scheduler/core` and `elements` (Vitest, happy-dom); the app's web (React 19, Vitest);
  Playwright 1.65.2; Biome 2.6.9.
- No new dependency.

**Spec:** `docs/specs/2026-12-08-m8-templates.md`. The parts that bind this plan:
- §1.3 (the part's scope), §1.4 done-when 1–2, §2.1–§2.6, §9, §10 (part A's rows), §11 (part A), §12, §13 (the first
  two rows), §14 decisions 1 and 12;
- `docs/specs/2026-12-02-m2-rules-engine.md` §4 (rules, `overlap`, added time in §4.3) and §8.3 (lock order);
- `docs/specs/2026-12-03-m3-permissions-events.md` §2.3 (facts), §3.2 (principals), §4 (privacy);
- `docs/specs/2026-12-03-m4-plugins-data-out.md` §7 (field types), §8 (rule kinds), §13 (templates);
- `docs/specs/2026-12-05-m5-ui-depth.md` §5 (field editors), §8 (the filter), §12.5 (the `users` map);
- `docs/specs/2026-12-06-m7-app.md` §6.4 (the member directory is for admins) and §10.

## Global Constraints

- **Library first** (CLAUDE.md §4.1). Every rule here is the library's, and the app only implements the hook and the
  screens.
- **Tenant isolation:** every query is the tenant's. **`GET /v1/principals` and `GET
  /v1/workspaces/{id}/allowed-resources` each get an isolation test** (CLAUDE.md §4.12).
- **Privacy** (M3 §4):
  - A `principals` field marked `private` is left out of reads, the filter and the CSV for those who may not see
    private data, as other private fields are.
  - `booking.concurrent_limit` **never names who else has a booking**.
- **Stable error codes** (M1 spec §5.6): every new code's message is in **core's** message files
  (`js/core/src/i18n/en.json` and `de.json`, ICU, German formal "Sie", dates as `{at, date, medium}`), added **by the
  task that introduces the code** so `test_message_codes` (which finds codes in the library's source) stays green after
  each task: `field.type_not_allowed`, `field.shape_change` (Task 2); `principals.unsupported` (Task 3);
  `rule.read_limit` (Task 4); `booking.concurrent_limit` (Task 5); `booking.not_allowed_user` (Task 6).
- **OpenAPI is the contract.**
  - Every new or changed route, model and field has a description.
  - `openapi.json` is regenerated (`just gen-client`), and so is the TS client. `test_openapi_drift` passes.
- **Every test runs on SQLite and PostgreSQL** (`just test`, `just test-pg`). The concurrency test needs PostgreSQL and
  is skipped on SQLite, as M1's is.
- **Code style:** pyright strict and ruff clean; Biome and strict TypeScript; no `Any` that isn't at a JSON boundary.
- **No commit and no push** until the Fable review of the whole batch and its fix pass. Snapshots go to the ledger
  folder after each task.

## Decisions made while planning (ledgered as rulings in Task 1)

Revised after the plan's independent review (2026-12-09); notes in `private/ledgers/2026-12-08-m8a-plan-review.md`.

1. **"Allowed" has its own read**, not `include=allowed` on the timeline (spec §2.5, §10 and §11 amended in Task 8): the
   booking form changes type and user without re-reading the timeline. `GET
   /v1/workspaces/{id}/allowed-resources?booking_type_id=&user=` answers `{"refused": [{"resource_id", "rule_index",
   "reject", "overridable"}]}` for the tree's resources: each `allowed_users` rule of the type (warning or rejecting)
   that the user fails. It needs `workspace.view` (403 without, as every workspace read), and `workspace.book_others`
   when `user` isn't the caller (403). The form **marks** such resources with the reason and never disables them, so
   a holder of `override_rules` can still pick one. A pure `allowed_users_refusal(rule, defs, fields, user_id, groups)`
   in `engine/rules.py` is what both the rule and this read call, so they can't disagree.
2. **`GET /v1/principals` names as well as searches** (spec §2.1): `?principal=user:<id>&principal=group:<id>` (at most
   50 per request) answers those principals' names, with the same permission and the same 501 without the hook; one
   the hook can't name comes back with its id as name and `known: false`. The elements' `PrincipalSource.name()` asks
   in chunks of 50.
3. **Names in reads, as the spec says:** the timeline's `users` also names the users of its resources' `principals`
   values and a new `groups: list[GroupOut]` names the groups; `GET /v1/resources?include=users` answers a
   `ResourcePage` (`items`, `next_cursor`, `users`, `groups`), as `BookingPage` does for bookings. Private
   `principals` fields the reader can't see add no names.
4. **The read view:** a `WorkspaceRead` **Protocol**, its row types (`ReadResource`, `ReadResourceType`, `ReadNode`)
   and `ReadLimitExceeded` are in `open_scheduler.plugins` (`plugins/read.py`); the implementation is
   `service/rule_read.py` (`plugins` never imports `service`). `BookingCheck` gains `read: WorkspaceRead | None = None`
   and `RuleCheck.read` returns it. The service makes **one view per write** (a series' occurrences share it) and the
   view memoizes the tree, resource types and users' groups. A `BookingCheck` made without one (a host's or a plugin's
   own unit test) gives the two built-in kinds `rule.unavailable`, as a plugin kind whose plugin is off does. The cap
   comes from `Context.rule_read_limit` (10,000), which tests lower. Spec §2.3 gains `resource_types()` (each type's
   field definitions), amended in Task 8.
5. **The new kinds are core rules**, not plugin kinds: `ConcurrentRuleIn` and `AllowedUsersRuleIn` join `RuleIn`'s
   union; `ConcurrentRule` and `AllowedUsersRule` join the engine's; `check_type_rules` takes a `context_rule(index,
   rule)` callback as it takes `plugin_rule`; the built-in rules plugin answers it from `check.read`, catching
   `ReadLimitExceeded` there as in `_plugin_rule` (`rule.read_limit`). Both findings are overridable (`OVERRIDABLE`).
   A rejecting `rule.read_limit` on very long bookings in very big workspaces is accepted: it's overridable, and the
   guide says to keep such rules to warnings there.
6. **`concurrent`'s scope.** A resource is at most once in a tree (`(workspace_id, resource_id)` is unique). `"group"`
   is its node's parent's subtree (every resource node under the parent, at any depth); under the root, the root's
   direct resources. A field scope names a `select` (single or multiple) or `text` field of the candidate resource's
   type (`value.invalid` with `reason: scope_field_type` otherwise, when the type is saved: the rule's field must be
   such a field on at least one resource type of the tenant); a resource with no value there isn't checked; the
   scope's name shows the option's **label** (or the text) and is null for a private field. A resource of the
   candidate not in the tree is its own scope. Only the workspace's own bookings count (spec §2.3).
7. **`concurrent`'s count.** Per candidate resource `r` with added time (`engine.rules.added_time(candidate,
   stored)`): the scope's busy map is every active booking of the counted types in the added window, the candidate's
   stored version left out, **plus the candidate on every one of its resources that is in the scope** (one booking for
   Ann, Ben and Cem counts three). The finding is the first moment, inside `r`'s added time, at which more than `max`
   resources are busy **and `r` is busy only because of the candidate** (a resource already busy then through another
   counted booking adds nothing, so isn't refused for an excess it doesn't cause, as M2 §4.3 checks only what a
   change adds). Params: `max`, `at` (ISO instant), `scope` (decision 6). One finding per resource at most, at path
   `("resources", position)`.
8. **When each kind runs:** `concurrent` when there's added time (create; an update that moves, widens, adds
   resources or changes type, which makes all its time new; a cancelled or declined booking can't become active
   again). `allowed_users` on a create, and on an update whose resources, type or `booked_for` change (M3 §2.2). The
   user is `booked_for`, else `created_by`; their groups are the caller's `User.groups` when they are the caller, else
   `get_user`'s (`service.users.lookup_user`), else none (logged when it fails).
9. **The lock** (spec §2.4): `booking_steps.lock_for_rules(ctx, s, workspace_id, type_ids) -> bool` locks the
   workspace (`db.lock_workspaces`) when any of the types has a rejecting `concurrent` rule, and says whether it did.
   - `Bookings.create` (`service/bookings.py`): before `lock_booking_quotas`, with the type.
   - `Bookings.update`: before `_lock_and_reread`, with the stored type (read unlocked) and the new one; after the
     re-read, `require_rule_lock(taken, types now)` raises `Stale` (409) if the types now need the lock and it wasn't
     taken (a concurrent retype); the client retries.
   - `Series.create`: before `lock_booking_quotas`, with the series' type. `Series.update` (both `_retemplate` and
     `_reschedule`): before `_lock` (the series lock), with the series' type and the distinct types of its occurrences
     read unlocked; after the occurrences are read under the locks, the same `require_rule_lock`.
   - Delete, approve, decline and cancel add no time and take no such lock. Template samples go through
     `Bookings.create` in the apply's transaction, whose workspace is new and uncommitted.
   - `Resources.delete` locks workspaces, then the resource, then workspaces again (`service/resources.py`); booking
     writes now hold a workspace lock before a resource lock, which is the same order, so no new deadlock; the PostgreSQL
     test below includes a resource deletion.
10. **Shapes of stored values** (spec §2.2 amended in Task 8: changing a field's type is *not* refused today). A
    definition change that **changes the shape** of values a key holds is `field.shape_change` at
    `field_defs.<i>.<multiple|type>` when values are stored: toggling `multiple`, or changing the type to or from
    `principals`; a key removed and added back in the same write, or added under a key that still holds values from a
    removed field (as `_publishes` checks for privacy), counts the same. "Stored" means resources of the type (resource
    types) or bookings and series of the type (booking types, through `_holds_values`). Other type changes stay
    allowed, as today, so every reader **tolerates a value of the wrong shape**: the timeline and CSV show it as
    stored, purge skips it, both rules treat it as no value, and core's filter ignores it. `principals` on a booking
    type is `field.type_not_allowed`; `multiple` off a `select` is `value.invalid` (`reason: multiple_only_for_select`).
    The spec's `field.multiple_change` becomes `field.shape_change`.
11. **Values:** a `principals` value is a list of `{"kind": "user"|"group", "id": str(1–255)}`, at most 100, without
    duplicates (`value.invalid` with `reason: duplicate` or `too_many`); a multiple `select` value is a list of option
    values without duplicates (`field.invalid_option` names the bad ones). An empty list is no value (a required field
    refuses it). `FieldDef.multiple` is dumped only when true (`dump_field_defs` gains `exclude_defaults` for it), so
    stored and exported definitions don't change.
12. **Filter keys:** a principal is `user:<id>` / `group:<id>` in core's `Filter.fields`; a multiple select's values are
    option values. Grouping (M5 §9) offers single-value `select` fields only; `os-timeline.ts`'s grouping menus use the
    grouping list, not `filterFields`.
13. **The CSV** names principals through a new session service, `s.names` (`service/names.py`: `principals(keys) ->
    dict[str, str]`, `users(ids)`, `groups(ids)`), which the export may call as it calls `s.resources`
    (`data_out` imports no `service`). A multiple select writes its labels joined by `; ` (values with `headers=keys`);
    principals their names (`kind:id` keys with `headers=keys`); the names are fetched once per export before rows are
    written.
14. **`purge_user`** removes the user from every resource's `principals` values in the tenant: the candidates are found
    by SQL as `_holds_values` finds keys (resources of types with a `principals` definition), the lists are edited in
    Python, each changed resource gets `updated_at` and a `resource.updated` event (as assignment removal emits its
    events), and `PurgeReport` gains `resources: int`, so purging someone named only in fields isn't a 404.
15. **The app's hook:** `search_principals` matches the organization's active members whose **name** contains the query
    (case-insensitive) or whose email **equals** it, answering names only (no email: a substring on email would be an
    oracle for addresses only `tenant.admin` may read, M7 §6.4), and its groups whose name contains it; `get_groups`
    names the organization's groups. Both read only the organization's rows and check nothing else.
16. **Naming in the library:** the new response model is `NamedPrincipalOut` (`PrincipalOut` is the role assignments'),
    the service is `PrincipalDirectory` (`s.principal_directory`; `service.Principals` is `holders`'), and the hook
    protocol is `hooks.PrincipalSearch` with `hooks.FoundPrincipal`.
17. **`allowed_users`' field check:** the rule's `field` must be a `principals` field of some resource type in the
    tenant when the type is saved (`value.invalid`, `reason: not_a_principals_field`); a rule sent back exactly as
    stored passes even after the field is gone, as plugin rules do (`service/booking_types.py`), and then refuses
    nobody (no resource has the field).

## File Structure

**Library** (`python/open-scheduler/src/open_scheduler/`):
- `engine/fields.py`: `FieldType.PRINCIPALS`, `FieldDef.multiple`, the two value checks, definition rules.
- `engine/rules.py`: `ConcurrentRule`, `AllowedUsersRule`, `allowed_users_refusal`, `context_rule` in `check_type_rules`.
- `engine/concurrency.py` (new): the pure count (`first_excess(...)`).
- `plugins/read.py` (new): the `WorkspaceRead` Protocol, `ReadResource`, `ReadResourceType`, `ReadNode`,
  `ReadLimitExceeded`; exported from `open_scheduler.plugins`.
- `plugins/spec.py`: `BookingCheck.read`, `RuleCheck.read`.
- `plugins/builtin_rules.py`: answering `context_rule`; `rule.read_limit` on both paths.
- `plugins/context_rules.py` (new): `concurrent_violations`, `allowed_users_violations`.
- `hooks.py`: `PrincipalSearch`, `FoundPrincipal`.
- `schemas.py`: the rule inputs, `FieldDef` docs, `NamedPrincipalOut`, `GroupOut`, `TimelineOut.groups`,
  `ResourcePage`, `AllowedResourcesOut`, `PurgeReport.resources`.
- `service/context.py`: `field_shape_issues`, `dump_field_defs`, `rule_read_limit`.
- `service/booking_types.py`, `service/resource_types.py`: definition rules; rule references.
- `service/rule_read.py` (new): the `WorkspaceRead` implementation.
- `service/booking_steps.py`: attaching the view; `lock_for_rules`, `require_rule_lock`.
- `service/bookings.py` (`Bookings`), `service/series.py` (`Series`): the lock calls.
- `service/principals.py` (new): `PrincipalDirectory` (search, naming, allowed resources).
- `service/names.py` (new): `Names` (`s.names`) for the CSV and the reads.
- `service/timeline.py`, `service/resources.py`: names in reads.
- `service/purge.py`: principals in resources.
- `data_out/csv_exports.py`: the two value shapes.
- `api/routes/principals.py` (new); `api/routes/workspace_parts.py`: `allowed-resources`; `api/routes/catalogue.py`:
  `include=users`.

**Tests** (`python/open-scheduler/tests/`): `engine/test_fields_principals.py`, `engine/test_concurrency.py`;
`service/test_field_defs_m8.py`, `service/test_rule_read.py`, `service/test_concurrent_rule.py`,
`service/test_allowed_users_rule.py`, `service/test_principals.py`; `api/test_principals_api.py`,
`api/test_allowed_resources_api.py`; additions to `data_out/test_csv_resources.py` and `service/test_purge_user.py`.

**App:** `python/open-scheduler-app/src/open_scheduler_app/hooks.py` (`PrincipalSearch`);
`python/open-scheduler-app/tests/test_hooks_principals.py`.

**TypeScript:** `js/core/src/principals.ts` (new: `PrincipalSource`, `principalSource(client)`),
`js/core/src/timeline/filter.ts`, `js/core/src/timeline/grouping.ts`, `js/core/src/i18n/{en,de}.json`;
`js/elements/src/form/fields.ts` (two editors, `FieldOptions.principals`), `js/elements/src/fields.ts`,
`js/elements/src/form/resources.ts`, `js/elements/src/form/os-booking-form.ts`, `js/elements/src/filter-panel.ts`,
`js/elements/src/os-timeline.ts` (grouping menus); `js/app-web/src/admin/field-defs.tsx`, `rules-editor.tsx`,
`custom-fields.tsx` and the app's messages; tests in `js/core/test`, `js/elements/test`, `js/app-web/test`;
`js/e2e/tests-app/admin-fields-rules.spec.ts` (new) and `js/e2e/playwright.app.config.ts` (the German project).

**Docs:** `docs/getting-started.md`; the spec's amendments (decisions 1, 3, 4, 10); `docs/roadmap.md`'s M8 row.

## Review Focus

The five input classes or failure modes most likely to bite people that no task's tests would otherwise catch; each
has its test in the owning task.

1. **An admin turns on "several values" for a field that already has values**, or re-adds a removed key with a
   different shape: refused with `field.shape_change` naming the field; never saved with values the next write would
   refuse (Task 2: `test_shape_change_refused_with_stored_values`).
2. **A `concurrent` rule counting a type that hasn't the rule** (Vacation's limit counts Sick leave): a sick-leave
   booking is never refused by it and takes no workspace lock; a vacation over two sick colleagues is (Task 5:
   `test_counted_types_without_the_rule_are_counted_not_checked`, with a spy on `lock_workspaces`).
3. **A person moved between teams after booking**: `scope: "group"` counts the team they're in now; nothing old is
   re-checked (Task 5: `test_group_scope_follows_the_tree_now`).
4. **A `principals` value naming a user the host no longer knows**: reads show the id unnamed, the editor keeps a
   removable chip with the id, `allowed_users` lets nobody in under it, nothing fails (Task 3:
   `test_unknown_principal_is_named_by_id`; Task 7: `principals editor keeps an unknown id`).
5. **A rule-carrying type in a weekly series**: the lock is taken once, before the series lock, each occurrence is
   checked, and a retype racing it gets 409 rather than an unlocked check (Task 5:
   `test_series_occurrences_checked_and_locked_once`, `test_retype_during_update_is_stale`).

---

### Task 1: Ledger, rulings, and the two field shapes in the engine

**Files:** Create the ledger `.superpowers/sdd/2026-12-08-m8a-fields-and-rules/progress.md`. Modify
`engine/fields.py`, `service/context.py` (`dump_field_defs`). Test: `tests/engine/test_fields_principals.py`.

**Interfaces:** Produces `FieldType.PRINCIPALS = "principals"`, `FieldDef.multiple: bool = False`, `MAX_PRINCIPALS =
100`, `principal_key(value: Mapping[str, object]) -> str` (`"user:<id>"`), `is_principal(value: object) -> bool`;
`validate_field_defs` and `validate_values` keep their signatures.

- [ ] **Step 1:** Create the ledger (first line names this plan) with decisions 1–17 as `Task 1: Ruling: …` lines, each
  with its cost if wrong.
- [ ] **Step 2: failing tests:**
  - accepts `[{"kind": "user", "id": "u1"}, {"kind": "group", "id": "g1"}]`;
  - refuses, parametrized: a string (`field.invalid_type`, `expected: principals`), `{"kind": "role"}`, an empty or
    256-character id, an extra key (each `field.invalid_type`), a duplicate (`value.invalid`, `reason: duplicate`), 101
    entries (`value.invalid`, `reason: too_many`, `max: 100`);
  - a required `principals` or multiple `select` refuses `[]` (`field.required`);
  - a multiple select accepts option lists, refuses an unknown option (`field.invalid_option` with `options` and
    `values: ["x"]`), duplicates, and a lone string (`field.invalid_type`, `expected: select_list`);
  - `multiple` on a non-select → `value.invalid` at `field_defs.0.multiple`, `reason: multiple_only_for_select`;
  - `principals` takes no options or settings; `principal_key`;
  - `dump_field_defs` leaves `multiple` out when false and keeps it when true.
- [ ] **Step 3:** `cd python && uv run pytest open-scheduler/tests/engine/test_fields_principals.py -q` → FAIL (no
  `PRINCIPALS`).
- [ ] **Step 4: implement** the enum member (`CORE_TYPES` follows), the field, the `multiple_only_for_select` check,
  the `PRINCIPALS` case and the multiple branch of `SELECT` in `_check_value`, `[]` as no value in `validate_values`,
  the two helpers, and `dump_field_defs`' handling of `multiple`.
- [ ] **Step 5:** the new tests, `uv run pytest open-scheduler/tests/engine -q`, pyright → PASS.
- [ ] **Step 6:** snapshot (`t1.diff` and new files) and ledger line.

### Task 2: Field definitions in the service: where `principals` may be, and shapes under stored values

**Files:** Modify `service/context.py` (`field_shape_issues`), `service/booking_types.py`, `service/resource_types.py`,
`schemas.py` (descriptions), `js/core/src/i18n/{en,de}.json`. Test: `tests/service/test_field_defs_m8.py`.

**Interfaces:** Consumes Task 1. Produces `field_shape_issues(stored: Sequence[FieldDef], new: Sequence[FieldDef], *,
holds_values: Callable[[Sequence[str]], bool], allow_principals: bool) -> list[Issue]`.

- [ ] **Step 1: failing tests:**
  - `principals` on a booking type (POST and PATCH) → 422 `field.type_not_allowed` at `field_defs.0.type`; on a
    resource type → 201;
  - `test_shape_change_refused_with_stored_values` (Review Focus 1), parametrized over a resource type (a resource
    holds `skills: "python"`) and a booking type (a booking holds a value), and over: toggling `multiple`; `text` →
    `principals`; removing `skills` and adding it back with `multiple: true` in one PATCH; adding it back in a later
    PATCH → 422 `field.shape_change` at the right path, nothing changed;
  - allowed without stored values, and after the only value is set to null;
  - `text` → `number` with values stays allowed (as today).
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: implement** `field_shape_issues` and call it from both services' create (stored `()`) and patch; values
  held: resource types by SQL over the type's resources as `_holds_values` does for bookings; the two codes' messages
  in core's files.
- [ ] **Step 4:** the tests, then `uv run pytest open-scheduler/tests/service -q -k "field or resource_type or
  booking_type"` and `uv run pytest open-scheduler/tests/test_message_codes.py -q` → PASS.
- [ ] **Step 5:** snapshot and ledger.

### Task 3: `PrincipalSearch`, `GET /v1/principals`, `s.names`, names in reads, the CSV and purge

**Files:** Modify `hooks.py`, `schemas.py`, `service/__init__.py` (`principal_directory`, `names`), `service/timeline.py`,
`service/resources.py`, `api/routes/catalogue.py` (`include=users`), `service/purge.py`, `data_out/csv_exports.py`,
`api/routes/__init__.py`, core's message files. Create `service/principals.py`, `service/names.py`,
`api/routes/principals.py`. Test: `tests/service/test_principals.py`, `tests/api/test_principals_api.py`, additions to
`tests/data_out/test_csv_resources.py` and `tests/service/test_purge_user.py`.

**Interfaces:** Consumes Task 1's `principal_key`. Produces `hooks.FoundPrincipal(kind: Literal["user","group"], id:
str, name: str)` (frozen dataclass); runtime-checkable `hooks.PrincipalSearch` with `search_principals(tenant_id: str,
query: str, kinds: Collection[str], limit: int) -> Sequence[FoundPrincipal]` and `get_groups(tenant_id: str, ids:
Collection[str]) -> Mapping[str, str]`; `NamedPrincipalOut(kind, id, name, known: bool)`; `GroupOut(id, name)`;
`TimelineOut.groups`; `ResourcePage(items, next_cursor, users, groups)`; `PurgeReport.resources: int`;
`Names.principals(keys: Collection[str]) -> dict[str, str]`, `Names.groups(ids) -> list[GroupOut]` (never raises;
the host's failures and wrong answers logged and left unnamed, as `service.users._batch` checks them).

- [ ] **Step 1: failing tests:**
  - search: `GET /v1/principals?query=al&kind=user` answers the hook's matches (at most 20, `known: true`); a
    one-character query → 422 at `query`; a caller with neither `tenant.admin` nor `workspace.admin` anywhere → 403,
    **decided through `authorize`** (a test host whose `authorize` grants `workspace.admin` without assignments is
    allowed); hooks without the protocol → 501 `principals.unsupported`, in both modes;
  - naming: `?principal=user:u1&principal=group:g9` names them; an unknown id → its id as name, `known: false`
    (Review Focus 4); 51 → 422; `principal=x` → 422; `query` and `principal` together, or neither → 422;
  - a hook answering a principal of another kind, or a non-string name, is ignored and logged;
  - isolation: tenant B's admin naming tenant A's group gets `known: false` (the hook is asked with B's tenant);
    searching never returns A's people;
  - the timeline: a resource with `qualified: [user u1, group g1]` puts u1 in `users` and `{"id": "g1", "name": …}` in
    `groups`; a private `principals` field the reader can't see adds nothing; `test_unknown_principal_is_named_by_id`;
    a value of the wrong shape (left by an allowed type change) is shown as stored and names nothing;
  - `GET /v1/resources?include=users` answers `users` and `groups` for the page's principals; without it, no maps;
  - the CSV (`test_csv_resources.py`): labels → `Alice; Imaging`, keys → `user:u1; group:g1`; a multiple select →
    `Python; Go` / `python; go`; an exporter who isn't an admin still gets names;
  - purge (`test_purge_user.py`): `DELETE /v1/users?id=u1` removes u1 from every resource's `principals` values in the
    tenant (not other tenants'), bumps `updated_at`, emits `resource.updated` for each, reports `resources: 2`, and
    answers 204 when the user was only in fields; bookings untouched; a wrong-shaped value is skipped.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: implement**: the protocol; `PrincipalDirectory.search/name` with the permission as
  `ctx.allowed("tenant.admin", None) or any(ctx.allowed("workspace.admin", workspace_out(w)) for w in …)` (the pattern
  of `service/across.py`); `Names` (users through `service.users.name_users`, groups through `get_groups`); the route
  (`query` 2–100 characters, `kind` repeatable defaulting to both, `limit` 1–20, `principal` repeatable ≤ 50, exactly
  one mode); the timeline's and resources' names after the read gives its connection back (as the timeline names
  users); the CSV through `session.names.principals(keys)` once per export; purge's `_remove_from_principal_fields`;
  `principals.unsupported`'s messages.
- [ ] **Step 4:** the tests, `uv run pytest open-scheduler/tests -q -k "principal or timeline or csv or purge or
  resources"`, `just gen-client`, `test_openapi_drift` → PASS.
- [ ] **Step 5:** snapshot and ledger.

### Task 4: The read view

**Files:** Create `plugins/read.py`, `service/rule_read.py`. Modify `plugins/spec.py`, `plugins/__init__.py`,
`plugins/builtin_rules.py`, `service/booking_steps.py`, `service/context.py` (`rule_read_limit`), core's message files.
Test: `tests/service/test_rule_read.py`.

**Interfaces:** Produces the `WorkspaceRead` Protocol: `resources(ids: Collection[str]) -> Mapping[str,
ReadResource]` (`ReadResource(id, resource_type_id, capacity, calendar_id, user_id, fields)`), `resource_types() ->
Mapping[str, ReadResourceType]` (`ReadResourceType(id, name, field_defs: tuple[FieldDef, ...])`), `nodes() ->
Sequence[ReadNode]` (`ReadNode(id, parent_id, label, resource_id)`), `bookings(start, end, *, resource_ids=None,
booking_type_ids=None) -> Sequence[BookingSpec]` (active, the workspace's), `user_groups(user_id: str) ->
tuple[str, ...]`; `ReadLimitExceeded`; `BookingCheck.read`, `RuleCheck.read`; `service.rule_read.SessionRead(s, ctx,
workspace_id)`, made once per write and passed to `steps.check(..., read=)`.

- [ ] **Step 1: failing tests** (a test plugin whose kind records what it read):
  - it sees the workspace's resources with fields, their types' definitions, the tree, and active bookings in a window
    filtered by resources and types; never another workspace's or tenant's;
  - `user_groups`: the caller's groups for the caller, `get_user`'s for another, `()` without `get_user` or when it
    raises (logged);
  - past the cap (`ctx.rule_read_limit = 2`): a kind reading more gets `ReadLimitExceeded`; uncaught, the booking gets
    `rule.read_limit` (rejecting when the rule rejects, overridable) and the log names the kind;
  - a series of five occurrences builds one view (a spy on `SessionRead.__init__`) and reads the tree once;
  - a `BookingCheck` built without `read` gives a plugin kind `check.read is None` (the built-in kinds' `rule.unavailable`
    is tested in Task 5).
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: implement**: the Protocol and dataclasses; `SessionRead` with memoized `nodes`, `resource_types`,
  `resources` and `user_groups`, `bookings` selecting `limit + 1` rows; `steps.check` takes `read` and builds one when
  none is given; `Bookings` and `Series` build one per write; `_plugin_rule` catches `ReadLimitExceeded`
  (`Violation("rule.read_limit", reject, {"rule": index}, ("booking_type_id",), overridable=True)`); the code's
  messages.
- [ ] **Step 4:** the tests, `uv run pytest open-scheduler/tests/plugins open-scheduler/tests/service -q -k "rule or
  series"` → PASS.
- [ ] **Step 5:** snapshot and ledger.

### Task 5: `concurrent`

**Files:** Create `engine/concurrency.py`, `plugins/context_rules.py`. Modify `engine/rules.py`, `schemas.py`
(`ConcurrentRuleIn`, `RuleIn`), `service/booking_types.py` (conversion; `booking_type_ids` checked as `overlap`'s; the
scope field check), `plugins/builtin_rules.py`, `service/booking_steps.py` (`lock_for_rules`, `require_rule_lock`),
`service/bookings.py`, `service/series.py`, core's message files. Test: `tests/engine/test_concurrency.py`,
`tests/service/test_concurrent_rule.py`.

**Interfaces:** Consumes Task 4. Produces `ConcurrentRuleIn(kind="concurrent", max: int 0–1000, scope:
Literal["workspace","group"] | FieldScope, booking_type_ids: list[UUID] ≤ 100, on_violation)` with `FieldScope(field)`;
`engine.rules.ConcurrentRule`; `first_excess(others: Mapping[str, list[Interval]], candidate: Mapping[str,
list[Interval]], added: list[Interval], limit: int) -> datetime | None` (busy from other bookings per resource, the
candidate's per resource in scope, the resource's added time); `lock_for_rules(ctx, s, workspace_id, type_ids) ->
bool`; `require_rule_lock(ctx, s, taken: bool, type_ids) -> None`.

- [ ] **Step 1: failing engine tests:** `first_excess` on hand cases (two others busy, the candidate on a third, `limit
  2` → the start; half-open touching intervals; a resource with two bookings counts once; one candidate on three
  resources in scope counts three; an excess outside the added time → None; a candidate resource already busy through
  another booking at that moment → None, since it adds nothing); Hypothesis: agrees with a brute force over every
  boundary instant.
- [ ] **Step 2: failing service tests** on a tree Team A (Ann, Ben, Cem, Eve) and Team B (Dan):
  - `max: 2, scope: group` as a warning: Ann and Ben away Monday, Cem asks Monday → saved with
    `booking.concurrent_limit` (`max: 2`, `at`, `scope: "Team A"`), **no booking ids or names in it**; as a reject →
    422; with `override_rules` from someone allowed → saved, overridden;
  - `max: 0` refuses any booking of the type in scope; Dan away doesn't count for Team A; `workspace` counts everyone;
    a field scope on `department` (label in the name); a multiple-select scope checks each shared value; a private
    field's scope → `scope: null`; a `principals` or `number` scope field → 422 `value.invalid` (`scope_field_type`);
    top-level resources; requested count, declined and cancelled don't;
  - one booking for Ann, Ben and Cem with `max: 2` → refused;
  - added moments: extending Cem's booking by a day checks only the new day; moving an over-limit booking to a free day
    succeeds; changing its resources or its type re-checks all of it;
  - `test_counted_types_without_the_rule_are_counted_not_checked` (Review Focus 2, with the lock spy);
  - `test_group_scope_follows_the_tree_now` (Review Focus 3);
  - `test_series_occurrences_checked_and_locked_once` (Review Focus 5: a weekly series over a week where two are away;
    the colliding occurrence handled as M5's series rules say; one `lock_workspaces` call, before `lock_series`);
  - `test_retype_during_update_is_stale`: an update whose stored type had no rule, while the type is changed (in
    the same test, through a second session committed before the locks, simulated with a hook on
    `_lock_and_reread`) to one with a rejecting rule → 409 `Stale`; likewise for `Series.update` with an occurrence;
  - a rule naming another workspace's type → 422 `reference.not_found`; a template with `booking_types` refs applies
    and exports back (M4's round trip);
  - `rule.unavailable` for both kinds when `BookingCheck.read` is None; `ReadLimitExceeded` in this kind →
    `rule.read_limit`;
  - timing: a workspace of 2,000 resources in 20 teams with 4,000 bookings; a check under the rule takes under 1 s on
    SQLite (spec §13 row 1; marked `slow`, run by `just test`);
  - PostgreSQL only, `test_two_people_race_for_the_last_slot`: with `max: 2` as a reject and Ann away on a day, Cem
    and Eve (different resources, so the resource locks don't serialize them) each ask for that day through `race()`
    (`tests/service/test_concurrency.py`), over 5 rounds on fresh days: always `["RuleRejected", "ok"]`; recorded in
    the ledger as seen failing with the `lock_for_rules` call removed;
  - PostgreSQL only, `test_tree_and_resource_writes_during_bookings_dont_deadlock`: over 5 rounds, a tree move, a
    resource deletion and a booking create under the rule in three threads, all `ok` (no `DeadlockDetected`);
  - Hypothesis `test_rejecting_rule_never_exceeded` (spec §11): random creates and updates of one rule-carrying type
    in a fixed tree, then a brute-force count of stored bookings never over `max` per group; capped
    (`max_examples=25`, `deadline=None`) on PostgreSQL as `tests/service/test_live_property.py` does.
- [ ] **Step 3:** run → FAIL.
- [ ] **Step 4: implement** the schema and engine rule (an empty `booking_type_ids` is the type's own); the scope
  field check on save; `context_rule` in `check_type_rules`; `concurrent_violations` (decisions 6–7) with
  `first_excess`; `lock_for_rules` and `require_rule_lock` at the call sites of decision 9; the message ("At most
  {max} at once in {scope}; that's exceeded from {at, date, medium}." and a form without a scope).
- [ ] **Step 5:** the tests on SQLite and PostgreSQL (`just test-pg -- -k concurrent`) → PASS.
- [ ] **Step 6:** snapshot and ledger.

### Task 6: `allowed_users` and `GET /v1/workspaces/{id}/allowed-resources`

**Files:** Modify `engine/rules.py` (`AllowedUsersRule`, `allowed_users_refusal`), `schemas.py`
(`AllowedUsersRuleIn`, `AllowedResourcesOut`), `plugins/context_rules.py`, `plugins/builtin_rules.py`,
`service/booking_types.py` (decision 17), `service/principals.py`, `api/routes/workspace_parts.py`, core's message
files. Test: `tests/service/test_allowed_users_rule.py`, `tests/api/test_allowed_resources_api.py`.

**Interfaces:** Produces `AllowedUsersRuleIn(kind="allowed_users", field, if_empty: Literal["anyone","no_one"] =
"anyone", on_violation)`; `allowed_users_refusal(rule, defs: Sequence[FieldDef], fields: Mapping[str, object],
user_id: str, groups: Collection[str]) -> bool | None` (None: the resource's type has no such field);
`AllowedResourcesOut(refused: list[RefusedResource(resource_id, rule_index, reject, overridable)])`;
`PrincipalDirectory.allowed_resources(workspace_id, booking_type_id, user_id)`.

- [ ] **Step 1: failing tests:**
  - the microscope's `qualified` names Alice and group `imaging`: Alice → 201; Bob in `imaging` (through
    `current_user`) → 201; Carol → 422 `booking.not_allowed_user` at `resources.0`; Dave (`book_any`) books for Bob →
    201 (Bob's groups through `get_user`), for Carol → 422;
  - `if_empty: anyone` with an empty field → 201; `no_one` → 422; a resource of a type without the field isn't
    checked, even with `no_one`; a wrong-shaped value counts as empty;
  - changing only the times of a booking whose user is no longer qualified succeeds; changing `booked_for`, the
    resources or the type re-checks;
  - `override_rules` from someone allowed → saved, overridden; a warning rule saves with the warning;
  - a rule naming a field that isn't a `principals` field of any resource type → 422 `value.invalid`
    (`not_a_principals_field`); after that field is removed, sending the type's rules back unchanged → 200;
  - an unknown id lets nobody in under it, and nothing fails (Review Focus 4);
  - the route: for Carol lists the microscope with `rule_index`, `reject: true`, `overridable: true`; for Alice,
    nothing; without `user`, the caller; another user without `workspace.book_others` → 403; without
    `workspace.view` → 403; another workspace's type → 422 `reference.not_found`; isolation: tenant B can't read
    tenant A's workspace; the route and the rule agree on every resource (one parametrized test over both).
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: implement** (decisions 1, 8, 17); the message.
- [ ] **Step 4:** the tests, `just gen-client`, `test_openapi_drift` → PASS.
- [ ] **Step 5:** snapshot and ledger.

### Task 7: TypeScript: core's filter and principal source, the elements' editors, the form, the filter panel

**Files:** Create `js/core/src/principals.ts`. Modify `js/core/src/index.ts`, `js/core/src/timeline/filter.ts`,
`js/core/src/timeline/grouping.ts`, core's messages; `js/elements/src/form/fields.ts`, `js/elements/src/fields.ts`,
`js/elements/src/form/resources.ts`, `js/elements/src/form/os-booking-form.ts`, `js/elements/src/filter-panel.ts`,
`js/elements/src/os-timeline.ts`. Test: `js/core/test/` and `js/elements/test/` (Vitest).

**Interfaces:** Consumes the regenerated client's `NamedPrincipalOut`, `GroupOut`, `TimelineOut.groups`,
`ResourcePage`, `AllowedResourcesOut`. Produces `PrincipalSource { search(query: string, kinds: ('user'|'group')[]):
Promise<NamedPrincipalOut[]>; name(keys: string[]): Promise<NamedPrincipalOut[]> }` (a 501 rejects with
`principals.unsupported`), `principalSource(client)`, `FieldOptions.principals?: PrincipalSource`, `principalKey(value)`.

- [ ] **Step 1: failing tests:**
  - core: `filterFields` offers a non-private `principals` field with options from the tree's resources' values,
    labelled from `users`/`groups` (else the id), and a multiple select's options; `valueMatches` matches `user:u1`
    against a principals value and any option of a multiple select; a wrong-shaped value matches nothing and doesn't
    throw; grouping leaves out multiple selects and principals; `principalSource` calls `GET /v1/principals` with
    `query`/`kind`, or with `principal` keys in chunks of 50 (fake `fetch`);
  - the principals editor: chips named through `name()`; two characters search (debounced); picking adds, removing
    drops; `value` round-trips; `principals editor keeps an unknown id` (Review Focus 4); read-only has no search box;
    without a source, or when the source answers `principals.unsupported`, it's read-only with
    `ui.form.principals_unavailable`;
  - the multiple select editor: checkboxes up to 10 options, a chip input past 10; a list, `[]` read as `null`;
  - the form: with an `allowed_users` rule on the chosen type, it reads `allowed-resources` for the type and chosen
    user and **marks** refused resources with the reason (rejecting: "can't book"; warning: "will warn"), never
    disabling them; re-reads when either changes; a failed read marks nothing;
  - the filter panel lists principal options by name; `os-timeline`'s grouping menu doesn't list the new fields.
- [ ] **Step 2:** `pnpm -C js/core test`, `pnpm -C js/elements test` → FAIL.
- [ ] **Step 3: implement**; the new UI texts in core's messages (en, de).
- [ ] **Step 4:** the tests, `pnpm -C js lint`, `pnpm -C js typecheck` → PASS.
- [ ] **Step 5:** snapshot and ledger.

### Task 8: The app: the hook, the admin screens, end-to-end, docs

**Files:** Modify `python/open-scheduler-app/src/open_scheduler_app/hooks.py`, `js/app-web/src/admin/field-defs.tsx`,
`rules-editor.tsx`, `custom-fields.tsx` and the app's messages (en, de), `js/e2e/playwright.app.config.ts` (the
`german` project's `testMatch` also takes `admin-fields-rules.spec.ts`; the phone project keeps `MAIN_FLOW`),
`docs/getting-started.md`, `docs/specs/2026-12-08-m8-templates.md` (§2.1, §2.2, §2.3, §2.5, §10, §11 amendments:
decisions 1, 3, 4, 10), `docs/roadmap.md`. Create `python/open-scheduler-app/tests/test_hooks_principals.py`,
`js/e2e/tests-app/admin-fields-rules.spec.ts`. Test: `js/app-web/test/` (Vitest).

- [ ] **Step 1: failing tests:**
  - the hook: members found by part of their name or by their exact email, never by part of an email; groups by
    name; the organization's only; disabled members not found; answers carry no email; `get_groups` names the
    organization's groups only;
  - field definitions: `principals` offered for resource types only (`principalsAllowed`); "Several values" on a
    `select`; `field.shape_change` shown at its field;
  - the rules editor: `concurrent` with a number, a scope (workspace, team, or a `select`/`text` field of the
    workspace's resource types) and counted types; `allowed_users` with a `principals` field picker and the empty
    choice; both round-trip a stored rule unchanged;
  - the resource form passes `principalSource(library)` and shows the principals editor;
  - end-to-end (`admin-fields-rules.spec.ts`): an organization admin adds a `qualified` principals field to a resource
    type and picks Alice on a resource with the people picker; adds an `allowed_users` rule on `qualified` to a booking
    type; Alice books it; Bob sees the resource marked in the form and the booking refused with
    `booking.not_allowed_user`'s sentence; the German project runs it too.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: implement**; docs: `getting-started.md`'s "People and groups in fields", "Several values", "Rules
  that look across resources" (a `WorkspaceRead` example, `concurrent`, `allowed_users`, the lock, the read limit);
  the spec's amendments; the roadmap's M8 row "Part A done (…)".
- [ ] **Step 4:** the whole verification: `just lint`, `just test`, `just test-pg`, `just e2e-app`, `just e2e`,
  `just e2e-ui-only`, `test_docs` → all pass (run under a watchdog: a log that stops growing for 15 minutes is
  reported at once).
- [ ] **Step 5:** snapshot and ledger; then the Fable review of the whole part, one fix pass, the commits (author
  tony158), `scan_push` read on its own, push.
