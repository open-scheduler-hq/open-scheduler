# M4 Part A: The Plugin Platform Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Execution method chosen by the owner:** native (implemented in one session). Then a sub-agent on the Fable model
> reviews and tests the whole batch thoroughly, **before anything is committed**. The findings are fixed, and only then
> is the batch committed to `main` and pushed.

**Goal:** Part A of M4: plugins get names that namespace everything they add, can be switched off or replace a
built-in one, and can add routes, job kinds, event handlers, permissions, actions and tables with their own migration
history. The worker issues deferred from M3 part D (M1, M2, M9) are fixed (spec §2–§6).

**Architecture:**

- **The registry (`plugins/manager.py`, `Plugins`):** loads the built-in plugins (none until part D), the installed
  ones (entry points, skipped by name when switched off, so a switched-off one isn't imported) and the host's
  (`plugins=`). It checks each plugin's name, version range and contributions once, asks `unavailable(hooks)`, and
  keeps what every hook returned. `validate_booking` runs as in M1.
- **The public API (`open_scheduler.plugins`):** the declaration classes, `hookimpl`, `RESERVED`, `PluginError`, and,
  imported on first use (PEP 562), the route helpers and `queue()`: the service and API packages import this package,
  so it can't import them while it loads.
- **Tables:** plugin models subclass `Base` with `Record` (tenant-filtered) or `SystemTable`. Startup checks every
  model on `Base`. Each plugin's revisions run in its own Alembic history through an environment the library supplies,
  with the version table `osp_<name>_alembic_version`; the core's history and each plugin's see only their own tables.
- **Routes:** `router()` (signed in, as the core's) and `public_router()` (no user, no tenant, no hook), served under
  `/v1/plugins/<name>/` after the core's routes, tagged `plugin:<name>`. A handler works through `Session`:
  services, `authorize`, `read()`, `write()`. `GET /v1/plugins` lists the active plugins.
- **Jobs:** job kinds belong to the scheduler. `queue()` puts a plugin's job in the open write. Event handlers are job
  kinds that the write appending events queues, one job per event and handler, in a lane per handler. Plugin jobs act
  as `plugin:<name>`; those ids and `open-scheduler` are reserved. The worker claims only kinds it knows, fails jobs of
  kinds that no worker has claimed for 30 days, survives `SystemExit` and errors in a cycle, and reports whether its
  loop runs.
- **Permissions:** a role model per scheduler (core plus plugins) for roles, presets and `GET /v1/roles/permissions`.
  Preset roles remember what their preset gave them (`preset_permissions`, migration 0009), so `POST
  /v1/roles/presets`, which needs `tenant.admin` only, catches them up without re-adding what an admin removed. Plugin
  actions reach `decide()` through `AuthCheck.plugin_rule`.
- **Commands:** every command that opens the database loads the same plugins as the API, with `--plugin` and
  `--disable`; `db downgrade --plugin <name> <revision>`.

**Tech Stack:** as M3. Nothing new at run time: `importlib.metadata`, pluggy, and Alembic's `version_locations`.

**Spec:** [`docs/specs/2026-12-03-m4-plugins-data-out.md`](../specs/2026-12-03-m4-plugins-data-out.md), and the
sections of it that apply to part A:

- §1.3 and §1.4 (done-when 1–4), §2 (all of it), §3, §4, §5, §6
- §14 (part A rows), §15 (row A), §16 (part A bullets), §17 (guide section 13 for part A; the roadmap), §18, §19

M1's to M3's specs and plans stay binding wherever this plan is silent.

## Global Constraints

- Everything in M3's Global Constraints still holds:
  - tenant-isolation checks and privacy-sweep probes for every new route
  - every write route in the event table
  - SQLite and PostgreSQL
  - `just gen-client` after API changes
  - nothing committed before the Fable review
  - commits as `tony158`, with sign-off and no co-author trailer
- **Plugin names:** `^[a-z][a-z0-9]{1,31}$` (no underscores: final review I5) and not in `RESERVED`.
- **Contributions:** named `<plugin>.<thing>`, `thing` matching `^[a-z][a-z0-9_]*$`.
  - Permission, action, job-kind and handler names are at most 64 characters: the `PermissionName` limit and the
    `os_job.kind` column.
  - Job kinds and handlers share one set of names per plugin. A permission and an action may share one.
- **Tables:** `osp_<plugin>_<table>`; version table `osp_<plugin>_alembic_version`. Two active plugins whose names would
  mix their tables (`demo`, `demo_x`) stop startup.
- **Routes:** `/v1/plugins/<name>/…`; OpenAPI tag `plugin:<name>`; operation ids `<name>_<function name>`. An explicit
  `operation_id` must start with `<name>_`.
- **Lanes:** a plugin job kind's lane is `<plugin>:<lane>`; a handler's lane is the handler's name.
- **Reserved user ids:** `open-scheduler` and every id starting with `plugin:`.
  - The API answers 401.
  - `Scheduler.session()` and `bootstrap_owner()` raise `ValueError`.
  - Plugin jobs and handlers act as `plugin:<name>`.
- **Handler defaults:** `events=("*",)`, `include_private=False`, `retries` the webhooks' schedule (`WEBHOOK_RETRIES`),
  `jitter=0.1`. A job's payload is `{"event_id": "<uuid>"}`.
- **Unknown kinds:** the worker's daily maintenance marks `failed` the jobs whose kind it doesn't know, if they have been
  due for more than 30 days: queued with `run_at`, or running with `locked_until`, more than 30 days before now. Their
  `last_error` is `no worker knows this job's kind`. A worker that meets an unexpected error in a cycle logs it and
  waits 5 seconds (`RECOVER_AFTER`).
- **Presets:** `POST /v1/roles/presets` needs `tenant.admin` tenant-wide, and nothing more.
- **Environment:** `OPEN_SCHEDULER_PLUGINS` and `OPEN_SCHEDULER_DISABLED_PLUGINS`, comma-separated, used when no
  `--plugin` or `--disable` is given.
- The plugin API is **experimental during 0.x**; the guide says so.

## Review Focus

1. **A plugin route left open, or reaching another tenant:** a route in `router` not made by `router()` (a plain
   `APIRouter`, a WebSocket, a mounted app, a router included into it) stops startup. A signed-in route answers 401
   without a user and to a reserved id. Through `session.read()` a plugin sees only its tenant's rows, its own table's
   included. A public route gets no tenant, and `system_read()` refuses tenant tables. (Task 3)
2. **Mixed deployments:**
   - A process without a plugin never fails or claims that plugin's jobs.
   - Two schedulers in one process run only their own kinds.
   - Maintenance fails only kinds that no worker knows, after 30 days. A known kind's old job runs. (Task 4)
3. **Handlers that loop, reorder or get lost:**
   - A plugin never hears its own writes, while another plugin does.
   - A handler gets a tenant's events in order, one at a time.
   - A failing handler holds up no other handler.
   - Rollbacks and dry runs queue nothing.
   - A pruned event fails its job without running the handler. (Task 5)
4. **Presets catch-up:**
   - A permission an admin removed stays off, also after a second catch-up.
   - Custom roles are untouched.
   - A second call gains nothing and appends no events.
   - Two calls at once on PostgreSQL add each permission once.
   - An admin who lacks the new permission can catch up, but still can't assign the role. (Task 7)
5. **Histories and tables:**
   - A plugin's tables never show in the core's history or drift, and the core's never in a plugin's.
   - Deleting a booking, or its workspace, removes the plugin's rows on both databases.
   - A switched-off plugin isn't migrated.
   - The up-to-date check names a plugin whose history is behind. (Tasks 2 and 8)

## File structure

```
python/open-scheduler/src/open_scheduler/
  plugins/declarations.py (new)  PluginError, RESERVED, NAME, PluginRoutes, JobKind, EventHandler, Handling,
                                 Permission, Action
  plugins/spec.py                hookspecs: unavailable, api_routes, job_kinds, event_handlers, permissions, actions,
                                 migrations (beside validate_booking)
  plugins/manager.py             Plugins: loading, names, switching off, replacing, unavailable, versions,
                                 contributions
  plugins/builtin.py (new)       BUILTIN_PLUGINS: the built-in plugin classes, empty until part D
  plugins/__init__.py            the public plugin API (§2.2); route helpers and queue() imported lazily
  hooks.py                       AuthCheck.plugin_rule; reserved_user_id()
  permissions.py                 RoleModel, CORE_MODEL; decide() answers plugin actions with their rule
  schemas.py                     is_event_pattern (moved from webhook_rules); PluginOut, PermissionOut, PresetRoleOut
  retries.py (new)               WEBHOOK_RETRIES (moved from service/delivery.py, which re-exports it as RETRIES)
  storage/base.py                SystemTable
  storage/__init__.py            exports Base, Record, TenantScoped, SystemTable, schema_diff
  storage/models.py              Role.preset_permissions
  storage/migrations/versions/0009_preset_permissions.py (new)
  storage/plugin_migrations/ (new)  env.py and script.py.mako for plugin histories
  storage/migrate.py             core include_object; plugin histories; migrate(engine, plugins=…); revisions;
                                 downgrade_plugin; schema_diff(engine, plugin=None)
  storage/model_checks.py (new)  check_models(): the startup checks of models on Base
  storage/db.py                  Database.system_session()
  service/__init__.py            SchedulerSession.read/write/authorize; Scheduler(disabled_plugins), kinds,
                                 system_read(); reserved ids; worker_running reflects the loop
  service/context.py             write() keeps the context in the session's info and passes the handlers on;
                                 allowed(workspace_id=, plugin rules)
  service/jobs.py                Kind.plugin; queue() with the scheduler's kinds; claim(kinds=); fail_unknown(); run()
                                 acts as the plugin and catches SystemExit; Running.session
  service/plugin_jobs.py (new)   queue() for plugins; JobKind and EventHandler as Kinds; queue_handlers(); the
                                 handler run
  service/events.py              append_pending(…, handlers) queues the handlers' jobs
  service/worker.py              known kinds; fail_unknown in maintenance; SystemExit in the pool; the loop survives;
                                 ended flag
  service/roles.py               the scheduler's role model; presets: tenant.admin, catch-up, PresetRoleOut;
                                 bootstrap with plugin permissions
  api/routing.py                 SchedulerRoute: reserved ids → 401
  api/plugin_routes.py (new)     router(), public_router(), PublicRoute, Public; check_routes(); include_plugin()
  api/routes/plugins.py (new)    GET /v1/plugins
  api/routes/roles.py            GET /v1/roles/permissions (before /roles/{id}); the presets answer
  api/app.py                     create_app(disabled_plugins); plugin routes after the core's
  cli.py                         --plugin, --disable and their variables; db downgrade; the up-to-date check per
                                 history
python/open-scheduler/tests/
  plugins/notes/ (new)           the library's test plugin: models, migrations/0001_notes.py, routes; later a job
                                 kind, a handler, a permission and an action
  conftest.py, storage/conftest.py  templates and schemas migrated with notes; TRUNCATE the tables that exist
  …                              per task
examples/fastapi/src/demo_host/  plugin.py (new), plugin_migrations/0001_comments.py (new), app.py, seed.py
examples/fastapi/tests/          test_plugin.py (new), conftest.py
docs/getting-started.md          13. Plugins (part A); docs/roadmap.md; openapi.json; js/core/src/api/schema.ts
```

## Pre-flight: shared interfaces

| Producer → consumer | What | Check |
|---|---|---|
| 1 → 2–9 | `Plugins(extra, *, load_entry_points, disabled, hooks)`, `ActivePlugin`, `PluginError`, the declarations | every later task reads the registry's kept contributions, never calls hooks again |
| 2 → 3, 8, 9 | `migrate(engine, *, plugins, disabled_plugins, load_entry_points)`, `migrate_histories`, `revisions`, `downgrade_plugin`, `schema_diff(engine, plugin=None)`; notes' `Note`, `Share` | the CLI, the demo and the fixtures migrate one way |
| 3 → 5, 6, 9 | `SchedulerSession.read/write/authorize`, `router()`, `Session`, `Public`, `Scheduler.system_read()` | plugin code uses only these |
| 4 → 5, 8, 9 | `Kind.plugin`, `Scheduler.kinds`, `jobs.claim(…, kinds=)`, `jobs.fail_unknown`, plugin `queue()`, `Running.session` | handlers are kinds; the worker command runs plugin kinds |
| 6 → 7, 9 | `RoleModel`, `Plugins.role_model`, `Plugins.actions`, `AuthCheck.plugin_rule` | presets catch up from the model roles accept |

---

### Task 1: Plugin identity

**Files:**
- Source:
  - `plugins/declarations.py` (new). `PluginError(RuntimeError)`, the base of `IncompatiblePluginError`.
    - `NAME = re.compile(r"[a-z][a-z0-9]{1,31}")` (final review I5), `THING = re.compile(r"[a-z][a-z0-9_]*")`.
    - `RESERVED: frozenset[str]` holds:
      - every first segment of the core's error codes (the keys of `js/core/src/i18n/en.json`)
      - the event kinds (`EVENT_ACTIONS`), and the prefixes of `PERMISSIONS`, `ACTIONS` and the core job kinds
        (`webhook`)
      - `open_scheduler`, `plugin`, `plugins`, `core`, `system`, `job`, `jobs`, `event`, `rule`, `rules`, `template`,
        `templates`, `tenant`, `user`, `users`, `group`, `timeline`, `auth`, `api`
    - The declaration dataclasses (`frozen=True`):

```python
@dataclass(frozen=True)
class PluginRoutes:
    router: APIRouter | None = None   # made with open_scheduler.plugins.router()
    public: APIRouter | None = None   # made with open_scheduler.plugins.public_router()

@dataclass(frozen=True)
class JobKind:
    name: str
    run: Callable[["Running"], None]
    retries: tuple[timedelta, ...] = ()
    jitter: float = 0.0
    lane: Callable[[dict[str, Any]], str | None] | None = None

@dataclass(frozen=True)
class EventHandler:
    name: str
    run: Callable[["Handling"], None]
    events: tuple[str, ...] = ("*",)
    include_private: bool = False
    retries: tuple[timedelta, ...] = WEBHOOK_RETRIES
    jitter: float = 0.1

@dataclass(frozen=True)
class Handling:
    event: "EventOut"
    session: "SchedulerSession"
    attempt: int

@dataclass(frozen=True)
class Permission:
    name: str
    presets: tuple[str, ...] = ()   # of "viewer", "member", "planner", "approver", "admin"; owner gets all

@dataclass(frozen=True)
class Action:
    name: str
    decide: Callable[[AuthCheck], bool]
```

  - `retries.py` (new): `WEBHOOK_RETRIES`, moved from `service/delivery.py`, which keeps `RETRIES = WEBHOOK_RETRIES`.
  - `plugins/spec.py`: the hookspecs `unavailable(hooks)`, `api_routes()`, `job_kinds()`, `event_handlers()`,
    `permissions()`, `actions()`, `migrations()`.
  - `plugins/builtin.py` (new): `BUILTIN_PLUGINS: tuple[type, ...] = ()`.
  - `plugins/manager.py`, the `Plugins` class:
    - **Loading:** the built-ins first (each class constructed with no arguments), then the entry points, then
      `extra`. `disabled` names are skipped before import: an entry point by its own name; a built-in or `extra`
      plugin by its `OPEN_SCHEDULER_NAME`.
    - **Replacing:** an `extra` plugin with a built-in's name replaces that built-in.
    - **Names:** `OPEN_SCHEDULER_NAME` is required and checked against `NAME` and `RESERVED`. An entry point's name
      must equal its plugin's. Two plugins with one name stop startup, both named in the error. (Final review I5:
      names have no underscores, so no two plugins' table prefixes nest.)
    - **Versions:** `OPEN_SCHEDULER_VERSION`; otherwise an entry point's distribution version; for the built-ins,
      `__version__`; otherwise None.
    - **`unavailable(hooks)`** is asked only when `hooks` isn't None. A reason is logged at WARNING and the plugin is
      unregistered.
    - **Contributions:** each hook is called once through `get_hookimpls()`, keeping `plugin_name`. Names are checked
      against `<plugin>.<THING>`, the 64-character limit and uniqueness per kind of contribution. `Permission.presets`
      may hold only preset names.
    - Kept as `active: tuple[ActivePlugin, ...]` (name order), `names`, `routes: dict[str, PluginRoutes]`,
      `job_kind_declarations`, `handler_declarations`, `permission_declarations`, `action_declarations`,
      `migrations: dict[str, Path]`.
    - The core rule checks stay registered under their dotted internal names and aren't in `active`.
    - `validate_booking` is unchanged.
  - `plugins/__init__.py`: the public API (§2.2). `router`, `public_router`, `Session`, `Public` and `queue` come
    through a PEP 562 `__getattr__`, with `TYPE_CHECKING` imports for type checkers.
  - `service/__init__.py`: `Scheduler(…, disabled_plugins=())` passes `disabled` and `hooks`. `api/app.py`:
    `create_app(…, disabled_plugins=())`.

```python
@dataclass(frozen=True)
class ActivePlugin:
    name: str
    version: str | None
    builtin: bool       # an instance of one of BUILTIN_PLUGINS
    plugin: object
```

- Tests:
  - `tests/plugins/test_identity.py` (new). Startup stops, naming the plugin, for:
    - a missing, malformed or reserved name
    - two plugins with one name
    - an entry point named otherwise than its plugin
    - a name with an underscore (final review I5)
    - a contribution outside the namespace or of a bad form
    - a duplicate name within one kind
    - a job kind and a handler with one name
    - a preset that doesn't exist
  - The same file also covers:
    - a permission and an action sharing a name load
    - a switched-off entry point isn't loaded (`FakeEntryPoint.loaded` stays False)
    - switching off an `extra` plugin, and a built-in through a monkeypatched `BUILTIN_PLUGINS`
    - replacing a built-in (the replacement is active; `builtin` True only for an instance of the built-in's class)
    - versions from each source
    - `unavailable` leaves a plugin out with its reason in the log, and isn't asked without hooks
    - the core rule checks aren't listed
    - `RESERVED` holds every i18n code prefix, event kind and permission, action and job-kind prefix (read from
      their sources, so a new core namespace can't slip by)
  - `tests/plugins/test_manager.py`, `tests/service/test_bookings.py`, `tests/service/test_concurrency.py` and
    `tests/service/test_override_rules.py`: the test plugins get names; `names` lists only active plugins.

- [ ] Write the tests. Run → FAIL. Implement, run → PASS; then the whole suite, `just lint`. Save progress.

### Task 2: Plugin tables and migrations

**Files:**
- Source:
  - `storage/base.py`: `class SystemTable`, a marker mixin for a plugin table outside the tenant filter.
  - `storage/model_checks.py` (new), `check_models(active_names)`, called by `Plugins` after it collects
    contributions. It reads the mappers through `_mappers()`, which tests patch. It raises `PluginError`:
    1. for a model on `Base` whose table is neither `os_…` from `open_scheduler.storage.models` nor `osp_…`
    2. for an `osp_` model that is neither `TenantScoped` nor `SystemTable`
    3. for an active plugin's `osp_` model with a foreign key to an `os_` table that doesn't cascade on delete, or
       doesn't map `tenant_id` to the target's `tenant_id`

    Errors name the plugin whose prefix the table has, else the model's module.
  - `storage/migrate.py`:
    - `include_object` for the core's history: only `os_` tables (and their parts) in the models too. Used by the
      core env and `schema_diff`, so plugin models never show in the core's drift.
    - `plugin_config(connection, name, directory) -> Config`: `script_location` is `storage/plugin_migrations/`,
      `version_locations` the plugin's directory, and `attributes["plugin"]` the name.
    - `migrate(engine, *, plugins=(), disabled_plugins=(), load_entry_points=True)` builds a registry without hooks
      and calls `migrate_histories(engine, registry)`: the core's history to head, then each active plugin's with
      `migrations`, in name order, each in its own `migration_connection`.
    - `revisions(engine, registry) -> dict[str, tuple[str | None, str | None]]`: each history's current and head
      revision; the core's key is `open-scheduler`.
    - `downgrade_plugin(engine, registry, name, revision)`.
    - `schema_diff(engine, plugin=None)`: the core's diff, or the plugin's tables (`osp_<plugin>_` but not its
      version table) in the database and the models.
  - `storage/plugin_migrations/env.py` and `script.py.mako` (new): the version table `osp_<plugin>_alembic_version`,
    the plugin's filters, `render_as_batch` on SQLite.
  - `storage/__init__.py`: exports `Base`, `Record`, `TenantScoped`, `SystemTable`, `schema_diff`.
  - `storage/db.py`: `Database.system_session()`, a session without a tenant.
- Tests:
  - `tests/plugins/notes/` (new), the library's test plugin `notes`:
    - `__init__.py`: `class NotesPlugin`, with `OPEN_SCHEDULER_NAME = "notes"`, `OPEN_SCHEDULER_REQUIRES` and
      `migrations()`; `NOTES = NotesPlugin()`.
    - `models.py`:
      - `Note(Record, Base)`, the table `osp_notes_note`: `booking_id`, `author` String(255), `text` Text; a
        `(tenant_id, booking_id)` key to `os_booking`, `ON DELETE CASCADE`.
      - `Share(SystemTable, Base)`, the table `osp_notes_share`: `id` Uuid key, `token` String(64) unique, `text`
        Text, `created_at`.
    - `migrations/0001_notes.py`.
  - `tests/conftest.py`: the SQLite template, the PostgreSQL schema and `storage/conftest.py`'s `_restore` migrate with
    `plugins=[NOTES], load_entry_points=False`. The `db` fixture truncates the tables `inspect` finds, minus the
    `…alembic_version` ones.
  - `tests/storage/test_plugin_migrations.py` (new):
    - migrating creates notes' tables and its version table at `0001`; running it again changes nothing
    - `schema_diff(engine) == []` and `schema_diff(engine, plugin="notes") == []` with notes' models imported
    - a column dropped from `osp_notes_note` shows only in notes' diff; one dropped from a core table only in the
      core's
    - `revisions` shows both histories
    - `downgrade_plugin(…, "notes", "base")` drops notes' tables and leaves the core's; migrating again restores them
    - a switched-off plugin isn't migrated
    - a plugin whose name has an underscore stops `migrate()`
  - `tests/plugins/test_model_checks.py` (new): the three refusals, with models on a `DeclarativeBase` of the test's
    own and `_mappers` patched; a valid `Record` model and a valid `SystemTable` pass.
  - `tests/storage/test_plugin_tables.py` (new):
    - deleting a booking removes its notes, through the service
    - deleting a series' occurrences or the workspace does too
    - another tenant's session doesn't see a tenant's notes
    - `system_session()` raises `TenantNotSetError` on `Note` and reads `Share`

- [ ] Write the tests. Run → FAIL. Implement, run → PASS, the PostgreSQL storage suites included. Save progress.

### Task 3: Routes, the session's own API and `GET /v1/plugins`

**Files:**
- Source:
  - `api/plugin_routes.py` (new):
    - `class PublicRoute(APIRoute)`: no user, no tenant, no hook.
    - `router() -> APIRouter` (`route_class=SchedulerRoute`), `public_router() -> APIRouter`
      (`route_class=PublicRoute`).
    - `Public = Annotated[Scheduler, Depends(…)]`; `Session` is re-exported from `api/routing.py`.
    - `check_routes(name, routes)`: walks both routers with `fastapi.routing.iter_route_contexts`. Startup stops,
      naming the plugin and the route, when:
      - a route in `router` isn't a `SchedulerRoute`, or one in `public` isn't a `PublicRoute`
      - a router holds a WebSocket route, a `Mount` or a plain Starlette `Route`
      - an explicit `operation_id` doesn't start with `<name>_`
    - `include_plugin(v1, name, routes)`: both routers under `/plugins/<name>`, with
      `tags=[f"plugin:{name}"]` and `generate_unique_id_function=lambda route: f"{name}_{route.name}"`.
  - `api/routes/plugins.py` (new): `GET /plugins` (`list_plugins`), answering `list[PluginOut]` for any signed-in
    user.
  - `schemas.py`: `PluginOut` with `name`, `version`, `builtin`, `routes` (it serves any) and `permissions`.
  - `api/app.py`: the core's routers, then `plugins`, then each active plugin's routes in name order.
  - `api/routing.py`: `SchedulerRoute` answers 401 to a reserved user id.
  - `hooks.py`: `reserved_user_id(id: str) -> bool`.
  - `service/__init__.py`:
    - `SchedulerSession.read()` and `write(*, dry_run=False)`: the context's transactions.
    - `SchedulerSession.authorize(action, target=None, *, workspace_id=None)`: inside the current operation, or in a
      read of its own. It raises `ValueError` for an action that is neither core nor a registered plugin action.
    - `Scheduler.system_read()`: a context manager over `Database.system_session()`.
    - `Scheduler.session()` and `bootstrap_owner()` raise `ValueError` for reserved ids.
  - `service/context.py`: `allowed(…, workspace_id=None)` uses the given workspace instead of the target's.
  - `openapi.json` and `js/core/src/api/schema.ts` regenerated with `just gen-client`.
- Tests:
  - `tests/plugins/notes/routes.py` (new):
    - signed in: `GET` and `POST /bookings/{booking_id}/notes`. Reading goes through `session.bookings.get` (404,
      or 403 without `booking.view`), then `session.read()`. Adding asks `session.authorize("workspace.view",
      workspace_id=…)` (Task 6 changes it to `notes.add`), then writes in `session.write()`. Also
      `POST /notes/{note_id}/share`, which makes a `Share`.
    - public: `GET /shared/{token}`, which reads `Share` through `system_read()`.
    - `NotesPlugin.api_routes()` returns both.
  - `tests/api/test_plugin_routes.py` (new). The routes work, and:
    - 401 without a user and for `plugin:notes` and `open-scheduler`
    - 415 for a POST body that isn't JSON
    - 404 problems
    - another tenant gets 404 for the first tenant's booking and never sees its notes (the isolation checks of these
      routes)
    - the public route answers without a user and calls no hook (a counting hooks object)
    - startup refusals: a plain `APIRouter` as `router`, a WebSocket route, a router included into the plugin's that
      wasn't made with `router()`, a `SchedulerRoute` in `public`, and an `operation_id` without the prefix
    - the document tags the notes routes `plugin:notes` with ids `notes_…`
    - a switched-off notes serves nothing and isn't listed
    - `GET /v1/plugins` lists notes
  - `tests/service/test_session_api.py` (new):
    - `read()` and `write()` are tenant-filtered and roll back on error
    - `authorize` raises `Forbidden` and refuses unknown actions
    - `system_read()` refuses tenant tables
    - reserved ids raise in `session()` and `bootstrap_owner()`
  - `tests/api/test_tenant_isolation.py` and `tests/api/test_privacy_sweep.py`: `GET /v1/plugins`.
  - `tests/test_openapi.py`: the document matches.

- [ ] Write the tests. Run → FAIL. Implement, `just gen-client`, run → PASS. Save progress.

### Task 4: Plugin job kinds and the worker fixes

**Files:**
- Source:
  - `service/jobs.py`:
    - `Kind` gains `plugin: str | None = None`.
    - `queue(s, kind, payload, *, now, run_at=None)` finds kinds in `KINDS` and in the scheduler's, from the context
      `Context.write()` keeps in `s.info` (`CONTEXT_KEY`).
    - `claim(db, now, *, limit, kinds, lease=LEASE)` claims only `kinds`.
    - `fail_unknown(db, now, kinds) -> int`.
    - `run()`: a plugin's kind acts as `User(id=f"plugin:{kind.plugin}")`, and `SystemExit` fails the attempt as any
      `Exception` does. `KeyboardInterrupt` still ends the call.
    - `Running.session`: a `SchedulerSession` of the running context.
  - `service/plugin_jobs.py` (new):
    - `kinds_of(declarations) -> dict[str, Kind]`: a lane becomes `f"{plugin}:{lane}"`.
    - `queue(s, kind, payload, *, run_at=None) -> uuid.UUID`, the plugin API. It raises:
      - `ValueError` outside a `write()`, for a kind of no active plugin, or for a handler's kind
      - `TypeError` for a payload that isn't JSON
  - `plugins/manager.py`: `job_kinds: dict[str, Kind]`, built at startup (a call-time import of `service.jobs`).
  - `service/__init__.py`: `Scheduler.kinds` (`KINDS` plus the plugins'), used by `run_due_jobs`, the worker and
    `jobs.run`. `worker_running` is True only while the worker's loop hasn't ended.
  - `service/worker.py`:
    - `_work` keeps its thread on `SystemExit`.
    - Each cycle is in a `try`: an unexpected `Exception` is logged, then the loop waits `RECOVER_AFTER` (5 s) and
      goes on; a `BaseException` ends it.
    - `_maintain` also calls `fail_unknown`.
    - The `ended` property.
  - The `tests/plugins/notes` plugin gains the job kind `notes.remind`: its lane is the booking's id, and it adds a
    note "reminder".
- Tests:
  - `tests/service/test_plugin_jobs.py` (new):
    - a `notes.remind` queued in a write runs as `plugin:notes` with its payload and attempt
    - its lane is `notes:<booking id>`
    - a rolled-back write queues nothing
    - `queue()`'s refusals
    - two schedulers on one database, one with notes: the one without never claims notes' jobs, which stay queued
  - `tests/service/test_worker.py`:
    - a job raising `SystemExit` is retried and the worker keeps running jobs
    - `_claim` raising `RuntimeError` once: the loop logs it, waits (`RECOVER_AFTER` patched small) and runs the job
    - `_claim` raising `SystemExit`: the loop ends and `worker_running` is False
    - maintenance fails a `ghost.x` job due 31 days ago, keeps one due 29 days ago, and runs a known kind due 31
      days ago
  - `tests/service/test_jobs.py`: `claim` with `kinds`; `fail_unknown` for queued and running jobs.

- [ ] Write the tests. Run → FAIL. Implement, run → PASS (PostgreSQL included). Save progress.

### Task 5: Event handlers

**Files:**
- Source:
  - `schemas.py`: `is_event_pattern(pattern)`, moved from `service/webhook_rules.py`, which imports it.
  - `plugins/manager.py`: handlers' patterns checked at startup; `handlers: tuple[ActiveHandler, ...]` with `name`,
    `plugin`, `events` and `include_private`; their kinds join `job_kinds` with the handler's name as lane.
  - `service/plugin_jobs.py`:
    - `queue_handlers(s, rows, actor, now, handlers) -> int`: one job per event and matching handler. A handler gets
      an event when:
      - one of its patterns names the event type
      - it has `include_private`, or the event isn't about something private (`webhook_rules.private_subject`)
      - the actor isn't `plugin:<its plugin>`
    - `handler_runner(declaration)`: reads the event in the job's tenant, raising `GiveUp` when it's gone, and calls
      `run(Handling(event_out(row, row.data, row.changes, row.comment), running.session, running.job.attempt))`.
  - `service/events.py`: `append_pending(s, tenant_id, actor, now, handlers=())` calls `queue_handlers` after
    `queue_deliveries`.
  - `service/context.py`: `write()` passes `self.plugins.handlers`.
  - The `tests/plugins/notes` plugin gains the handler `notes.audit` on `("booking.approved", "booking.declined")`, which
    adds a note naming the actor and the comment.
- Tests:
  - `tests/service/test_event_handlers.py` (new), with notes and a recording test plugin `recorder` (handlers on `*`,
    with and without `include_private`, and one that always raises):
    - one job per event and matching handler, in the write; none on a rollback or dry run
    - patterns
    - a private booking's events only with `include_private`, complete
    - a job of `recorder` that creates a workspace through `running.session` isn't heard by `recorder`, but is by a
      second plugin
    - events reach a handler in seq order within and across writes
    - a failure retries with the same event id (the clock moved past the retry)
    - a raising handler doesn't hold up another
    - a pruned event fails the job without calling the handler
    - approving a booking makes `notes.audit` add a note
  - `tests/plugins/test_identity.py`: an unknown pattern stops startup.

- [ ] Write the tests. Run → FAIL. Implement, run → PASS (PostgreSQL included). Save progress.

### Task 6: Plugin permissions and actions

**Files:**
- Source:
  - `permissions.py`:
    - `RoleModel`, with `permissions` (core, then the plugins' by plugin name, in declaration order), `presets` (each
      preset's core permissions then the plugins' that name it; `owner` gets all) and `plugin_of`.
    - `CORE_MODEL`.
    - `decide()` first answers a check with `plugin_rule` through that rule, and never for a core action.
  - `hooks.py`: `AuthCheck.plugin_rule: Callable[[AuthCheck], bool] | None = None`.
  - `plugins/manager.py`: `role_model`, and `actions: dict[str, Action]`.
  - `service/context.py`: `allowed()` puts the plugin's rule on checks of plugin actions. With a booking, draft or
    series target, the check carries its facts, as for `booking.*`.
  - `service/roles.py`: `_permission_issues` accepts the scheduler's model; presets come from it.
  - `schemas.py`: `PermissionOut`, with `name`, `presets` and `plugin`.
  - `api/routes/roles.py`: `GET /roles/permissions` (`list_permissions`), declared before `/roles/{id}`, for any
    signed-in user.
  - `just gen-client`.
  - The `tests/plugins/notes` plugin gains the permission `notes.add` (in member, planner, approver and admin), and the
    action `notes.add`: `decide()` of `booking.view` on the same check, and the permission held. Its `POST` asks
    `session.authorize("notes.add", booking)`.
- Tests:
  - `tests/service/test_plugin_permissions.py` (new):
    - a role accepts `notes.add` only while notes is active
    - a role keeps it, inert, without notes, but writing that list back is 422
    - presets made with notes hold it in the right presets
    - `decide()` with the plugin's rule; the host's `authorize` gets the rule and the booking facts
    - a host refusing unknown actions refuses
  - `tests/api/test_plugin_routes.py`: a viewer reads notes but gets 403 adding one; a member adds one.
  - `tests/api/test_roles_api.py`: `GET /v1/roles/permissions`.
  - `tests/api/test_tenant_isolation.py` and `tests/api/test_privacy_sweep.py`: the route.

- [ ] Write the tests. Run → FAIL. Implement, `just gen-client`, run → PASS. Save progress.

### Task 7: Presets catch up

**Files:**
- Source:
  - `storage/models.py`: `Role.preset_permissions: Mapped[list[str] | None]` (JSON, nullable).
  - `storage/migrations/versions/0009_preset_permissions.py` (new): adds the column, and fills it for preset roles
    from the M3 presets, written out in the revision; downgrade drops it.
  - `service/roles.py`:
    - `_ensure_presets` asks nothing and sets `preset_permissions`.
    - `Roles.presets() -> list[PresetRoleOut]` asks `tenant.admin` once, locks the roles, creates the missing presets,
      then catches up each other preset role:
      - it adds the preset's permissions not in `preset_permissions` (None reads as the core preset) and not already
        held
      - it moves `preset_permissions` to the preset's list
      - it records `role.updated` when it added any
    - `bootstrap_owner` uses the scheduler's model; with `reset_role`, it also moves the owner role's
      `preset_permissions`.
  - `schemas.py`: `PresetRoleOut(RoleOut)` with `created: bool` and `gained: list[str]`.
  - `api/routes/roles.py`: the answer; `just gen-client`.
- Tests:
  - `tests/storage/test_upgrade_0009.py` (new): from 0008 with preset roles (one trimmed) and a custom role.
  - `tests/service/test_presets_catch_up.py` (new):
    - a tenant made without notes catches up, the answer listing the gains, with one `role.updated` per changed role
    - a permission removed before or after a catch-up stays off
    - custom roles are untouched
    - a second call gains nothing and appends nothing
    - a tenant admin without `notes.add` and without `booking.view_private` may call it, a non-admin gets 403, and
      that admin still can't assign Member (`role.assign`)
    - bootstrap gives a new owner `notes.add`, lists it in `missing` on an old tenant, and gives it back with
      `reset_role`
  - `tests/service/test_roles_pg.py`: two catch-ups at once add each permission once.
  - `tests/service/test_roles.py`: the M3 test that pinned `role.write` per preset now pins `tenant.admin` once.
  - `tests/api/test_event_routes.py`: presets' events.

- [ ] Write the tests. Run → FAIL. Implement, `just gen-client`, run → PASS (PostgreSQL included). Save progress.

### Task 8: Commands load plugins

**Files:**
- Source: `cli.py`.
  - Every command that opens the database (`db upgrade`, `db downgrade`, `roles bootstrap`, `events prune`, `worker`)
    takes `--plugin MODULE:ATTRIBUTE` (repeatable) and `--disable NAME` (repeatable). The fallbacks are
    `OPEN_SCHEDULER_PLUGINS` and `OPEN_SCHEDULER_DISABLED_PLUGINS`.
  - A `--plugin` value that can't be loaded is a usage error naming it. A `PluginError` prints `error: …` and exits 1.
  - The command builds one registry and gives it to `migrate_histories`, `revisions` and `Scheduler`.
  - `db upgrade` reports each history: `database is up to date (open-scheduler 0009, notes 0001)`.
  - `db downgrade --plugin NAME REVISION`. In this command a `--plugin` value without a colon names the history to
    downgrade (exactly one); values with one load plugins, as elsewhere. It refuses the core's history and names
    that aren't active.
  - The up-to-date check names every history that isn't at its head, and says to run `db upgrade` with the same
    plugins.
- Tests: `tests/test_cli.py`:
  - `db upgrade --plugin tests.plugins.notes:NOTES` creates notes' tables, and reports so
  - the same through `OPEN_SCHEDULER_PLUGINS`, and `--disable notes`
  - `db downgrade --plugin tests.plugins.notes:NOTES --plugin notes base`
  - the up-to-date check names `notes` when it's behind
  - `roles bootstrap --plugin …` gives the owner `notes.add`
  - `worker --plugin …` runs a `notes.remind` job, following the existing worker tests' pattern
  - usage errors

- [ ] Write the tests. Run → FAIL. Implement, run → PASS. Save progress.

### Task 9: The demo plugin, the guide and the roadmap

**Files:**
- Source:
  - `examples/fastapi/src/demo_host/plugin.py` (new): `DemoPlugin`, with `OPEN_SCHEDULER_NAME = "demo"`, a version
    range and `OPEN_SCHEDULER_VERSION = "0.1.0"`; `plugin = DemoPlugin()`. It adds:
    - `Comment(Record, Base)` on `osp_demo_comment`, with a cascading key to the booking
    - `GET` and `POST /bookings/{booking_id}/comments`
    - the permission `demo.comment` (member, planner, approver, admin)
    - the action `demo.comment`: may view the booking, and holds the permission
    - the handler `demo.decisions` on `booking.approved` and `booking.declined`, which adds the comment
      "<actor> approved this booking" (or "declined"), with the decision's comment after a colon when there is one
  - `examples/fastapi/src/demo_host/plugin_migrations/0001_comments.py` (new).
  - `app.py`: `create_app(…, plugins=[plugin])`; `main` migrates with it.
  - `seed.py`: `Scheduler(…, plugins=[plugin])` and `migrate(…, plugins=[plugin])`. Its `presets()` call now also
    catches up.
  - `examples/fastapi/README.md`: the plugin, and `uv run open-scheduler worker --plugin demo_host.plugin:plugin`.
- Tests: `examples/fastapi/tests/test_plugin.py` (new); `conftest.py` migrates with the plugin. Done-when 1 to 4:
  1. `GET /scheduler/v1/plugins` lists `demo`. Bob comments on a microscope booking in Lab equipment. Dana reads the
     comments, and gets 403 adding one.
  2. A tenant seeded before the plugin gets `demo.comment` on Member from `POST /v1/roles/presets`; a permission
     removed from Approver stays off.
  3. Deleting the booking deletes its comments. Alice approves Bob's vacation, `run_due_jobs()` runs, and the comment
     is there.
  4. `open-scheduler db upgrade --plugin demo_host.plugin:plugin` creates the table at `0001`.
     `open-scheduler worker --plugin demo_host.plugin:plugin` in a subprocess runs the handler's job for an approval,
     then stops on SIGTERM with exit code 0.
- Docs:
  - `docs/getting-started.md`, "13. Plugins" (part A). Runnable examples cover: a plugin with a permission, an action,
    a route and a handler, served by `create_app` and called with the test client, as section 2 does; and its
    handler run by `run_due_jobs()`. The text covers:
    - names
    - switching off and replacing plugins
    - `unavailable`
    - tables and migrations (the demo plugin's files, linked)
    - cascading keys, and foreign keys on a host's own SQLite engine
    - the commands' flags, and every process running the same plugins
    - removing a plugin (`db downgrade --plugin <name> base` first)
    - two plugins can feed each other
    - install only trusted plugins
    - experimental during 0.x
  - `tests/test_docs.py`: the example count, and the phrases the spec asks for.
  - `docs/roadmap.md`: M4 part A done.
- [ ] Write `test_plugin.py`. Run → FAIL. Implement, run → PASS.
- [ ] The guide's tests; `just lint`; `just test`; the PostgreSQL suites (15 and 19); `just e2e` (the demo still
  works with the plugin); `just gen-client` leaves no diff. Save progress.
