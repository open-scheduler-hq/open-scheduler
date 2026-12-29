# M4: Plugins and data out

> **Status:** spec (2026-12-03), under the owner's go-ahead for the whole roadmap. Part of the
> [v1 roadmap](../roadmap.md). It builds on [M1](2026-12-02-m1-walking-skeleton.md), [M2](2026-12-02-m2-rules-engine.md)
> and [M3](2026-12-03-m3-permissions-events.md) and doesn't repeat them; the overall design is in
> [`CLAUDE.md`](../../CLAUDE.md).

## 1. Goal and scope

M4 makes Open Scheduler extensible the way `CLAUDE.md` §4.5 promises. A plugin can add API routes, background jobs,
reactions to domain events, permissions, tables, field types, rule kinds, text in English and German, pieces of the
timeline's UI, and workspace templates. The built-in CSV export and calendar feeds are plugins on the same hooks: they
prove the hooks carry real features. The template format and its loader turn one document into a ready workspace, and a
workspace back into a document.

### 1.1 In scope

- **Plugin identity:** every plugin has a name, which namespaces everything it adds, and a version. `GET /v1/plugins`
  lists the active plugins. A host can switch off any plugin by name, built-in ones included, or replace a built-in one.
- **Routes:** a plugin's routes are served under `/v1/plugins/<name>/`. They require a signed-in user unless the plugin
  marks them public.
- **Jobs and events:** plugins add job kinds and event handlers (the roadmap's `on_event`). The worker runs a handler
  for each matching event, as a job. This part also fixes the worker issues deferred from M3 part D (M1, M2, M9).
- **Permissions and actions:** plugins add permissions to the role model, and actions with their own rule in
  `decide()`. Preset roles pick up plugin permissions.
- **Plugin tables:** a plugin can have tables with its own migration history.
- **Field types and rule kinds** from plugins, inside the existing `field_defs` and `rules` lists.
- **Messages:** plugins bring English and German text for their codes. The library renders its own few server-side
  strings from message files.
- **The TypeScript UI registry:** plugins add messages, text on bars, tooltip lines, booking menu items and toolbar
  buttons. `<os-timeline>` gets a toolbar.
- **Data out**, as built-in plugins:
  - **CSV export** of bookings, resources and quota balances
  - **calendar feeds** (ICS) at secret URLs, with their UI
- **Templates:**
  - the format, and a loader that applies a template in one write, with a dry run
  - template packs as plugins
  - exporting a workspace as a template

### 1.2 Out of scope

| Not in M4 | Comes in |
|---|---|
| Notification channels, who gets notified, notification preferences | M7, with email (§19) |
| Field editors in the UI registry | M5, with `<os-booking-form>`, the first UI that edits fields |
| Settings panels in the UI registry | M7, with the admin screens |
| Loading a plugin's UI module from the server | M7 (the app shell) |
| Event kinds defined by plugins; events for changes to plugin tables | later |
| Calendar sync, AI tools | later; M9 |
| The real template packs (vacation, equipment, staffing) | M8 |
| Rate limits on calendar feeds | later |

### 1.3 Five parts

M4 ships in five parts, in this order. Each part has its own plan, its own review of the whole change and its own merge
into `main`.

| Part | Delivers |
|---|---|
| **A: the plugin platform** | names, the plugin API, switching off and replacing plugins, `GET /v1/plugins` (§2); routes (§3); job kinds, event handlers and the worker fixes (§4); permissions and actions (§5); plugin tables (§6) |
| **B: field types and rule kinds** | plugin field types (§7); plugin rule kinds (§8); messages on the server and in `GET /v1/plugins` (§9.1–9.2) |
| **C: the UI registry** | the registry in `@open-scheduler/core` and its use in `<os-timeline>`, with a toolbar (§9.3, §10) |
| **D: data out** | CSV export (§11); calendar feeds and the `get_user` hook (§12); their toolbar buttons |
| **E: templates** | the format, the loader, template packs, applying and exporting (§13) |

### 1.4 Done when

The demo host registers a small example plugin, `demo` (§15), so each part shows in the browser.

Part A:

1. `GET /v1/plugins` lists `demo` with what it adds. Bob comments on a microscope booking in Lab equipment through
   the plugin's route. Dana, a viewer there, reads the comments but gets 403 when adding one, because `demo.comment`
   joins the `member` preset and not `viewer`.
2. A tenant whose preset roles predate the plugin gets `demo.comment` on its Member role from `POST /v1/roles/presets`.
   A permission an admin took off a preset role stays off.
3. Deleting a booking deletes its comments, through a foreign key that cascades. When Alice approves Bob's vacation,
   the plugin's event handler, run by the worker, adds a comment to it saying so.
4. `open-scheduler db upgrade` creates the plugin's table in its own history. `open-scheduler worker --plugin
   demo_host.plugin:plugin` runs the plugin's jobs in a process of its own. In the tests, a job that calls `sys.exit()`
   fails that attempt and the worker keeps running.

Part B:

5. The Projects workspace's Allocation type has a `ticket` field of the plugin type `demo.ticket`. `OPS-12` saves;
   `12` answers 422 with the plugin's code at `fields.ticket`.
6. The On-call type has a `demo.weekdays` rule (Saturday and Sunday). Dragging a shift onto a Tuesday snaps back with
   the plugin's code. With `override_rules`, Alice saves it anyway and gets the warning marked `overridden`.

Part C:

7. The snap-back reads "On-call shifts only on Saturday and Sunday", in English or German. That text comes from the
   plugin's messages in `GET /v1/plugins`, with no UI module loaded.
8. With the demo's UI plugin registered, Allocation bars show the ticket under the name, and the booking menu has
   "Comments…", which lists and adds comments. Without it, the timeline looks as before M4.

Part D:

9. The timeline's toolbar has "Export CSV" and "Subscribe". The CSV of the visible range has one row per booking and
   resource the user may see, custom fields as columns. Chris's export of Vacation leaves out Bob's sick leave.
10. Bob subscribes and gets a URL, once. Fetching it returns a valid calendar with his bookings as "Busy". With details
    on, it shows the type names. After a rotation the old URL is 404. Alice, a tenant admin, can delete Bob's feed.

Part E:

11. The guide lists templates and applies the demo's "Meeting rooms" template with a parameter: first as a dry run,
    then for real. The new workspace's timeline shows the template's sample bookings.
12. Exporting Vacation and applying the export in the same tenant gives a workspace with the same booking types, rules,
    quotas, tree and people, without a second Person resource type.

Every part: all tests and CI checks pass, on SQLite and PostgreSQL.

## 2. Plugins (part A)

### 2.1 What a plugin is

A plugin is a module or an object with these attributes and any of the hooks in §2.5:

| Attribute | Meaning |
|---|---|
| `OPEN_SCHEDULER_NAME` | **new, required:** the plugin's name, `[a-z][a-z0-9]{1,31}`, without underscores, so that `osp_<name>_` starts one plugin's tables only and `<name>_` its operation ids; an installed plugin's entry point has the same name |
| `OPEN_SCHEDULER_REQUIRES` | the core versions it supports, as in M1 (`">=0.1,<0.2"`) |
| `OPEN_SCHEDULER_VERSION` | optional; for an installed plugin, the version of its distribution is the default |

- Plugins come from three places:
  1. the built-in plugins `csv` and `ics`
  2. installed packages, through the `open_scheduler.plugins` entry-point group (as in M1)
  3. `plugins=` on `create_app()` and `Scheduler()`
- **A name is a namespace.** Everything a plugin adds is named `<name>.<thing>`: its permissions, actions, job kinds,
  event handlers, field types, rule kinds, templates and message keys. Its tables are named `osp_<name>_<table>`. Its
  routes are under `/v1/plugins/<name>/`.
- **Reserved names:** a name can't be one of the core's namespaces, the prefixes of its permissions, actions, event
  kinds and error codes (`booking`, `workspace`, `field`, `time`, …). The list is `open_scheduler.plugins.RESERVED`.
- **Two plugins with one name stop startup** with a clear error, like an incompatible plugin (M1 §4.8). The one
  exception is replacing a built-in plugin (§2.3).
- Every contribution is checked once, at startup: its namespace, its name's form, and that names are unique among
  contributions of the same kind (a permission and an action may share a name; a plugin's job kinds and event handlers
  share one set of names, §4.2). Any problem stops startup and names the plugin.
- Hooks are called once at startup and their results kept, except `validate_booking`, which runs on every check
  (M1).
- The core's own rule checks (capacity, type rules, blocked periods, quotas) still run through `validate_booking`. They
  aren't plugins in this sense: they have no name to switch off, and `GET /v1/plugins` doesn't list them.

### 2.2 The plugin API

`open_scheduler.plugins` is the public face of plugins: `hookimpl`, the declaration classes in this spec
(`PluginRoutes`, `JobKind`, `EventHandler`, `Permission`, `Action`, `CustomFieldType`, `RuleKind`, `Template`), the
route helpers and dependencies (§3), `queue()` (§4.1), `Retry`, `GiveUp`, `SystemTable` (§6) and `RESERVED`. Plugins
should import only from there, from `open_scheduler.errors`, `open_scheduler.schemas` and `open_scheduler.hooks`, and
from the service API that `SchedulerSession` gives them. Like the hooks, this API is experimental during 0.x.

### 2.3 Switching plugins off and replacing them

- `create_app(..., disabled_plugins=("ics",))` and the same keyword on `Scheduler()` switch plugins off by name,
  built-in ones included. An installed plugin is matched by its entry point's name, so a switched-off one isn't even
  imported and a broken one can't stop startup. When it is imported, its `OPEN_SCHEDULER_NAME` must equal that name.
- A plugin passed in `plugins=` with a built-in plugin's name replaces it. That's how a host changes a built-in plugin's
  settings: the built-ins are classes (`CsvPlugin`, `IcsPlugin`) whose constructors take them (§11.5, §12.7).
- Every command that opens the database (`worker`, `db upgrade`, `roles bootstrap`, `events prune`) loads the built-in
  and installed plugins, and takes `--plugin module:attribute` (repeatable) and `--disable <name>`, with
  `OPEN_SCHEDULER_PLUGINS` and `OPEN_SCHEDULER_DISABLED_PLUGINS` as comma-separated fallbacks. So a separate worker, a
  migration step and the first owner see the same plugins as the API. Every process of a deployment must run the same
  plugins: a process without a plugin doesn't queue its handlers' jobs (§4.2).
- **A plugin can leave itself out.** Its `unavailable(hooks)` hook returns the reason it can't run with the host's
  hooks, or None. The library logs the reason and starts without the plugin, as if it were switched off. The `ics`
  plugin leaves itself out on a host without `get_user` (§12.6).

### 2.4 `GET /v1/plugins`

Lists the active plugins for any signed-in user, so a UI can tell which features the server has:

```json
[
  {
    "name": "demo",
    "version": "0.1.0",
    "builtin": false,
    "routes": true,
    "permissions": ["demo.comment"],
    "field_types": ["demo.ticket"],
    "rule_kinds": ["demo.weekdays"],
    "templates": ["demo.meeting_rooms"],
    "messages": {"demo.weekdays.outside": "On-call shifts only on {days}"}
  }
]
```

`?locale=de` picks the language of `messages` (§9.2), English by default and as the fallback. Job kinds and event
handlers aren't listed: only the server needs them.

### 2.5 Hooks

| Hook | Returns | Part |
|---|---|---|
| `validate_booking(check)` | findings, as in M1 | (M1) |
| `unavailable(hooks)` | the reason the plugin can't run with these hooks, or None | A |
| `api_routes()` | `PluginRoutes` | A |
| `job_kinds()` | `list[JobKind]` | A |
| `event_handlers()` | `list[EventHandler]` | A |
| `permissions()` | `list[Permission]` | A |
| `actions()` | `list[Action]` | A |
| `migrations()` | the `Path` of the plugin's migration revisions | A |
| `field_types()` | `list[CustomFieldType]` | B |
| `rule_kinds()` | `list[RuleKind]` | B |
| `messages()` | `{locale: {key: ICU text}}` | B |
| `templates()` | `list[Template]` | E |

## 3. Routes (part A)

- `api_routes()` returns `PluginRoutes(router=..., public=...)`, two FastAPI routers. Either may be None. The library
  serves both under `/v1/plugins/<name>/`, after the core's routes.
- **`router`** is made with `open_scheduler.plugins.router()`. Its routes are signed in like the core's: 401 without a
  user, JSON bodies only, the problem format for errors. Its handlers take `Session` (the request's
  `SchedulerSession`). A route in `router` made some other way stops startup, so a plugin can't leave a route open by
  mistake.
- **`public`** is made with `open_scheduler.plugins.public_router()`. Its routes get no user and no tenant, and call no
  host hook. The plugin works out what is asked from the request itself (a calendar feed: its secret, §12). Their
  handlers take `Public`, which gives the scheduler.
- Through the session, a handler:
  - calls the services (`session.bookings.list(...)`, …), which check permissions as always
  - asks `session.authorize(action, target, workspace_id=...)`, which raises 403 like the services
  - reads and writes its own tables with `session.read()` and `session.write()`, which give a SQLAlchemy session with
    the tenant filter, in a transaction (a write takes the same locks as the core's writes)
  - calls the services before or after a `session.write()`, not inside it: each service call is a transaction of its
    own, so a write can't start inside another operation in the thread, nor a read inside a write (`RuntimeError`);
    `session.authorize` and `queue()` join the write
  - queues its jobs inside a write (§4.1)
- Errors are the core's: a plugin raises the `SchedulerError` subclasses in `open_scheduler.errors` (`NotFound`,
  `Forbidden`, `ValidationFailed`, `Conflict`, …) with its own codes in its namespace.
- **OpenAPI:** plugin routes are in the app's document under the tag `plugin:<name>`, and their operation ids start with
  `<name>_`. The published `openapi.json` holds the built-in plugins' routes, since they're on by default, and no other
  plugin's.
- `scheduler.system_read()` opens a session with no tenant. Statements on tenant tables raise in it (M1 §4.4), so it
  reads only tables without a tenant filter, such as a plugin's own index of secrets (§12.3).

## 4. Jobs and event handlers (part A)

### 4.1 Plugin job kinds

- `job_kinds()` returns `JobKind(name, run, retries=(), jitter=0.0, lane=None)`, the M3 `Kind` with a name
  `<plugin>.<kind>`. A lane the `lane` function names is prefixed with `<plugin>:`, so it never meets the core's lanes
  (`webhook:<id>`) or another plugin's.
- Kinds belong to the scheduler that has the plugin, not to the process: two schedulers in one process, with different
  plugins, each know and run their own kinds.
- A plugin queues a job with `queue(s, kind, payload, run_at=None)`, where `s` is the session of a `session.write()`.
  The job is queued in that transaction, so a rolled-back write queues nothing (M3 §7.1).
- `run(running)` gets `running.job` (id, tenant, kind, payload, attempt) and `running.session`: a `SchedulerSession` of
  the job's tenant, acting as `plugin:<name>` without the host's hooks. It may read and do everything in that tenant,
  and its writes record the actor `plugin:<name>` on their events.
- Raising `Retry` or anything else fails the attempt and retries on the kind's schedule; `GiveUp` fails the job at
  once (M3).

### 4.2 Event handlers

- `event_handlers()` returns `EventHandler(name, run, events=("*",), include_private=False, retries=WEBHOOK_RETRIES,
  jitter=0.1)`:
  - `name`: `<plugin>.<handler>`, a job kind of its own, so a plugin's handlers and job kinds can't share a name
  - `events`: patterns as webhooks take them (`*`, `booking.*`, `booking.approved`), checked at startup against the
    core's event kinds
  - `include_private`: whether the handler hears events of private bookings and of quotas that count a private type,
    as for webhooks (M3 §7.3). It only decides which events reach the handler: an event that reaches it is complete,
    with nothing removed
  - `retries`: by default the webhooks' schedule
- **Queued in the write.** The write that appends events queues one job per event and matching handler, in the same
  transaction, as webhook deliveries are queued (M3 §7.3).
- **Lanes:** a handler's jobs share a lane, so a tenant's events reach a handler one at a time, in about the order
  they were written. An attempt that fails runs again after the events due before it, so a handler can get events out
  of order (as webhooks can). `event.seq` gives the log's order.
- **At least once.** A handler may get an event twice (a lease ran out), so it should be idempotent. The event's `id`
  is stable.
- The job reads the event from the log when it runs. An event pruned in the meantime fails the job without running it.
- `run(handling)` gets `handling.event` (the `EventOut`, complete: a handler is server code the host installed),
  `handling.session` (as for jobs, acting as `plugin:<name>`) and `handling.attempt`.
- **A plugin doesn't hear its own writes:** its handlers aren't queued for events whose actor is `plugin:<name>`. That
  stops the simplest loop. Two plugins can still feed each other; the guide warns about it.
- **Nobody else can write as a plugin.** User ids that start with `plugin:`, and the system user's id `open-scheduler`,
  are reserved. A host user with one is refused: the API answers 401, and `Scheduler.session()` raises `ValueError`.
  Otherwise a user with the id `plugin:audit` could write without the `audit` plugin's handlers hearing it.

### 4.3 The worker

The fixes deferred from M3 part D, which matter now that plugins add job kinds:

- **A worker claims only kinds it knows** (M3 minor M2). A job of a kind that no running process knows waits, and a
  rolling deploy or an API process without the plugin no longer fails it. The daily prune marks `failed` a job that has
  been due for more than 30 days without being claimed: no worker knows its kind.
- **Anything a job raises fails the attempt**, any `BaseException` included (`SystemExit`, M3 minor M1; asyncio's
  `CancelledError`). The pool thread keeps running. Only Ctrl+C on the main thread ends `run_due_jobs`.
- **The claiming loop survives an error** in one cycle: it logs it, waits 5 s and goes on (M3 minor M9).
  `worker_running` is true only while that loop runs.

## 5. Permissions and actions (part A)

### 5.1 Plugin permissions

- `permissions()` returns `Permission(name, presets=())`: a name `<plugin>.<permission>`, and the presets that include
  it. `owner` includes every plugin permission, as it includes every core one.
- Roles accept the core's permissions and the active plugins'. A role that holds a permission of a plugin that is no
  longer active keeps it, inert; writing a role still refuses unknown names (M3 §3.6).
- `GET /v1/roles/permissions` lists every permission the role model accepts, core and plugin, with the presets that
  include it.

### 5.2 Presets catch up

Preset roles are data (M3 §3.2): a plugin installed later can't change roles that exist. So:

- Each preset role stores `preset_permissions`: its preset's permissions when the role was created or last caught up.
  Migration 0009 adds the column and fills it from the core presets.
- `POST /v1/roles/presets` still creates the missing presets (with plugin permissions). It also catches up the existing
  preset roles: each gets the permissions its preset gained since `preset_permissions`, and `preset_permissions` moves
  to the preset's current list. A permission an admin took off a preset role is in `preset_permissions` already, so it
  never comes back.
- **Who may:** `POST /v1/roles/presets` needs `tenant.admin`, tenant-wide, and nothing more. Creating presets and
  catching them up don't ask `role.write` with every permission of the role (M3 §3.3): no one could ever hold a new
  plugin permission otherwise, since no role has it yet. The caller chooses nothing: what each preset gains comes from
  the core and the installed plugins. It never removes a permission and never touches a custom role. Assigning a role
  still needs every permission of it (`role.assign`).
- Each role it changes appends a `role.updated` event. The answer lists every preset role with the permissions it
  gained.
- Nothing catches up by itself: adding permissions to existing roles is an admin's decision.
- `open-scheduler roles bootstrap` loads the plugins (§2.3), so a tenant's first owner gets the plugin permissions, and
  `--reset-owner-role` resets the owner role to every permission, the plugins' included.

### 5.3 Plugin actions

- `actions()` returns `Action(name, decide)`: a name `<plugin>.<action>`, and the plugin's rule, a function of the
  `AuthCheck`.
- Plugin code asks with `session.authorize("demo.comment", target, workspace_id=...)`. The host's `authorize` hook gets
  the check as for core actions, with the user's permissions in that workspace. When the target is a booking (a
  `BookingOut` or a `BookingDraft`), the check carries the booking's facts, as `booking.*` actions do (M3 §3.1).
- `permissions.decide(check)` answers a plugin action with the plugin's rule, so hosts that use `decide()` need no
  change. The service puts the rule on the check (`AuthCheck.plugin_rule`). A host with its own `authorize` must answer
  plugin actions itself; refusing actions it doesn't know stays safe.

## 6. Plugin tables (part A)

- A plugin's models subclass the library's base (`open_scheduler.storage.Base`) with the `Record` mixin, so the
  automatic tenant filter covers them (M1 §4.4). Its table names start with `osp_<name>_`.
- **A table without the tenant filter** must say so: its model also takes the `SystemTable` mixin, and plugin code
  reads it only through `scheduler.system_read()` (§3). An `osp_<name>_` model that is neither tenant-scoped nor a
  `SystemTable` stops startup, so a plugin can't lose the filter by forgetting a mixin. So does a table on the base
  without a model (a plain `Table`), which the filter, covering models, would miss.
- **References to the core's rows:** a plugin table may have a foreign key to a core table only if it cascades on delete
  (`ON DELETE CASCADE`), with the tenant in the key as the core's own keys have it. The database then deletes the
  plugin's rows with the core's row, also when a workspace's deletion removes its bookings. A plain foreign key would
  make the core's deletes fail. Without a foreign key, the plugin cleans up through handlers, and must hear both the
  record's `deleted` event and `workspace.deleted`, since deleting a workspace appends only its own event (M3 §5.2).
- `migrations()` returns the directory of the plugin's revision files. The library supplies the Alembic environment.
  Each plugin has its own history, in the version table `osp_<name>_alembic_version`.
- Each history sees only its own tables, in the database and in the models: the core's ignores `osp_` tables, and a
  plugin's ignores every table but its own. The core's drift test keeps passing when plugin models are imported, and a
  test helper checks a plugin's models against its revisions in the same way.
- `open-scheduler db upgrade`, and `migrate(engine)`, apply the core's history, then each active plugin's, in name
  order. By default that's the built-in and installed plugins, as for `create_app()`; `migrate()` takes the same
  `plugins` and `disabled_plugins` arguments. The CLI's check that the database is up to date covers the plugins'
  histories too.
- **Removing a plugin** leaves its tables. `open-scheduler db downgrade --plugin <name> base` drops them while the
  plugin is still installed. The guide says to do that before uninstalling.

## 7. Field types (part B)

- `field_types()` returns `CustomFieldType(name, check, settings=None)`:
  - `name`: `<plugin>.<type>`
  - `settings`: an optional Pydantic model for the type's own settings
  - `check(value, settings)` returns None, or `(code, params)`: an error code in the plugin's namespace (or a core
    `field.*` code) and values for its message
- `FieldDef.type` takes a core type or an active plugin's. A field definition gains `settings` (a JSON object of at
  most 4 KiB), checked against the type's model, and refused for types that take none (`value.invalid`, reason
  `settings_not_allowed`). An unknown type is 422 `field.unknown_type` at `field_defs.<i>.type`.
- Values are checked by the type's `check`, after the core's checks for unknown keys and required values (M1 §2.3) and
  its cap: a value of a plugin's type is JSON of at most 16 KiB, as metadata is (`value.invalid` with `max_bytes`, or
  reason `not_json`), so a type's check needn't guard the database. A value is stored as given.
- **A type that is no longer active** (or whose model now refuses a field's stored settings): its fields keep their
  definitions and their values, and responses show them. A write keeps such a field's stored value, as for fields the
  user can't see (M3 §4.3), whether the request leaves it out or sends it unchanged. Sending a different value is 422
  `field.type_unavailable` at `fields.<key>`. The field's `required` isn't enforced, and the other fields stay writable.
- In OpenAPI, `FieldDef.type` becomes a string with the core types in its description, so TypeScript's `FieldType` is
  `string`.
- The engine stays plain Python: `validate_field_defs()` and `validate_values()` take the registered types as an
  argument.

## 8. Rule kinds (part B)

- `rule_kinds()` returns `RuleKind(name, params, check)`:
  - `name`: `<plugin>.<kind>`
  - `params`: a Pydantic model of the rule's settings
  - `check(rule_check)` returns violations as the built-in kinds do (M2 §4): a code, values, and a path
- A booking type's `rules` take plugin rules next to the core's, with the kind `plugin`:

  ```json
  {"kind": "plugin", "name": "demo.weekdays", "on_violation": "reject", "params": {"days": ["sat", "sun"]}}
  ```

  `params` is checked against the kind's model (422, paths `rules.<i>.params.<param>`) and stored as the model gives
  them, by alias, if the model takes that form back, else as sent. An unknown name is 422 `rule.unknown_kind` at
  `rules.<i>.name`.
- `rule_check` holds the `BookingCheck` (M1 §8.2) and the rule's parsed `params`, whether it rejects, and its index in
  the list.
- Plugin kinds run with the type's other rules, in list order, inside the built-in rules check: after the capacity
  check, before blocked periods and quotas. Their findings are `kind="rule"` and `overridable`, like the built-in kinds
  (M3 §3.7). They run for dry runs and for each occurrence of a series, as the built-in kinds do.
- **A kind that is no longer active** (or whose model now refuses a rule's stored params) gives `rule.unavailable`,
  which rejects or warns as the rule's `on_violation` says, and which `override_rules` can override. A removed plugin
  never switches a rule off without anyone noticing, as M1 decided for incompatible plugins.
- Codes from plugin kinds are in the plugin's namespace, or are core `booking.*` codes the kind reuses.
- In OpenAPI, `RuleIn` gains `PluginRuleIn` (`kind: "plugin"`, `name`, `on_violation`, `params`), so the union keeps
  its `kind` discriminator and TypeScript still narrows on it. Responses give a plugin rule's `params` as stored and
  never check them, so a type whose plugin is gone still reads.

## 9. Messages

### 9.1 On the server (part B)

- The library's own server-side text lives in `open_scheduler/i18n/en.json` and `de.json`: CSV headers and status
  names, and the feeds' "Busy". A test keeps the two files' keys equal.
- On the server, messages use `{name}` placeholders only. ICU's plural and select forms are for the UI.

### 9.2 In `GET /v1/plugins` (part B)

- `messages()` returns a plugin's texts by locale: `{"en": {...}, "de": {...}}`, keys in its namespace, ICU text.
- `GET /v1/plugins?locale=` returns each plugin's messages for that locale, falling back key by key to English.
- So a UI translates a plugin's error codes and labels without loading any of the plugin's code. That covers a snap-back
  caused by a plugin rule.

### 9.3 In the UI (part C)

- The translator in `@open-scheduler/core` takes extra messages: the server plugins' (from `GET /v1/plugins`), then the
  registry's (§10). A key in the registry wins, so a host can reword a plugin's text.
- The languages stay English and German. Bryntum's own UI text still uses its built-in locales.

## 10. The UI registry (part C)

### 10.1 The registry

- `@open-scheduler/core` exports `createRegistry()`, a `Registry` type and `defaultRegistry`. A UI plugin is an object
  `{name, register(registry)}`, added with `registry.use(plugin)`.
- Contributions go to named points. `registry.add(point, contribution)` returns a function that removes it.
  Registering the same `id` at a point again replaces it. `registry.subscribe(callback)` tells components that the
  registry changed.
- Every contribution has an `id`, the `plugin` that added it, and optionally `requires`: a server plugin's name. It
  shows only when `GET /v1/plugins` lists that plugin.
- New points can be added later without changing these.

### 10.2 The points in M4

| Point | Contribution | In `<os-timeline>` |
|---|---|---|
| `messages` | `{locale, entries}` | merged into the translator (§9.3) |
| `barText` | `render(ctx) → string \| null` | a second line on each bar; the first contribution that returns text wins |
| `tooltipLines` | `render(ctx) → [label, value][]` | lines added to the booking tooltip |
| `bookingActions` | `label`, `visible(ctx)`, `run(ctx)` | items in the booking menu, after the core's |
| `toolbarActions` | `label`, `visible(ctx)`, `run(ctx)` | buttons in the toolbar |

- `ctx` holds what the contribution needs: the booking and its type (for booking points), the workspace, the visible
  range, the API client, the translator, `toast(message)`, `dialog(...)` and `reload()`.
- **Text, not HTML:** bar text and tooltip lines are plain text, escaped by `<os-timeline>`. A plugin can't put markup
  into the timeline through these points.
- `label` is a message key, so the text follows the locale.
- A contribution that throws is skipped, logged once to the console, and doesn't break the timeline.

### 10.3 `<os-timeline>`

- A `registry` property (default `defaultRegistry`). The element re-renders when the registry changes.
- On load, and again when its locale changes, the element reads `GET /v1/plugins?locale=` for the server plugins'
  names and messages. A server without that route (404) has no plugins.
- **The toolbar:** a row above the timeline, our own markup and not Bryntum's, holding the visible toolbar actions. It
  isn't shown when there are none, so a page without plugins looks as before.
- `dialog({title, body, actions})` opens a modal `<dialog>` in the element's shadow root. The built-in UI plugins use
  it, and so can others.
- The built-in UI plugins (`csvUi`, `icsUi`, part D) ship in `@open-scheduler/elements` and are on `defaultRegistry`;
  `requires` hides them when the server lacks the plugin.

## 11. CSV export (part D)

### 11.1 Routes

The built-in plugin `csv` serves, signed in:

| Route | Rows |
|---|---|
| `GET /v1/plugins/csv/bookings?workspace_id&from&to` | one per booking and resource |
| `POST /v1/plugins/csv/bookings?workspace_id&from&to` | the same, of the resources its body names (added 2026-12-29) |
| `GET /v1/plugins/csv/resources?workspace_id` | one per resource in the workspace's tree; without `workspace_id`, every resource of the tenant |
| `GET /v1/plugins/csv/balances?quota_id&date` | one per quota subject, as `GET /v1/quotas/{id}/balances` gives them (its `date` and `subject` too); since 2026-12-30, "Used" under the titles is without what is only requested, as in the app's table; `used` under the keys holds both |

- The bookings route also takes `status` (repeatable), `booking_type_id` and `resource_id` (repeatable) to filter. The
  window rules are the list API's: both ends with offsets, at most 400 days (M1 §5.4).
- The `POST` takes the resources as `{"resource_ids": [...]}`, 1 to 10,000, beside the same query: more ids than a proxy
  lets an address hold (at 8 KB, some 160). It changes nothing; still, a read-only API token has the `GET` only.
- Common options:
  - `locale` (`en`, `de`)
  - `headers=labels` (the default: column titles in the locale) or `headers=keys` (stable keys, for programs)
  - `delimiter=comma` (the default) or `semicolon`, which German spreadsheets expect
  - `decimal=point` or `comma`; by default `comma` with `delimiter=semicolon`, else `point`, so German spreadsheets read
    `7,5` hours as a number and not as a date
  - `guard` (§11.2): on by default with `headers=labels`, off with `headers=keys`
  - `time_zone`: the zone for times; by default the workspace's
- **Who sees what:** the rows a list read would give the user. Bookings they may not view are left out, as are the
  private fields they may not see (M3 §4.4). A user who may read may export: it's the same data.

### 11.2 Format

- RFC 4180: CRLF line endings, fields quoted when needed, UTF-8 with a byte-order mark so spreadsheets read it as
  UTF-8.
- `Content-Type: text/csv; charset=utf-8`. `Content-Disposition: attachment` with an ASCII file name and a `filename*`
  for the full one, e.g. `Vacation bookings 2026-12-01 2026-12-31.csv`.
- Times are written `YYYY-MM-DD HH:MM` in the zone. `end` is exclusive, as in the API.
- **Formula guard:** with `guard` on, a text cell that starts with `=`, `+`, `-`, `@`, a tab or a carriage return gets a
  leading `'`, so a spreadsheet doesn't run it as a formula. Number and date cells are written as numbers and dates and
  need no guard. Output for programs (`headers=keys`) has it off by default, so their data arrives unchanged.
- The response is streamed. More than 50,000 rows is 422 `csv.too_many_rows` with the limit, before anything is sent.

### 11.3 Booking columns

| Key | Value |
|---|---|
| `booking_id` | the booking's id |
| `workspace` | the workspace's name |
| `type` | the booking type's name |
| `status` | `requested`, `confirmed`, `declined` or `cancelled`; translated with `headers=labels` |
| `start`, `end`, `hours` | the times, and the hours between them |
| `resource`, `resource_type`, `amount`, `unit` | the row's resource, its type, the amount the booking uses of it, and the capacity unit |
| `booked_for`, `created_by` | the name of the user's person row, else the name the host gives (since 2026-12-29), else the user id |
| `description` | the booking's description |
| `series_id` | the series, if any |
| `created_at`, `updated_at` | as times in the zone |
| `tentative` | whether the booking is tentative (M8 §7.1) |
| `booked_for_id`, `created_by_id` | the two people's user ids, to join by (since 2026-12-29) |
| `field.<key>` | each custom field of the workspace's booking types; fields with the same key share a column, titled by the label of the first type by name that has it |

One row per booking and resource, so a pivot table can sum amounts per person.

### 11.4 Resource and balance columns

- Resources: `resource_id`, `name`, `type`, `capacity`, `unit`, `calendar`, `user_id`, `path` (the tree path, such as
  `Erlangen / Lab A`), `description`, `external_id`, and `field.<key>` for each field of the resource types.
- Balances: `subject` (the person's name, or the subject id), `subject_id`, `period_start`, `period_end`,
  `allowance`, `granted`, `deducted`, `used`, `requested`, `remaining` and `unit`. Private subjects follow M3 §4.5.

### 11.5 Settings

`CsvPlugin(max_rows=50_000)`.

## 12. Calendar feeds (part D)

The owner chose secret feed URLs (2026-12-03). Google Calendar and Outlook.com subscribe only to a plain URL and can't
send a password, so a feed's URL carries a secret. `CLAUDE.md` §4.9 records this as its one exception to "never put
tokens in URLs".

### 12.1 What a feed is

A feed belongs to the user who made it, its owner, and is shown as their calendar:

| Property | Meaning |
|---|---|
| `name` | the calendar's name in the subscriber's app |
| `workspace_ids` | the workspaces it covers; empty means every workspace the owner may view, at each fetch |
| `mine` | only bookings the owner is involved in (created, booked for, or on their row; M3 §2.3); default true |
| `for_me` | only the owner's own bookings (M3 §2.3) and those on their row: not what they made for others or for nobody; the narrower of the two counts; default false, and so for the feeds made before it |
| `resource_ids`, `booking_type_ids` | optional filters |
| `statuses` | `confirmed`, `requested` or both; default both |
| `details` | default false: every booking is "Busy" (busy/free only) |
| `include_private` | default false: with details, private bookings still show only as their label, and private fields are left out (§12.5) |
| `locale` | `en` or `de`, for "Busy" and other text |

### 12.2 The secret

- 32 random bytes, base64url. The URL is `<API base>/v1/plugins/ics/f/<secret>.ics`.
- **Stored as a SHA-256 hash.** The URL is in the response to creating and rotating a feed, and never again. A lost URL
  means rotating.
- **It reads that one feed and nothing else.** It isn't a token for the API. Rotating it, or deleting the feed, makes
  the old URL 404 at once.
- The response gives `url` (built from the request's own URL) and `path` (relative to the API's mount), for hosts behind
  a proxy that know their public address better.

### 12.3 Routes

- Signed in:
  - `GET /v1/plugins/ics/feeds` lists the user's feeds; `?all=true` lists every feed of the tenant, for `tenant.admin`
  - `POST /v1/plugins/ics/feeds` creates one (201, with `url` and `path`)
  - `GET`, `PATCH` and `DELETE /v1/plugins/ics/feeds/{id}`, for the owner; `tenant.admin` may also delete any feed, to
    revoke it
  - `POST /v1/plugins/ics/feeds/{id}/rotate` gives a new secret (with `url` and `path`), for the owner
- Creating or changing a feed needs `workspace.view` in each workspace it names, and `include_private` needs
  `workspace.view_private` in each, as a webhook's does (M3 §7.3). At most 50 feeds per user.
- Public: `GET` and `HEAD /v1/plugins/ics/f/{secret}.ics`.
- Tables: `osp_ics_feed`, tenant-scoped, and `osp_ics_secret`, a `SystemTable` (§6) holding the hash of each secret
  with its tenant and feed. The public route finds the tenant there through `scheduler.system_read()` (§3), then reads
  the feed with the tenant filter. Both are written in one transaction.

### 12.4 A fetch

1. Find the feed by the secret's hash. No feed: 404.
2. Ask the host for the owner: `get_user(tenant_id, user_id)` (§12.6). None: 404, the same answer, so a fetch never
   tells a deleted user's feed from a wrong secret.
3. Read each workspace's timeline as the owner may see it now, with the owner's current groups and roles (M1 §5.3,
   M3 §4.7), so private blocks come as the timeline shows them. The window runs from 30 days back to 365 days ahead,
   within the timeline's 400 days. Then filter by `mine`, `for_me`, resources, types and statuses, and keep at most 5,000
   bookings: those whose start is nearest to now, written in order of start.
   `include_private` counts only while the owner still holds `workspace.view_private` in that workspace and the plugin
   allows it (§12.7).
4. Answer `text/calendar; charset=utf-8`, with `Cache-Control: private, max-age=300` and an `ETag`. A matching
   `If-None-Match` gets 304.
5. Record `last_fetched_at`, at most once an hour.

### 12.5 Content

RFC 5545, with RFC 7986's names:

- **Calendar:** `PRODID:-//Open Scheduler//Open Scheduler//EN`, `VERSION:2.0`, `CALSCALE:GREGORIAN`,
  `METHOD:PUBLISH`, `NAME` and `X-WR-CALNAME` (the feed's name), and `REFRESH-INTERVAL` and `X-PUBLISHED-TTL` of 15
  minutes.
- **One `VEVENT` per booking:**
  - `UID`: `<booking id>@open-scheduler`. A private block the owner may not view uses its name-based id (M3 §4.7), so
    the feed doesn't reveal the booking's id.
  - `DTSTAMP` and `LAST-MODIFIED`: the booking's `updated_at`. `SEQUENCE`: its version.
  - `DTSTART` and `DTEND`: dates (`VALUE=DATE`) when the type's granularity is `day` and both ends are midnights in
    the workspace's zone; otherwise UTC times.
  - `STATUS`: `TENTATIVE` for requested, `CONFIRMED` for confirmed. `TRANSP:OPAQUE`.
  - Busy only (`details` false): `SUMMARY` is "Busy" in the feed's language, and nothing else describes it.
  - With details: `SUMMARY` is `<type>: <resource names>`. `DESCRIPTION` holds the description, then one line per
    custom field the owner may see. `CATEGORIES` is the type's name. A booking the owner may not view in detail shows
    as a private block: its label ("Absent") and nothing more, as on the timeline.
  - **Private data stays home by default:** without `include_private`, a booking of a private type shows with
    details as its private block even when the owner may see more (its label, with the booking's stamp and version),
    and private fields are left out. Busy only, a booking of a private type the owner may view is written as any
    other booking they may view, so that nothing in the event tells its type. A feed's data goes to a third
    party (the subscriber's calendar provider), and sick leave is health data under GDPR.
- Text is escaped (`\\`, `\;`, `\,`, `\n`), lines are folded at 75 octets without splitting a character, and lines end
  with CRLF.

### 12.6 The `get_user` hook

- A new, optional host method: `get_user(tenant_id, user_id) -> User | None`. It returns the user as
  `get_current_user` would (id, name, groups), or None if they no longer exist.
- A feed is read as its owner long after they made it, without a request from them, so the library needs the owner's
  current groups. A stored copy would keep showing what someone could see before they left a group.
- Without the method, the `ics` plugin leaves itself out (§2.3): `GET /v1/plugins` doesn't list it and its routes
  aren't served, so no UI offers feeds the host can't serve. `AllowAll`, for scripts and tests, gains a `get_user` that
  takes any id as a user.
- `Hooks` doesn't change, so hosts written for M3 still pass the `isinstance` check. The library looks for the method.
- Plugins reach it through `scheduler.get_user(tenant_id, user_id)`. M7's notifications will need it too.

### 12.7 Settings and UI

- `IcsPlugin(past_days=30, future_days=365, max_events=5_000, max_feeds_per_user=50, allow_private=False)`. The two
  windows add up to at most 400 days. With `allow_private=False`, `include_private` is refused (422) and ignored on
  stored feeds, so a host decides whether health data may leave it at all.
- The built-in UI plugin adds "Subscribe" to the toolbar. Its dialog asks for a name, "only my bookings" (`mine` with
  `for_me`), for those who may book for others whether to add what they entered for others (`mine` alone), and "show
  details", creates the feed, and shows the URL with a copy button, a link for calendar apps (`webcals://` for an
  `https` URL, `webcal://` for `http`), and a note that the URL is shown once.
- "Export CSV" downloads the visible range's bookings: the UI fetches the file with the page's credentials and saves
  it, so header-based sign-in works too.

## 13. Templates (part E)

### 13.1 The format

A template is a JSON document. Its sections take the shapes of the API's inputs, with three substitutions:

```json
{
  "format": 1,
  "name": {"en": "Meeting rooms", "de": "Besprechungsräume"},
  "description": {"en": "Rooms by building, booked in half hours."},
  "parameters": [
    {"key": "seats", "label": {"en": "Seats per room", "de": "Plätze pro Raum"}, "type": "number", "required": true}
  ],
  "workspace": {"name": {"en": "Rooms", "de": "Räume"}, "time_zone": "Europe/Berlin"},
  "calendars": [],
  "resource_types": [{"ref": "room", "name": {"en": "Room", "de": "Raum"}, "capacity_unit": "seats"}],
  "resources": [{"ref": "room_a", "type": {"$ref": "room"}, "name": "Room A", "capacity": {"$param": "seats"}}],
  "tree": [{"label": "Building A", "children": [{"resource": {"$ref": "room_a"}}]}],
  "booking_types": [{"ref": "meeting", "name": "Meeting", "color": "#2563eb", "granularity": "minute"}],
  "quotas": [],
  "blocked_periods": [],
  "assignments": [{"preset": "member", "principal": {"kind": "everyone"}}],
  "bookings": [
    {"type": {"$ref": "meeting"}, "resources": [{"$ref": "room_a"}],
     "start": {"$relative": {"days": 1, "time": "10:00"}}, "end": {"$relative": {"days": 1, "time": "11:00"}}}
  ]
}
```

- **`{"$ref": "<ref>"}`** stands where an id of something in the template goes. Every created item may have a `ref`,
  unique in the document.
- **`{"$param": "<key>"}`** stands where a value goes. `parameters` are field definitions (M1 §2.3), so a parameter's
  value is checked like a custom field's, and a missing optional one leaves the property out.
- **Localized text** `{"en": "...", "de": "..."}` may stand for any name, label, description, private label or option
  label. Applying picks the request's locale, then English, then the first one given. (**Amended after the
  whole-project review**, finding I-13:) also for a category and a resource type's `capacity_unit`, which lands in
  sentences such as "3 of 10 units free". (**Amended 2026-12-12:** a `capacity_unit` isn't picked when applying: the
  resource type keeps every language, so two people each read it in theirs, and a language may be
  `{"one": "unit", "other": "units"}`.)
- **`{"$relative": {"days": n, "time": "HH:MM"}}`** stands for a time in `bookings` and `blocked_periods`: the local
  date `n` days after the day the template is applied, at that time (midnight without one), in the workspace's zone.
- `format` is 1. The loader refuses formats it doesn't know.
- Sections: `workspace` (required), `calendars`, `resource_types`, `resources`, `tree`, `booking_types`, `quotas`
  (each with optional `allowances`), `blocked_periods`, `assignments` and `bookings`. Items name what they point at
  through refs (`type`, `calendar`, `parent`, `booking_types`, `nodes`, …) where the API takes ids. Workspace-scoped
  items take no `workspace_id`.
- `assignments` give preset roles in the new workspace to a principal (M3 §3.2). Applying creates missing presets.
- Limits: at most 1 MiB, 1,000 items per section, 500 bookings.

### 13.2 Records shared by the tenant

Calendars, resource types and resources belong to the tenant, not to a workspace (`CLAUDE.md` §2). A template item of
these kinds may carry an `id` or an `external_id`, to match one of the tenant's records:

- **Matching stays in the tenant.** It reads with the tenant filter, so another tenant's records are never found, used
  or revealed.
- **A match is used as it is**, and the template changes nothing about it. A resource that matches must also be of the
  type the item names, else 422 (`value.invalid`, reason `matched_type_differs`).
- **No match creates the record with a new id**, never the given one: ids are primary keys across the whole database,
  so keeping a template's id could collide with another tenant's record. `refs` reports the id it got.
- An `id` and an `external_id` that match different records are 422 (reason `match_conflict`). An `id` on a
  workspace-scoped item is 422 (reason `id_not_allowed`).

So applying an export in its own tenant reuses the tenant's Person type and people, and a pack template that gives
external ids doesn't create a second Person type when applied twice.

### 13.3 Applying

- `POST /v1/templates/apply` with `{template, parameters, locale, dry_run, samples}`:
  - `template`: a pack template's id (`demo.meeting_rooms`) or a whole document
  - `samples` (default true): whether to create the template's `bookings`
- It needs `tenant.admin`, and every check the services make along the way (`role.assign` for assignments, …).
- **One write:** everything or nothing. Today every service call opens its own transaction, so part E lets the
  services join a write that is already open, and the loader runs all of them in one.
- **Sample bookings are best effort.** They go through the booking service, so every rule applies to them, and since
  their times are relative, a template applied on a Friday may land a sample on a weekend or a holiday. A sample that a
  rule or the capacity check rejects is left out and reported in `warnings`, with its path and the finding. It never
  fails the apply.
- **Errors point into the document:** a 422 gives paths such as `template.booking_types.2.rules.0.days`. Unknown refs
  and parameters are `value.invalid` with reasons `unknown_ref` and `unknown_param`.
- `dry_run` checks everything in the same write and rolls it back.
- The answer: 201 (200 for a dry run) with `workspace`, `refs` (each ref with the id it got) and `warnings`: findings
  of sample bookings that warn, and the samples left out.

### 13.4 Packs, listing and exporting

- `templates()` returns `Template(name, document)`: a name `<plugin>.<template>`, and the document as a dict or as a
  path to a JSON file. Pack templates are checked at startup for their structure, refs and parameters. The rest is
  checked when they're applied.
- `GET /v1/templates?locale=` lists the packs' templates for signed-in users: `id`, `name`, `description` and
  `parameters`, in the locale. `GET /v1/templates/{id}` returns one document.
- `GET /v1/workspaces/{id}/template?resources=false&locale=` exports a workspace's setup, for `workspace.admin`:
  - It includes the workspace, its booking types, its quotas (without per-subject allowances and grants: those are
    people's data), its blocked periods, the tree's groups, and the resource types and calendars its resources use.
  - It never includes bookings.
  - With `resources=true` it includes the resources and the tree's resource nodes. Private fields are included only
    for users who may see them. A blocked period that names a resource's node is left out without resources, rather
    than turned into one that covers the whole tree.
  - Tenant-wide records carry their `id`, so applying the export in the same tenant reuses them (§13.2).
    Workspace-scoped records get refs from their names and no ids or external ids, so they don't clash with the
    originals.
- **Round trip:** applying an export gives a workspace whose export equals the first one, apart from new ids. A test
  pins it.

## 14. API summary

| Method and path | Part |
|---|---|
| `GET /v1/plugins` | A |
| `/v1/plugins/<name>/…` (the plugins' own routes) | A |
| `GET /v1/roles/permissions` | A |
| `POST /v1/roles/presets` (now also catches up preset roles) | A |
| `GET /v1/plugins/csv/bookings`, `/resources`, `/balances` | D |
| `GET`, `POST /v1/plugins/ics/feeds`; `GET`, `PATCH`, `DELETE /v1/plugins/ics/feeds/{id}`; `POST …/rotate` | D |
| `GET`, `HEAD /v1/plugins/ics/f/{secret}.ics` (public) | D |
| `GET /v1/templates`, `GET /v1/templates/{id}`, `POST /v1/templates/apply` | E |
| `GET /v1/workspaces/{id}/template` | E |

New error codes:

| Code | Status | When |
|---|---|---|
| `field.unknown_type` | 422 | a field definition names a type no active plugin has |
| `field.type_unavailable` | 422 | a write sets a field whose plugin is no longer active |
| `rule.unknown_kind` | 422 | a rule names a kind no active plugin has |
| `rule.unavailable` | finding (rejects or warns, per `on_violation`; overridable) | a stored rule's plugin is no longer active, or its model refuses the rule's params |
| `csv.too_many_rows` | 422 | an export over the row limit |

The plugin's own codes are in its namespace. Template errors use `value.invalid` and the services' codes, with paths
into the document.

## 15. The example plugin

`examples/fastapi/src/demo_host/plugin.py` (Python) and `plugin-ui.js` (UI). It's the guide's example and the
demo's, and the tests use it to drive every hook from the outside:

| Part | What `demo` adds |
|---|---|
| A | comments on bookings: the table `osp_demo_comment` with its migration and a cascading foreign key to the booking; `GET` and `POST /v1/plugins/demo/bookings/{id}/comments`; the permission `demo.comment` (in `member`, `planner`, `approver` and `admin`) and the action `demo.comment` (may view the booking, and holds the permission); an event handler that comments on approvals and declines |
| B | the field type `demo.ticket` (`ABC-123`, with the pattern as a setting) on Allocation; the rule kind `demo.weekdays` on On-call; messages in English and German |
| C | the UI plugin: the ticket on Allocation bars, "Comments…" in the booking menu |
| E | the template pack `demo.meeting_rooms` |

The demo seed applies the On-call rule and the Allocation field, and catches up the presets.

## 16. Testing

- Every new endpoint gets tenant-isolation tests (mandatory, `CLAUDE.md` §4.12), on SQLite and PostgreSQL.
- **Built-in plugins are tested through the public hooks only** (`CLAUDE.md` §4.12): `csv` and `ics` import nothing
  that a third-party plugin couldn't.
- The example plugin drives every hook through the public API: routes signed in and public, jobs, handlers, the
  permission and action, the table and its migrations, the field type, the rule kind, messages and the template pack.
- Startup refuses broken plugins: a missing or reserved name, a clash, an entry point named otherwise than its plugin,
  a contribution outside the namespace, a route made the wrong way, an unknown event pattern, an `osp_` model that is
  neither tenant-scoped nor a `SystemTable`. A plugin whose `unavailable` gives a reason is left out; `ics` without
  `get_user` is.
- Plugin models don't disturb the core's drift test, and the core's tables don't disturb a plugin's. A cascading
  foreign key removes a plugin's rows with a booking, also when its workspace is deleted.
- Reserved user ids (`plugin:…`, `open-scheduler`) are refused in the API and in `Scheduler.session()`.
- Event handlers: queued in the write and not on a rollback; in order per handler; at least once; private events only
  with `include_private`; never for the plugin's own writes. Worker fixes: `SystemExit`, unknown kinds, a failing
  claim cycle.
- Presets catch up, for a tenant admin who doesn't hold the new permission, without re-adding a removed one, on both
  databases. Assigning a caught-up role still needs every permission of it.
- Field types and rule kinds through the whole booking path: create, update, series, dry run, override, an unavailable
  plugin.
- CSV: parsed back with Python's `csv` module; the formula guard; private rows and fields; both delimiters; the row
  limit.
- Feeds: the output parsed by the `icalendar` package (a test-only dependency), plus checks of folding, escaping and
  CRLF; busy and detail modes; all-day dates; privacy as the owner; private types and fields only with
  `include_private`, `workspace.view_private` and `allow_private`; a group change seen at the next fetch; 404 after
  rotation, deletion and a missing user; `ETag` and 304.
- Templates: Hypothesis builds templates and checks that apply and export round-trip. Dry runs leave nothing behind.
  Errors point at the right path. Reuse by id and external id, only within the tenant: another tenant's id creates a
  new record with a new id. A matched resource of another type. A sample that a rule rejects is left out with a
  warning. Parameters and locales.
- End to end (Playwright): a plugin rule's translated snap-back, bar text and a booking action from a UI plugin, the
  toolbar, the CSV download and the subscribe dialog.

## 17. Docs

- `docs/getting-started.md` gains:
  - **13. Plugins:** writing the example plugin, hook by hook
  - **14. Exporting:** CSV and calendar feeds, and `get_user`; a host that wraps the mount in its own sign-in must let
    `/v1/plugins/ics/f/` through
  - **15. Templates:** the format, applying with a dry run, exporting
- `docs/bryntum.md`: what the bar text, tooltip lines and booking menu items use, and why the toolbar is our own markup.
- `CLAUDE.md` §4.9: the exception for feed secrets (§12).
- `docs/roadmap.md`: M4's parts and links, and the moves out of M4 (§1.2).

## 18. Risks

- **The plugin API grows large before 0.1.** It's marked experimental during 0.x, and the example plugin exercises
  every part of it, so a break shows in the tests at once.
- **Feed URLs get shared or logged.** Access logs record paths, and a URL pasted into a chat reads that calendar. It's
  busy-only by default, stored hashed, shown once, rotatable, and revocable by an admin. The guide tells hosts to keep
  access logs private.
- **Calendar apps differ.** Google refreshes subscriptions every few hours and ignores `REFRESH-INTERVAL`; Outlook is
  strict about the format. Tests parse the output with a strict parser, and the guide says how long changes may take
  to show.
- **The template format must hold until M8 and M9.** `format: 1` is versioned, and its sections reuse the API's input
  shapes, so they change only when the API does.
- **Handlers and webhooks multiply job rows:** one per event and handler. Jobs are pruned daily (M3 §7.2). Handlers
  filter by event type to keep the count down.

## 19. Decisions

Made while writing this spec (2026-12-03), under the owner's go-ahead for the whole roadmap. The owner can overturn any
of these:

- **Every plugin's routes are under `/v1/plugins/<name>/`**, built-in ones included, so a plugin's routes and the core's
  can never clash, now or after an upgrade.
- **Names are required and namespace everything** a plugin adds; reserved names keep plugins out of the core's
  namespaces.
- **Built-in plugins can be switched off or replaced** by name, so a host can turn calendar feeds off entirely.
- **Event handlers are jobs**, one per event and handler, queued in the write, as webhook deliveries are: at least
  once, in order per handler unless an attempt fails, private events only with `include_private`. A plugin doesn't hear
  its own writes.
- **Plugin permissions join presets**, and existing preset roles catch up only when an admin asks, never re-adding a
  permission the admin removed.
- **Plugin tables** are named `osp_<name>_*` and have their own migration history.
- **A missing plugin never switches a rule off:** its rule kinds reject, overridably, and its field types become
  read-only.
- **Feed secrets** (the owner's choice, 2026-12-03): secret URLs, stored hashed, shown once, busy/free by default,
  revocable by the owner and by admins. Each fetch reads as the owner is now, through a new optional `get_user` hook.
- **CSV rows are what a list read gives**, one per booking and resource, with the formula guard. Headers are labels or
  stable keys.
- **Templates are JSON in the API's own shapes**, with refs, parameters, localized text and relative times. Tenant-wide
  records are matched by id or external id. Applying is one write with a dry run, and an export can be applied again.
- **Moved out of M4:**
  - **Notification channels go to M7**, with email. Deciding who hears about a booking needs the members of groups and
    everyone in a tenant, which only the host knows, and email is their first real channel. Until then, a plugin reacts
    to events through its handlers.
  - **Field editors go to M5**, with `<os-booking-form>`, the first UI that edits custom fields.
  - **Settings panels go to M7**, with the admin screens.
  - **Loading plugin UI modules from the server goes to M7**, with the app shell. In M4 a page registers UI plugins
    itself, and server plugins' text arrives through `GET /v1/plugins`.

Settled after the independent review (2026-12-03). The owner can overturn any of these:

- **The presets endpoint is the one exception to "managing roles can't raise anyone's rights"** (§5.2). It needs
  `tenant.admin` only, because no one holds a new plugin permission and so no one could add it otherwise. The caller
  chooses nothing: the core and the installed plugins decide what each preset gains, it never removes, and assigning
  still needs every permission of the role.
- **Templates match shared records only within the tenant, and create with new ids** (§13.2). Ids are primary keys
  across the database, so a template's own ids would collide between tenants and reveal another tenant's records.
- **Feeds keep private data home unless asked** (§12): `include_private` needs `workspace.view_private`, is checked at
  every fetch, and works only where the host allows it (`allow_private`, off by default).
- **`plugin:` and `open-scheduler` user ids are reserved** (§4.2), so no user can write as a plugin.
- **Plugin tables reference core rows only with cascading foreign keys**, and a table without the tenant filter must be
  declared a `SystemTable` (§6).
- **Plugin rules are `{"kind": "plugin", "name", "params"}`** (§8), so the rules union keeps its literal discriminator,
  OpenAPI stays exact, and TypeScript still narrows on `kind`.
- **A field whose type is gone keeps its value through writes** that leave it out or send it unchanged (§7).
- **Sample bookings are best effort** (§13.3): a rejected one is left out with a warning, so a template applies on any
  day. Part E lets the services join an open write, so the apply is one transaction.
- **CSV for German spreadsheets uses a decimal comma**, and the formula guard is off for `headers=keys` (§11).
- **A plugin can leave itself out** when the host's hooks can't support it (`unavailable`, §2.3). `ics` does on hosts
  without `get_user`, so no UI offers feeds that would fail.
- **`migrate()` covers the same plugins as `create_app()`** by default, job kinds belong to a scheduler, plugin lanes
  are prefixed, and an installed plugin's entry point carries its name (§2.3, §4.1, §6).

Behaviours the reviewer left to the owner, ruled here:

- **No rate limits on feeds yet**, as §1.2 says. Cost: a leaked URL can be fetched as often as anyone likes until it is
  rotated.
- **Installed plugins are trusted:** one can add public routes and read without the tenant filter. That's what
  "install only trusted plugins" (`CLAUDE.md` §4.5) means; plugins are server code. Cost: a malicious plugin can read
  every tenant.
- **A removed plugin's rule blocks its type's bookings until overridden** (§8). Cost: after uninstalling a plugin, an
  admin must remove its rules or override them.
- **`GET /v1/plugins` shows versions to every signed-in user**, so UIs can adapt to a plugin's version. Cost: users
  learn which versions run.
- **Every process must run the same plugins** (§2.3). Cost: a process started without a plugin silently queues no jobs
  for its handlers; the guide says so.
- **Applying a template asks what doing it by hand asks** (§13.3), so a role with `tenant.admin` but no workspace
  rights gets 403. Cost: such a role can't use templates.
- **A host that wraps the mount in its own sign-in blocks feeds** until it lets their path through (§17). Cost: one
  line of host configuration.
- **One job row per event and handler**, also during big applies and series writes (§18). Cost: more rows until the
  daily prune.
