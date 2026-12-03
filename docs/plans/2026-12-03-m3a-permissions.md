# M3 Part A: Who and Permissions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Execution method chosen by the owner:** native (implemented in one session). Then a sub-agent on the Fable model
> reviews and tests the whole batch thoroughly, **before anything is committed**. The findings are fixed, and only then
> is the batch committed to `main` and pushed.

**Goal:** Part A of M3: who a booking is for, a ready-made permission model behind the `authorize` hook, booking
around rules, and a timeline that knows what the user may do (spec §2, §3).

**Architecture:**

- **Storage:** migration 0005 adds `os_role`, `os_role_assignment`, `user_id` on resources and `booked_for` on
  bookings and series.
- **Who:** `booked_for` gets its default from the booking's only person row and follows the row on moves; quotas
  `per: user` count it. `own` and `involved` are derived per check from the booking and its resources' users.
- **Hook:** `AuthCheck` gains `workspace_id`, `booking` (`BookingFacts`) and `permissions`. The service computes
  permissions once per operation from the user's role assignments (user, groups, everyone; the workspace and
  tenant-wide). `open_scheduler.permissions` holds the permission list, the presets and `decide()`.
- **Roles:** a `Roles` and a `RoleAssignments` service with their API, presets, a guard for the last tenant admin, and
  `role.write`/`role.assign` asked so nobody hands out what they don't hold; `open-scheduler roles bootstrap` creates
  the first owner.
- **Rules:** `override_rules` lets overridable findings through as warnings marked `overridden`.
- **Timeline:** `actions` and `allowed`; `<os-timeline>` turns them into read-only bars, filtered menus and no drawing.

**Tech Stack:** as M2. Nothing new.

**Spec:** [`docs/specs/2026-12-03-m3-permissions-events.md`](../specs/2026-12-03-m3-permissions-events.md), and the
sections of it that apply to part A:

- §1.3 and §1.4 (done-when 1–3), §2, §3 (all of it), §8 (row A), §9 (A), §10 (permissions, end to end A), §11–§13.

M1's and M2's specs and plans stay binding wherever this plan is silent.

## Global Constraints

- Everything in M2 part C's Global Constraints still holds (codes with English and German messages, tenant-isolation
  entries for every new route, SQLite and PostgreSQL, `just gen-client` after API changes).
- **Permissions (spec §3.2), exactly:** `tenant.admin`, `workspace.view`, `workspace.admin`, `booking.book_own`,
  `booking.book_any`, `booking.approve`, `booking.self_approve`, `booking.view_private`, `booking.override_rules`.
  Part A stores and assigns all nine; `booking.view_private` has no effect until part B.
- **Presets:** `viewer` = view; `member` = view + book_own; `planner` = member + book_any; `approver` = member +
  approve; `admin` = all but `tenant.admin` and `booking.view_private`; `owner` = all. Names "Viewer", "Member",
  "Planner", "Approver", "Admin", "Owner".
- **Principals:** `{"kind": "user", "id"}`, `{"kind": "group", "id"}`, `{"kind": "everyone"}`; ids 1–255 characters.
- **New actions (part A):** `workspace.book` (target: `WorkspaceOut`), `booking.override` (the draft), `role.write`
  (`RoleOut`, stored and as it would be saved), `role.assign` (`RoleAssignmentOut`, whose `role` is the full
  `RoleOut`).
- **`decide()` rows (part A only; part B adds the view rows):** spec §3.3 for `tenant.admin`, `workspace.view`,
  `workspace.admin`, `workspace.book`, the four booking write actions, `booking.approve`, `booking.override`,
  `role.write`, `role.assign`; anything else refused.
- **`booked_for` (spec §2.2):** omitted on create → the user of the only user resource, else the creator; `null` →
  nobody; on update without `booked_for`, it follows the row only when the stored one is the user of the only user
  resource before the change and exactly one user resource remains after it. Changing it runs the check (no time is
  added) and resets approval like a move.
- **New codes:** 409 `role.in_use`, `role_assignment.exists`, `role_assignment.last_admin`; and two the spec implies
  but doesn't name (see the ledger's rulings): 409 `role.name_taken`, `resource.user_id_taken`.
- **Lock order:** workspace rows → series → bookings → quotas → resources (M2), and for role writes: role rows (by id)
  → the tenant-wide assignments of roles that hold `tenant.admin` (by id).
- **Commits:** nothing of this batch is committed before the Fable review and its fixes (owner's rule). "Save
  progress" means a snapshot of `git diff` and the new files into the plan's workspace. After the review: one commit
  per task (rebuilt from the snapshots) plus one for the review's fixes, signed off as
  `tony158 <4982505+tony158@users.noreply.github.com>`, no co-author trailer, straight to `main`, then push.

## Review Focus

1. **Self-approval:** a user involved in a booking (creator, `booked_for`, or one of its resources) can't approve it
   without `booking.self_approve`, by any path: approve, a create or update that asks for `confirmed`, and series
   creates and actions. Pinned in Task 6.
2. **Escalation:** `role.write` and `role.assign` need every permission of the role, on create, change (stored and
   new) and delete, presets included; the last tenant-wide admin assignment survives concurrent deletes on
   PostgreSQL. Pinned in Tasks 5 and 6.
3. **`booked_for` edges:** omitted versus `null` on create and patch; following the row with several user resources
   before or after; changing `booked_for` alone re-checks quotas and approval but no time rules. Pinned in Task 3.
4. **Facts on every booking check:** no `booking.*` action is asked without `BookingFacts` (the context asserts it),
   series writes included; a draft's facts come from the resources it would have. Pinned in Task 4.
5. **Permissions per operation:** a change of assignments takes effect at the next operation of a long-lived
   session; group and everyone assignments apply; tenant-wide permissions answer tenant-wide actions only. Pinned in
   Task 4.

---

## File structure

```
python/open-scheduler/src/open_scheduler/
  hooks.py                       User.groups; AuthCheck.workspace_id/booking/permissions; BookingFacts; ACTIONS
  permissions.py (new)           PERMISSIONS, PRESETS, decide()
  storage/models.py              Role, RoleAssignment; Resource.user_id; Booking/BookingSeries.booked_for
  storage/migrations/versions/0005_permissions.py (new)
  schemas.py                     role and assignment models; user_id; booked_for; override_rules; overridden;
                                 TimelineOut.actions/allowed
  errors.py                      UserIdTaken, RoleNameTaken, AssignmentExists, LastAdmin (409s)
  engine/types.py, engine/usage.py, engine/rules.py, plugins/spec.py   booked_for; Finding.overridable
  service/context.py             per-operation assignments; allowed(..., booking=...); authorize_booking
  service/access.py (new)        users of resources, BookingFacts, permissions from assignments
  service/roles.py (new)         Roles, RoleAssignments, presets, bootstrap_owner
  service/{bookings,booking_steps,series,quotas,quota_usage,resources,workspaces,timeline,convert,__init__}.py
  api/routes/roles.py (new); api/routes/resources.py; api/app.py
  cli.py                         roles bootstrap
python/open-scheduler/tests/...  per task below
js/core/src/timeline/mapping.ts, js/core/src/i18n/{en,de}.json, js/elements/src/os-timeline.ts
examples/fastapi/src/demo_host/{hooks,seed,app}.py;  js/e2e/tests/permissions.spec.ts (new)
docs/getting-started.md, docs/bryntum.md, docs/specs (M1/M2 notes), openapi.json
```

---

### Task 1: Storage — roles, assignments, `user_id`, `booked_for` (migration 0005)

**Files:**
- Source: `storage/models.py`, `storage/migrations/versions/0005_permissions.py` (new).
- Tests: `tests/storage/test_upgrade_0005.py` (new, as `test_upgrade_0004.py` with `migration_helpers`); the table
  list test if one lists the tables.

**Produces:**
- `Role(MainEntity, Base)`, `os_role`: `name` String(200); `permissions` JSON list (default `[]`); `preset`
  String(32) nullable; `_keys(main=True)`; unique `(tenant_id, name)`; partial unique `(tenant_id, preset)` where
  `preset` is not null.
- `RoleAssignment(Record, Base)`, `os_role_assignment`: `role_id` (tenant foreign key to `os_role`),
  `principal_kind` String(16) (check: `user`, `group`, `everyone`), `principal_id` String(255) not null (`''` for
  everyone; check: empty exactly for everyone), `workspace_id` (tenant foreign key to `os_workspace`, nullable);
  partial unique `(tenant_id, role_id, principal_kind, principal_id, workspace_id)` where `workspace_id` is not null,
  and `(tenant_id, role_id, principal_kind, principal_id)` where it is null; indexes `(tenant_id, principal_kind,
  principal_id)`, `(tenant_id, workspace_id)`, `(tenant_id, role_id)`; relationship `role` (viewonly, `selectin`).
- `Resource.user_id` String(255) nullable, partial unique `(tenant_id, user_id)` where not null.
- `Booking.booked_for`, `BookingSeries.booked_for` String(255) nullable; index `(tenant_id, booked_for)` on
  `os_booking`.
- The upgrade fills `booked_for` from `created_by` on bookings and series; the downgrade drops what it added.

- [ ] Write `test_upgrade_0005.py`: upgrading a 0004 database with bookings and a series sets `booked_for` to
  `created_by` (a null `created_by` stays null); resources get `user_id` null; on SQLite and PostgreSQL, a second
  resource with the same `user_id` is refused and two null ones are fine; the same role, principal and workspace
  twice is refused, and the same tenant-wide twice too; an `everyone` row with a principal id, or a `user` row
  without one, is refused; downgrading to 0004 keeps every booking.
- [ ] Run `uv run pytest open-scheduler/tests/storage -q -p no:cacheprovider` → FAIL. Implement, run again → PASS
  (and `just test-pg open-scheduler/tests/storage -m postgres`). Lint and pyright. Save progress.

### Task 2: Resources that are users

**Files:**
- Source: `schemas.py` (`ResourceIn`, `ResourcePatch`, `ResourceOut`: `user_id`), `errors.py` (`UserIdTaken`, 409,
  `resource.user_id_taken`), `service/resources.py`, `service/convert.py`, `service/context.py` (the write's
  `IntegrityError` mapping), `api/routes/resources.py` (`user_id` filter), `js/core/src/i18n/{en,de}.json`.
- Tests: `tests/service/test_resource_users.py` (new), `tests/api/test_catalogue.py` (or the resources API test).

**Rules:** `user_id` is 1–255 characters or null. A create or update that would give a second resource the same user
is 409 `resource.user_id_taken` (checked first; a race caught by the index maps to the same code). `GET
/v1/resources?user_id=` returns the user's row or nothing.

- [ ] Write the tests: set, change and clear `user_id`; the 409 on create and on update, with `params.user_id`; the
  filter; an empty string is 422; the API returns `user_id`.
- [ ] Run them → FAIL. Implement, run → PASS. `just gen-client`. Lint, pyright, Biome. Save progress.

### Task 3: Who a booking is for (`booked_for`)

**Files:**
- Source: `schemas.py` (`BookingIn`, `BookingPatch`, `BookingOut`, `BookingDraft`, `SeriesIn`, `SeriesPatch`,
  `SeriesOut`), `engine/types.py` (`BookingSpec.booked_for`), `engine/usage.py` (`per: user` groups by
  `booked_for`), `service/access.py` (new: `users_of`, `default_booked_for`, `followed_booked_for`),
  `service/booking_steps.py` (`Plan.booked_for`, `draft`, `_spec`, `insert`, `apply`), `service/bookings.py`,
  `service/series.py`, `service/quota_usage.py`, `service/quotas.py` (balances per user), `service/convert.py`.
- Tests: `tests/service/test_booked_for.py` (new), `tests/service/test_series_changes.py` (a template change follows
  the row), `tests/api/test_bookings.py` (`booked_for` in and out).

**Produces:**
```python
# service/access.py
def users_of(s: OSSession, resource_ids: Iterable[uuid.UUID]) -> dict[uuid.UUID, str]  # resource → user_id, set ones
def default_booked_for(users: Sequence[str], creator: str | None) -> str | None
def followed_booked_for(stored: str | None, before: Sequence[str], after: Sequence[str]) -> str | None
```
`users` are the distinct users of a booking's resources, in allocation order.

**Rules:** as the Global Constraints. "Sent" means present in the request's fields set, so an explicit `null` differs
from an omitted field. The change check runs when times, resources, amounts, type or `booked_for` change; the status
resets as for a move.

- [ ] Write `test_booked_for.py`: the default (one person row; none; two; a device and a person); explicit `null`
  and an explicit user; following the row (Bob's row to Alice's; to a device; to two people; a `booked_for` that
  wasn't the row's user stays); a `per: user` quota counts `booked_for`, not the creator, and doesn't count `null`;
  changing `booked_for` moves the usage, and a rejecting quota refuses a change that puts the new user over it;
  changing `booked_for` alone on a booking outside working time doesn't run `working_time`; on a type with approval,
  changing `booked_for` makes a confirmed booking a request again; balances `per: user` follow `booked_for`. Series:
  occurrences get the template's `booked_for`, with the same default; a template change of resources follows the
  row per occurrence.
- [ ] Run them → FAIL. Implement, run → PASS; the whole Python suite stays green. `just gen-client`. Lint, pyright.
  Save progress.

### Task 4: The hook's facts and permissions per operation

**Files:**
- Source: `hooks.py`, `service/access.py`, `service/context.py`, every booking `authorize`/`allowed` call in
  `service/bookings.py` and `service/series.py`.
- Tests: `tests/service/test_hook_facts.py` (new), `tests/service/test_access_properties.py` (new, Hypothesis),
  `tests/service/test_authorization.py` (existing; stays green).

**Produces:**
```python
# hooks.py
class User(BaseModel): id: str; display_name: str = ""; groups: tuple[str, ...] = ()
@dataclass(frozen=True, slots=True)
class BookingFacts: own: bool; involved: bool; private: bool = False
@dataclass(frozen=True, slots=True)
class AuthCheck:
    tenant_id: str; user: User; action: str; target: object | None
    workspace_id: uuid.UUID | None = None
    booking: BookingFacts | None = None
    permissions: frozenset[str] = frozenset()
ACTIONS += ("workspace.book", "booking.override", "role.write", "role.assign")
# service/access.py
def booking_facts(user_id: str, booked_for: str | None, created_by: str | None, users: Sequence[str]) -> BookingFacts
def permissions_from(assignments: Sequence[tuple[uuid.UUID | None, frozenset[str]]], workspace_id: uuid.UUID | None) -> frozenset[str]
def load_assignments(s: OSSession, user: User) -> list[tuple[uuid.UUID | None, frozenset[str]]]
# service/context.py
def allowed(self, action: str, target: object | None, *, booking: BookingFacts | None = None) -> bool
def authorize(self, action: str, target: object | None, *, booking: BookingFacts | None = None) -> None
def facts(self, s: OSSession, target: BookingOut | BookingDraft) -> BookingFacts   # users looked up once per session
```

**Rules:**
- `workspace_id` comes from the target: a `WorkspaceOut`'s `id`, a booking's or draft's `workspace_id`, a role
  assignment's `workspace_id`; None otherwise.
- `Context.read()` and `write()` keep their session in a context variable for the duration, so `allowed()` loads the
  user's assignments once per session (cached in `session.info`) and only when hooks are set. A `booking.*` action
  without `booking` facts is a programming error (assert).
- `own` = `booked_for` is the user and every user resource is the user; `involved` = the user created it, it's for
  them, or a resource is them.

- [ ] Write `test_hook_facts.py` with the recording hook: every booking check carries facts (create, both update
  checks, delete, each status action, history's approve check, series create, template change, schedule change,
  delete and actions), and they're right for Bob's row, Alice's row, a microscope and a null `booked_for`; the
  update's second check uses the draft's resources; `workspace_id` per target kind; `permissions` from assignments
  added with the ORM: a user's, a group's (from `User.groups`), everyone's, workspace and tenant-wide, tenant-wide
  only for `workspace_id` None, empty without assignments; a long-lived session sees an assignment added between two
  operations; the assignments are read once per operation.
- [ ] Write `test_access_properties.py` (Hypothesis): `booking_facts` against a brute-force definition over random
  users, `booked_for`, creators and resource users; `permissions_from` is the union over matching scopes.
- [ ] Run them → FAIL. Implement, run → PASS with the whole suite. Lint, pyright. Save progress.

### Task 5: Roles and role assignments

**Files:**
- Source: `permissions.py` (new: `PERMISSIONS`, `PRESETS`, `PRESET_NAMES`), `schemas.py` (`RoleIn`, `RolePatch`,
  `RoleOut`, `Principal`, `RoleAssignmentIn`, `RoleAssignmentOut`), `errors.py` (`RoleNameTaken`,
  `AssignmentExists`, `LastAdmin`; `InUse` for `role.in_use`), `service/roles.py` (new), `service/__init__.py`
  (`session.roles`, `session.role_assignments`), `service/workspaces.py` (deleting a workspace deletes its
  assignments), `service/convert.py`, `api/routes/roles.py` (new), `api/app.py`, `js/core/src/i18n/{en,de}.json`,
  `openapi.json`.
- Tests: `tests/service/test_roles.py` (new), `tests/service/test_roles_pg.py` (new, `-m postgres`),
  `tests/api/test_roles_api.py` (new), `tests/api/test_tenant_isolation.py` (seed a role and an assignment; a check
  per new route).

**Routes:** `GET`, `POST /v1/roles` (list filters `preset`, `external_id`; cursor and limit), `POST
/v1/roles/presets` (200, the tenant's six preset roles), `GET`, `PATCH`, `DELETE /v1/roles/{id}`; `GET`, `POST
/v1/role-assignments` (filters `workspace_id`, `tenant_wide`, `role_id`, `principal_kind`, `principal_id`), `GET`,
`DELETE /v1/role-assignments/{id}`.

**Rules:**
- Reading roles needs only a signed-in user. Writes ask `role.write`: on create with the role as it would be saved,
  on change with the stored role and the changed one, on delete with the stored one; presets once per role created.
  `permissions` hold known names, each once (`value.invalid` at `permissions/<i>`, `params.allowed`); stored in the
  list's order.
- `preset` can't be set by clients. The presets endpoint is all or nothing: a missing preset whose name another role
  has is 409 `role.name_taken`, and nothing is created.
- Assignments: `principal.id` required for user and group, refused for everyone (`value.invalid`); `role_id` and
  `workspace_id` must exist (`reference.not_found`). Creating and deleting ask `role.assign` with the assignment
  (`workspace_id` = its scope). Listing with `workspace_id` asks `workspace.admin` there; without, `tenant.admin`;
  `tenant_wide=true` with a `workspace_id` is 422. Reading one asks the same as listing its scope.
- Last admin: deleting a tenant-wide assignment of a role with `tenant.admin`, or removing `tenant.admin` from a role
  with tenant-wide assignments, first locks every tenant-wide assignment of every role with `tenant.admin`
  (`FOR UPDATE`); if none would remain, 409 `role_assignment.last_admin`.

- [ ] Write the service tests: create, read, list, change and delete a role; unknown and repeated permissions; name
  taken on create, change and presets; presets create exactly the six with their permission sets and are idempotent;
  `role.write` asked with stored and new roles (recording hook); deleting an assigned role is `role.in_use`;
  assignments: create, list filters, read, delete, `role_assignment.exists`, principal validation, `role.assign`
  asked with the scope, listing rights; deleting a workspace removes its assignments; the last-admin guard on
  assignment delete and role change, and no guard while the tenant has no admin assignment. PostgreSQL: two
  concurrent deletes of the last two admin assignments leave one (one gets 409).
- [ ] Write the API tests (status codes, problem codes, the presets endpoint) and the tenant-isolation entries.
- [ ] Run them → FAIL. Implement, run → PASS. `just gen-client`. Lint, pyright, Biome. Save progress.

### Task 6: `decide()`, and approving by involvement

**Files:**
- Source: `permissions.py` (`decide`), `hooks.py` (docstring: the actions and their targets).
- Tests: `tests/test_permissions.py` (new: examples and Hypothesis), `tests/service/test_decide_flows.py` (new: a
  scheduler whose hooks answer with `decide()`).

**Produces:** `def decide(check: AuthCheck) -> bool`, the part A rows of spec §3.3 exactly.

- [ ] Write `test_permissions.py`: one example per row and per refusal (no `workspace.view`; `book_own` on someone
  else's booking; approving an involved booking with `approve` only; `role.write` adding a permission the user lacks;
  `role.assign` of a role above the user; `tenant.admin` from a workspace assignment; an unknown action).
  Hypothesis: adding a permission never turns an allowed action into a refused one; without `workspace.view` no
  booking action is allowed; an involved user never approves without `booking.self_approve`.
- [ ] Write `test_decide_flows.py`: with presets and assignments, a member books their own vacation as a request, is
  refused on another's row (create and the update's draft), can't approve it even as `approver` (involved), can with
  `owner`; a planner books for others; a viewer can't book; a workspace admin without `booking.view_private` can't
  assign `owner` or a role holding it; nobody without `tenant.admin` writes roles; a `confirmed` create on an
  approval type needs `booking.approve` (not involved) or `booking.self_approve`; series creates and actions follow
  the same rules.
- [ ] Run them → FAIL. Implement, run → PASS. Lint, pyright. Save progress.

### Task 7: Booking around rules (`override_rules`)

**Files:**
- Source: `plugins/spec.py` (`Finding.overridable`), `engine/rules.py` and the blocked-period rule (set it),
  `schemas.py` (`override_rules` on `BookingIn`, `BookingPatch`, `SeriesIn`, `SeriesPatch`; `WarningOut.overridden`),
  `service/booking_steps.py` (findings → warnings), `service/bookings.py`, `service/series.py`.
- Tests: `tests/service/test_override_rules.py` (new), `tests/api/test_rules_api.py` (an override through HTTP).

**Rules:** with `override_rules`, the service asks `booking.override` with the draft (403 if refused, before the
check); rejecting findings with `overridable` become warnings with `overridden: true`. Built-in: the type's rules
(`duration`, `notice`, `advance`, `working_time`, `overlap`) and blocked periods are overridable; granularity, quotas
and the capacity check aren't. Without `override_rules`, nothing changes. A dry run behaves like the write.

- [ ] Write the tests: each overridable rule and a blocked period are saved with an overridden warning; granularity
  (422), a rejecting quota (422) and the capacity check (409) still refuse; `booking.override` refused → 403 and
  nothing saved; a plugin finding with and without `overridable`; a series with `override_rules` applies it per
  occurrence; a dry run; the API answer carries `overridden`.
- [ ] Run them → FAIL. Implement, run → PASS. `just gen-client`. Lint, pyright. Save progress.

### Task 8: The timeline knows what the user may do

**Files:**
- Source: `schemas.py` (`TimelineOut.actions: list[Literal["book", "admin"]]`, `allowed: dict[str,
  list[Literal["update", "delete", "cancel", "approve"]]]`), `service/timeline.py`; `js/core/src/timeline/mapping.ts`
  (an event without `update` is read-only, not draggable, not resizable; `SchedulerData.actions`),
  `js/elements/src/os-timeline.ts` (menu items by `allowed`; no drawing, double-click create or schedule menu create
  without `book`), `docs/bryntum.md`.
- Tests: `tests/service/test_timeline_permissions.py` (new), `tests/api/test_timeline.py`,
  `js/core/src/timeline/mapping.test.ts`, the elements tests if they cover menus.

**Rules:** `allowed` asks `booking.update` and `booking.delete` for every listed booking, `booking.cancel` for active
ones and `booking.approve` for requests, each with the booking's facts; `actions` asks `workspace.book` and
`workspace.admin` with the workspace.

- [ ] Write the Python tests (a recording hook that refuses some actions; `decide()` with a viewer, a member and an
  owner) and the TypeScript tests (mapping of `allowed` and `actions`).
- [ ] Run them → FAIL. Implement, run → PASS. `just gen-client`, `just lint`, `just test`. Save progress.

### Task 9: The first owner (`open-scheduler roles bootstrap`)

**Files:**
- Source: `service/roles.py` (`bootstrap_owner(ctx, user_id) -> RoleAssignmentOut`), `service/__init__.py`
  (`Scheduler.bootstrap_owner(tenant_id, user_id)`), `cli.py` (`roles bootstrap <url> --tenant --user`).
- Tests: `tests/test_cli.py`, `tests/service/test_roles.py`.

**Rules:** runs without hooks; creates the missing presets (all or nothing, as the endpoint) and a tenant-wide `owner`
assignment for the user unless it exists; prints what it did; running it again changes nothing.

- [ ] Write the tests (fresh tenant; second run; a tenant with other roles; an invalid tenant id; the CLI's output and
  exit codes).
- [ ] Run them → FAIL. Implement, run → PASS. Lint, pyright. Save progress.

### Task 10: Demo, guide and end to end

**Files:**
- Source: `examples/fastapi/src/demo_host/hooks.py` (`decide()`; Dana; groups: Bob and Chris in `staff`),
  `examples/fastapi/src/demo_host/seed.py` (rows linked to users; presets and assignments of spec §9, created before
  anything acts as Bob), `examples/fastapi/src/demo_host/app.py` (the login lists Dana, if it doesn't follow `USERS`).
- Tests: `js/e2e/tests/permissions.spec.ts` (new), the e2e specs that act as Bob or Chris where they now lack
  rights, the demo's Python tests if any.
- Docs: `docs/getting-started.md` (a permissions section: first owner, presets, a user and a group assignment, linking
  rows, `decide()` with a host rule, `override_rules`, the actions a host must know), `docs/bryntum.md`, the M1/M2
  spec notes that point to M3 for these items, `docs/roadmap.md` (M3 row: part A done).

- [ ] Write `permissions.spec.ts`: Dana sees no Vacation workspace; on Projects, Dana's bars can't be dragged and
  drawing does nothing; Bob drags his vacation onto Alice's row and it snaps back with the permission message;
  Approve and Decline show for Alice and not for Bob.
- [ ] Run `just e2e` → FAIL. Implement the demo changes, fix the other specs, run → PASS. Run the guide's tests
  (`tests/test_docs.py`). `just lint`, `just test`, the PostgreSQL suites. Save progress.
