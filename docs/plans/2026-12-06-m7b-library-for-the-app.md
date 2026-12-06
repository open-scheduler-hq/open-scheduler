# M7 Part B: Library for the App Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Execution method chosen by the owner:** native (implemented in one session). Then a sub-agent on the Fable model
> reviews and tests the whole batch thoroughly, **before anything is committed**. The findings are fixed, and only then
> is the batch committed to `main` and pushed.

**Goal:** Part B of M7. Everything the app needs that the library lacks goes into the library first, so every host
gets it (spec decision 1):
- plugins ship their own UI modules, and core loads them;
- settings panels;
- an extension point for the `open-scheduler` command;
- the engine's server building blocks, made public;
- reads across workspaces, and the holiday library's countries and regions;
- `purge_user`.

It covers spec §1.4 done-when 3–4, §3, §12's second item and §13's lines for this part. Revised after its
independent review.

**Architecture:**

- **Plugin UI modules** (§3.1).
  - New hookspec `ui_module() -> Path | None`. At start the registry reads each module once into memory and keeps its
    bytes and a digest: the first 16 hex characters of its SHA-256. It checks the module first:
    - a regular file;
    - a `.js` or `.mjs` file;
    - at most 1 MiB;
    - inside the plugin's package directory (decision 2).
  - New core route `GET /v1/plugins/{name}/ui.js`, which asks no hook. It's built as plugins' public routes are, and
    registered before the plugins' own routes. Its response:
    - `text/javascript; charset=utf-8`, with `X-Content-Type-Options: nosniff`;
    - `ETag: "<digest>"`, with `If-None-Match` → 304;
    - `Cache-Control: public, max-age=300` and `Vary: Origin`, on the 304 too;
    - HEAD is answered too.
  - `check_routes` refuses a plugin's own route at `/ui.js`.
  - `PluginOut.ui`: `/v1/plugins/<name>/ui.js?v=<digest>` (relative to the mount, like a feed's `path`), or null.
- **Core** (`js/core/src/registry/ui-modules.ts`, `js/core/src/registry/settings.ts`).
  - `loadPluginUi({client, registry, locale, translator?, baseUrl?, importModule?})` resolves to `{loaded, failed}`.
    For each plugin `GET /v1/plugins` lists with a `ui`, it imports the module and calls its default export's
    `register(registry, context)`. It imports only a `ui` of the expected form, under the API's base; anything else
    goes in `failed`. The result also says whether the listing was read (`listed`), so a page can try again after
    sign-in.
  - A module that's already loaded into that registry is skipped. One that fails to load or throws goes in `failed`,
    with a console warning.
  - `createApiClient` remembers each client's base URL (`apiBaseUrl(client)`), so modules resolve under the API's
    base.
  - `UiPlugin.register(registry, context?)` gains the optional `UiContext {client, translator, locale}`.
  - New point `settingsPanels` (`SettingsPanelContribution`), and `mountSettingsPanel(registry, panel, element,
    context)`, which returns an idempotent unmount function.
- **The demo** (`examples/fastapi`).
  - The demo plugin's UI moves from `static/plugin-ui.js` into the package as `src/demo_host/ui.js`. It's served
    through `ui_module()`, as `export default {name, register(registry, context)}`.
  - Every page loads it with `loadPluginUi` after sign-in, and again after a user switch, before it creates the
    elements.
  - A tenant settings panel, and a new `static/settings.html` that mounts panels by scope. A Playwright test covers
    done-when 3.
- **The CLI's extension point** (§3.3).
  - Entry point group `open_scheduler.cli`. Each callable gets a `CliCommands`; `add("app serve", help=…, run=…,
    database=True, plugins=True)` makes nested subcommands with `--url`, `--plugin` and `--disable` where asked.
  - `run(args, CommandContext)` gets the resolved database URL and plugins, as the library's commands do.
  - An extension that fails to load, raises, or names a command that's taken is skipped whole, with a warning on
    stderr. The CLI keeps working.
- **The server's building blocks** (§3.4).
  - New public module `open_scheduler.server.blocks`, re-exported by `open_scheduler.server`:
    - `BodyLimit`, `PublicUrl`, `StrictCors` (with `cors_middleware(origins, extra_headers=())`);
    - `ReadinessProbe`, `GetOnlyRoute`;
    - `worker_lifespan(scheduler, run_jobs=True)`;
    - `MigrationHistory`: a host's own Alembic history (the app's, in part C), which `prepare_database`,
      `readiness` and `ReadinessProbe` take as `extra`, migrated and checked under the same lock.
  - The package also re-exports `prepare_database`, `readiness` and `MIGRATION_LOCK`.
  - The engine (`server/app.py`) uses the public versions.
  - In `identity/keys.py`:
    - `DiscoveredKeys.metadata()` gives the whole last good discovery document;
    - `default_fetch(url, *, form=None, headers=None, …)` POSTs a form when `form` is given, with the caller's
      headers (`Authorization` for the token endpoint and userinfo, part E);
    - `FetchError.status` and `FetchError.body` hold the HTTP status and the start of an error answer.
- **Reads across workspaces** (§3.5).
  - `GET /v1/bookings` and `GET /v1/series` take `workspace_id` as optional, plus the flags `mine` and `approvable`.
    Without a workspace, one of the flags is required. `mine` searches every workspace the caller may view;
    `approvable` only those where they may approve (`workspace.approve`). Both are paged and redacted as now.
  - `mine`: the caller made it, it's for them, or one of its resources is their row.
  - `approvable`: requested, and they may approve it. It needs no window.
  - Migration `0013` indexes `os_booking (tenant_id, created_by)` for `mine`.
  - `GET /v1/holidays/countries` and `GET /v1/holidays/countries/{code}`, from the `holidays` library.
- **Purging a user** (§3.6).
  - `Scheduler.purge_user(tenant_id, user_id) -> PurgeReport` (as the library, for the app's CLI) and
    `SchedulerSession.purge_user(user_id)` (as the caller, for the API). In one write, it removes:
    - the user's role assignments, with ordinary `role_assignment.deleted` events by whoever purges;
    - their notice recipients, and the notices of which they were the last recipient;
    - what plugins remove through the new hookspec `purge_user(context: PurgeContext, user_id) -> int | None`. The
      built-in `ics` removes the user's feeds.
  - It refuses the last tenant-wide `tenant.admin` assignment (409 `role_assignment.last_admin`).
  - `DELETE /v1/users` purges as the caller (who must be allowed to unassign each of the user's assignments), then
    asks the host to forget.

**Tech Stack:**
- Python 3.11+: FastAPI, Starlette, SQLAlchemy 2.1, pluggy, `holidays`, pytest.
- TypeScript: Vitest, Playwright.
- No new dependency.

**Spec:** `docs/specs/2026-12-06-m7-app.md`: §1.3 (B), §1.4 done-when 3–4, §3 (all), §12 (library for the app),
§13 (getting started: plugin UI, the CLI extension point, the server's building blocks), §15 decisions 1 and 11. Also
M4 §2 (plugins), §3 (plugin routes), §10 (the UI registry); M5 §12 (list reads); M6 §2.2 (fetching), §2.5 (users
seen), §3 (the engine).

## Global Constraints

- **Library only:** nothing of the app. Every new hook and parameter is optional, and hosts and plugins without them
  behave as before.
- **Tenant isolation:**
  - Every new route and new query parameter joins `tests/api/test_tenant_isolation.py`'s `CHECKS` with a real probe
    of another tenant's data (CLAUDE.md §4.12).
  - The reads across workspaces join `tests/api/test_privacy_sweep.py`'s probes.
  - `purge_user` touches one tenant only.
- **No hook for the module route** (decision 11 of the spec): it serves installed code, the same for everyone, and
  holds no data. It must never serve a file the plugin didn't name at start.
- **Both databases:** every test runs on SQLite and PostgreSQL (`just test-pg`).
- **The client:** `openapi.json` and core's `schema.ts` regenerated (`just gen-client`). No hand-written duplicate
  types.
- **Bryntum Community only:** nothing of the paid tiers. This part touches no Bryntum code.
- **Texts:** a new error code gets its English and German text in core's i18n and an entry in
  `js/core/test/i18n.test.ts`.
- **Style:**
  - ruff, pyright strict, Biome, TypeScript strict, 120 columns;
  - docstrings as the code around them;
  - a guide phrase the docs test checks stays on one line.

## Decisions made while planning (ledgered as rulings in Task 1)

1. **Modules are read once, at start,** and served from memory. A file changed or removed later doesn't change what's
   served, and the route can't reach any other file. A bad module is a `PluginError` at start, naming the plugin, as
   other bad declarations are: missing, not a file, the wrong suffix, over 1 MiB, or outside the plugin's package.
2. **"Inside the plugin's package"**, after resolving symlinks:
   - a plugin object that is a module: that module's top-level package;
   - an instance or a class: the top-level package of the module that defines its class (or itself).

   The package must be a regular one, with a `__file__`; a namespace package, or a plugin defined in a top-level
   module of its own (whose directory is all of `site-packages`), is a `PluginError` when it declares a module.
3. **`PluginOut.ui` is `/v1/plugins/<name>/ui.js?v=<digest>`**, relative to the mount, as a feed's `path` is:
   core's client paths start at `/v1`, so the base URL a host gives (`/scheduler`) is the API's base. The spec's
   example (`plugins/notes/ui.js?v=…`) left the version prefix out. `loadPluginUi` imports `base + ui`, where `base`
   is `baseUrl`, else `apiBaseUrl(client)`, else the page's origin; the result is made absolute against
   `location.href` when there is one.
   - **Only that form is imported:** `ui` must match `^/v1/plugins/[a-z0-9_]+/ui\.js\?v=[0-9a-f]{16}$` and name the
     plugin it's listed for. Anything else (another origin, `//host`, `..`) goes in `failed` with the reason
     `"unexpected module address"`. A misbehaving engine or proxy can't make the page run code from elsewhere.
   - The `import()` carries `/* @vite-ignore */ /* webpackIgnore: true */`, so a host's bundler leaves it alone;
     a test checks that both comments survive in `js/core/dist/index.js`.
4. **One load per module and registry:** `loadPluginUi` keeps, per registry, the module URLs it imported, and skips
   them on a second call. A page that calls it again after a language change doesn't register twice. A new digest is
   a new URL, so a new version of the module loads.
5. **The module contract:** the default export is `{name: string, register(registry, context)}`. A module whose
   default export isn't that is in `failed` with the reason `"no UI plugin as its default export"`. `failed` items are
   `{plugin, url, error}`. The module is world-readable, holds no secrets, and must be one self-contained file (a
   relative import resolves to a 404); the guide says so.
   - **`listed`:** when `GET /v1/plugins` fails (401 before sign-in, a network error), the result is `{listed:
     false, loaded: [], failed: []}` with a warning; a page tries again after sign-in. Decision 4 makes calling it
     again safe.
6. **Settings panels are mounted through core:** `mountSettingsPanel` calls `panel.mount(element, context)` inside
   `registry.attempt`. A throw is logged once and the element is left empty. The returned function calls the panel's
   cleanup once, also inside `attempt`, and empties the element. Hosts choose which panels to show
   (`registry.list('settingsPanels', active).filter(p => p.scope === …)`).
7. **CLI extensions add leaf commands by path:** `add("app serve")` creates or reuses the group `app` and adds
   `serve` with the library's `--url`, `--plugin` and `--disable` options. With `database=False`, there's no `--url`
   and `context.url` is None; with `plugins=False`, no plugin options. A group and a leaf can't share a name. Core's
   command names (`db`, `roles`, `events`, `worker`, `serve`, `openapi`) are taken.
   - **Atomic per extension:** each extension's callable first records its commands into a `CliCommands` of its own
     (nothing touches argparse yet). Only when it returns without raising and none of its names clash are they all
     added. Otherwise the whole extension is skipped with one warning. argparse can't remove a subparser, so this is
     the only way not to leave half an extension.
   - **Dispatch:** `main` runs an extension's command through the `run` stored on its parser
     (`set_defaults(_extension=…)`), never through the fall-through to `worker`. The `PluginError` handling covers
     extension commands as it covers core's.
   - Extensions are imported on every invocation, `--version` and `openapi` included: the guide asks them to import
     lightly.
8. **The building blocks keep their behaviour:** this is a move, not a redesign. The engine's tests must pass
   unchanged, except for imports. **One addition:** `extra` migration histories (the review's pre-flight of part C,
   which needs `osa_alembic_version` migrated at start under the lock and checked by `/readyz`, spec §4.1, §4.4,
   §4.8).
   - `MigrationHistory(name, version_table, config)`, where `config(url) -> alembic.config.Config`.
   - `Histories(plugins, extra=())`, `prepare_database(..., extra=())`, `readiness(..., extra=())` and
     `ReadinessProbe(database, plugins, extra=())` take them. `prepare_database` upgrades them after the core's and
     the plugins', inside the same advisory lock.
9. **Fetching with a form:** `default_fetch(url, form={...}, headers={...})` POSTs
   `application/x-www-form-urlencoded` with the same deadline, size limit and no-redirect rule. `headers` add to (and
   may not replace `Content-Type` of) the request, for `Authorization: Basic` (the token endpoint,
   `client_secret_basic`) and `Bearer` (userinfo), spec §7.1–7.2. An error answer raises `FetchError` with `status`
   and `body` set: the first 2 KiB of its body, decoded as UTF-8 with replacement, so part E can read the token
   endpoint's error code. The body never enters `str(error)`, which gets logged.
10. **`DiscoveredKeys.metadata()`** returns the last good discovery document as a read-only mapping. It reads the
    document first if none was read yet. It raises `KeysUnavailable` when none could be read. Its docstring says only
    `issuer` and `jwks_uri` were checked; the other endpoints' URLs are the caller's to vet.
11. **"Mine" is the booking's people (M7 §2.3)**, the same rule notices use: `created_by`, `booked_for`, or a resource
    whose row is the user's (`Resource.user_id`). For a series, its template's resources.
12. **"Approvable":**
    - For a booking: status `requested`, and `Visibility.may("booking.approve", booking)`: exactly what the approve
      endpoint asks.
    - For a series: one of its occurrences is requested and hasn't started (`start_at > now`, as `Series._act`
      acts only on those), and `may("booking.approve", series)`. The per-occurrence checks stay the endpoint's, so
      the test that "it lists only what the endpoint allows" is for bookings.
    - It's windowless, like `status`. With `status` too, both apply (`approvable&status=confirmed` is an empty
      page).
    - With `workspace_id` too, both filters apply within that workspace.
13. **The workspaces searched:**
    - for `mine`, those where `ctx.allowed("workspace.view", workspace)`;
    - for `approvable`, those where `ctx.allowed("workspace.approve", workspace)` (the "what a UI may offer"
      action), so someone who approves nothing scans nothing.

    Each is read once per request, and the `IN` list is left out when every workspace passes. With none, the page is
    empty. Paging is unchanged: by id, scanning past rows `keep` refuses.
    - **Filters needed:** without a workspace, bookings with `mine` need a window (`from`/`to`) or `status`, as a
      workspace's list needs one of its filters today; `approvable` is a filter itself. Series have no window and no
      `include` today; `mine` and `approvable` need nothing more there.
    - **Index:** `created_by` has none, so migration `0013` adds `ix_os_booking_created_by (tenant_id,
      created_by)`.
14. **Holidays:**
    - **Countries carry no name.** The library has country names only as English class names, and splitting them
      gives "D R Congo". `GET /v1/holidays/countries` lists `{code}` items; the guide tells UIs to name them with
      `Intl.DisplayNames(locale, {type: 'region'})`, which knows every ISO code in every locale. This drops the
      spec's "names in `locale`" for countries.
    - **Regions** are named by the library's first alias for the code that is longer than three characters, in the
      library's order, else the code itself ("Bayern", "Baden-Württemberg"; Belgium's, Italy's and the Netherlands'
      regions have no alias and show their codes). They are in the country's own language, not `locale`.
    - **One read per country:** `GET /v1/holidays/countries/{code}` gives `{code, categories, languages, regions}`
      (languages as BCP 47 tags, `en-US`). The calendar screen needs the categories too. This replaces the spec's
      `/countries/{code}/regions`, which is new, so no host depends on it.
    - The country list is built once per process (the first call imports the library's country modules).
15. **Who purges:**
    - `Scheduler.purge_user(tenant_id, user_id)` acts as the library (`SYSTEM_USER_ID`) and asks no hook: for the
      host's own code (the app's CLI). Its events name `open-scheduler`.
    - `SchedulerSession.purge_user(user_id)` acts as the caller: `tenant.admin`, then `role.assign` on each of the
      user's assignments, as `RoleAssignments.delete` asks it. One refusal is 403 and nothing is removed. So an admin
      with a reduced role can't strip the owner's assignments through a purge. Its events name the caller.
    - It leaves bookings, the event log, quotas, resources (`Resource.user_id` stays: the row is the person's in the
      timeline) and what the host keeps.
    - It refuses the last admin as role assignments do: no tenant-wide assignment of a role with `tenant.admin` would
      remain. A group's or everyone's assignment counts as remaining.
    - **Locking:** the assignment part is a public function in `service/roles.py`
      (`remove_user_assignments(ctx, s, user_id) -> int`), since its helpers are private there and pyright refuses
      private imports in `src`. It locks as `RoleAssignments.delete` does: all roles, then the admin assignments in id
      order, then the user's. Two purges racing for the last two admins: exactly one succeeds.
    - **Notices:** it deletes the user's recipient rows, then only those of the user's notices left with no
      recipient. Other notices stored without recipients are left alone.
16. **Plugins' `purge_user` runs inside the write,** with the write's session (tenant filter on). A plugin that raises
    rolls the whole purge back and the error propagates: purging is all or nothing. `PurgeReport.plugins` maps each
    plugin to the count it returned (None counts as 0). `Plugins._results` calls hooks without arguments, so a new
    `Plugins.purge_user(context, user_id) -> dict[str, int]` calls each active plugin's implementation by name.
17. **`DELETE /v1/users`:** `SchedulerSession.purge_user` (decision 15), then the host's `forget_user` if it has
    one. 404 `user.not_found` only when nothing was purged and the host doesn't know them. 409 for the last admin and
    403 for an assignment the caller may not unassign, both before anything is removed.
    - This changes M6's behaviour: a forgotten user's feeds were paused "until they're seen again"; now they are
      deleted. The route's docstring and the guide say so.

## Review Focus

1. **The module route as an attack surface:**
   - unknown plugin, a plugin without a module, encoded `..` in the name;
   - a plugin's own route at `ui.js` (refused at start);
   - the file changed on disk after start (the served bytes and the digest don't change);
   - `If-None-Match` with the digest and with a list (304);
   - HEAD;
   - `Vary: Origin` on 200 and 304, so a shared cache can't hand a cross-origin import an answer without CORS;
   - no `Set-Cookie`, no hook called, the same answer for every tenant.

   Expected: Task 2.
2. **`loadPluginUi` in a hostile world:**
   - a module that 404s, has no default export, or whose `register` throws;
   - the same module twice;
   - the API under a base path (`/scheduler`) and on another origin;
   - `GET /v1/plugins` failing, and answering 401 before sign-in (`listed: false`);
   - a hostile `ui` (another origin, `//host`, `..`, another plugin's name): nothing imported;
   - a module whose contribution throws later (the registry's `attempt`).

   Expected: Task 3.
3. **Reads across workspaces leaking:**
   - a workspace the caller can't view;
   - a private booking of someone else where the caller is a resource's user;
   - private fields redacted;
   - `approvable` listing only what the approve endpoint would allow;
   - another tenant's bookings for the same user id;
   - many invisible rows before visible ones (paging still fills a page);
   - a non-approver in a tenant with many requested bookings (no workspace scanned);
   - a series whose only requested occurrences are in the past (not approvable);
   - `mine` without a window (422);
   - `mine` and `approvable` together.

   Expected: Task 6.
4. **`purge_user` at the edges:**
   - the last admin, with or without a group's admin assignment;
   - the user holding admin while another user also does (allowed);
   - a plugin's hook raising (nothing removed);
   - the same user id in another tenant (untouched);
   - a notice shared with others (only the user's recipient row goes);
   - two purges racing for the last two admins (exactly one succeeds, PostgreSQL);
   - an admin purging someone whose role they couldn't unassign (403, nothing removed);
   - reserved ids refused.

   Expected: Task 7.
5. **CLI extensions misbehaving:**
   - an entry point whose import fails or whose callable raises;
   - a name clash with a core command or another extension;
   - an extension command run without a URL;
   - an extension that adds one command, then raises (nothing of it added);
   - `--help` still working with a broken extension installed.

   Expected: Task 4.

Each line gets its test in the task that owns the code.

---

### Task 1: Ledger

**Files:**
- Create: `.superpowers/sdd/2026-12-06-m7b-library-for-the-app/progress.md` (git-ignored),
  `private/scripts/snapshot-m7b.sh` (from `snapshot-m7a.sh`)

- [ ] **Step 1:** Write the ledger.
  - Its first line names this plan; then the base commit.
  - Decisions 1–17 as `Task 1: Ruling:` lines, each with its cost if wrong.
  - Pre-flight rows for the shared interfaces:
    - Task 2 → 3: `PluginOut.ui`;
    - Task 3 → 5: `loadPluginUi`, `settingsPanels`;
    - Task 6 → 9: query flags;
    - Task 7 → 9: `PurgeReport`;
    - Task 8 → part C: `MigrationHistory` and `extra` (decision 8), `headers` on `default_fetch` (decision 9).

### Task 2: Plugin UI modules on the server

**Files:**
- Create: `api/routes/plugin_ui.py`, `tests/api/test_plugin_ui.py`
- Modify:
  - `plugins/spec.py` (hookspec `ui_module`);
  - `plugins/manager.py` (`UiModule`, `Plugins.ui_modules`, checks);
  - `plugins/declarations.py`, `plugins/__init__.py` (`UiModule` export);
  - `api/plugin_routes.py` (refuse `/ui.js`);
  - `api/app.py` (register the route before the plugins');
  - `schemas.py` (`PluginOut.ui`), `service/__init__.py` (fill it);
  - `tests/api/test_tenant_isolation.py` (`CHECKS` entry), `openapi.json`, `js/core/src/api/schema.ts`.

**Interfaces:**
- Produces:
  - `UiModule(content: bytes, digest: str)`, and `Plugins.ui_modules: Mapping[str, UiModule]`;
  - `PluginOut.ui: str | None` (`"/v1/plugins/<name>/ui.js?v=<digest>"`);
  - the route `GET`/`HEAD /v1/plugins/{name}/ui.js`.

- [ ] **Step 1:** Tests first, in `test_plugin_ui.py` (Review Focus 1). Run: FAIL.
  - Fixtures: a throwaway package written under `tmp_path` and put on `sys.path` (`monkeypatch.syspath_prepend`),
    so a test can rewrite its module or add a symlink without touching a checked-in file.
  - A test plugin from that package: it's listed with `ui`, and served with the exact bytes and headers
    (`text/javascript; charset=utf-8`, `nosniff`, `ETag`, `Cache-Control: public, max-age=300`, `Vary: Origin`).
  - `If-None-Match` (the digest, and a list holding it) → 304 with `ETag`, `Cache-Control` and `Vary`; HEAD → 200
    without a body.
  - Unknown plugin and a plugin without a module → 404 problem `plugin_ui.not_found`.
  - No hook asked: hooks whose `get_tenant_id` raises still get 200.
  - Same answer for two tenants; no `Set-Cookie`.
  - The file rewritten after start: same bytes and ETag.
  - At start, `PluginError` for each of: a missing file, a directory, `.txt`, over 1 MiB, a path outside the plugin's
    package (`/etc/hosts`, a symlink pointing out), `ui_module()` returning a non-`Path`, a plugin in a namespace
    package or a top-level module, and a plugin route at `/ui.js`.
  - A module plugin and an instance plugin each find their package (decision 2).
  - `CHECKS` entries for `GET` and `HEAD`: the shared fixture has no plugin with a module, so they prove 404 for both
    tenants; "the same module for two tenants" is in `test_plugin_ui.py`.
- [ ] **Step 2:** The code (decisions 1–3). The 404 code `plugin_ui.not_found` gets texts in core's `en.json` and
  `de.json` and an entry in `i18n.test.ts`. Then `just gen-client`. Run: PASS, with `uv run pytest -q`. Snapshot 2.

### Task 3: `loadPluginUi` and settings panels in core

**Files:**
- Create:
  - `js/core/src/registry/ui-modules.ts`, `js/core/src/registry/settings.ts`;
  - `js/core/test/ui-modules.test.ts`, `js/core/test/settings.test.ts`.
- Modify:
  - `js/core/src/registry/index.ts` (`UiContext`, `register(registry, context?)`, the point `settingsPanels`);
  - `js/core/src/api/client.ts` (`apiBaseUrl`);
  - `js/core/src/index.ts` (exports).

**Interfaces:**
- Consumes: `PluginOut.ui` (Task 2).
- Produces:

```ts
export interface UiContext { readonly client: ApiClient; readonly translator: Translator; readonly locale: string }
export interface UiPlugin { readonly name: string; register(registry: Registry, context?: UiContext): void }
export interface SettingsPanelContext extends UiContext { readonly workspaceId?: string }
export interface SettingsPanelContribution extends Contribution {
  readonly scope: 'tenant' | 'workspace' | 'user';
  readonly title: string; // a message key, or a plain string
  mount(element: HTMLElement, context: SettingsPanelContext): void | (() => void);
}
export interface UiModuleFailure { readonly plugin: string; readonly url: string; readonly error: unknown }
export interface LoadPluginUiOptions {
  client: ApiClient; registry: Registry; locale: string;
  translator?: Translator; baseUrl?: string; importModule?: (url: string) => Promise<unknown>;
}
export interface LoadPluginUiResult {
  readonly listed: boolean; readonly loaded: string[]; readonly failed: UiModuleFailure[];
}
export function loadPluginUi(options: LoadPluginUiOptions): Promise<LoadPluginUiResult>;
export function apiBaseUrl(client: ApiClient): string | undefined;
export function mountSettingsPanel(
  registry: Registry, panel: SettingsPanelContribution, element: HTMLElement, context: SettingsPanelContext,
): () => void;
```

- [ ] **Step 1:** Tests first (Vitest in core's `node` environment, a fake `fetch` and `importModule`, `location`
  stubbed with `vi.stubGlobal` where a case needs it, and a fake element for panels: core gets no DOM dependency;
  Review Focus 2). Run: FAIL.
  - Two plugins with modules and one without: both modules imported at the right absolute URLs (base `/scheduler`
    with `location` stubbed, and `https://api.example.com/scheduler`), `register` called with the registry and a
    context naming the client, translator and locale.
  - Hostile `ui` values (`https://evil.example/x.js`, `//evil.example/x.js`, `/v1/plugins/a/../b/ui.js?v=…`, another
    plugin's name, no `?v=`): nothing imported, each in `failed` with `"unexpected module address"`.
  - A module that rejects, one with no default export, and one whose `register` throws: each in `failed` with a
    `console.warn`, while the others load.
  - A second call imports nothing.
  - `GET /v1/plugins` answering 401, and failing on the network: `{listed: false, loaded: [], failed: []}`, with a
    warning; a later call that succeeds loads them.
  - `js/core/test/dist.test.ts` (or the existing build check): `dist/index.js` holds `webpackIgnore: true` and
    `@vite-ignore` at the `import(`.
  - Settings panels: a panel mounts into an element; the unmount function calls its cleanup once and empties the
    element; a panel whose `mount` throws is logged once and leaves the element empty; `list` with
    `requires` filters as other points do.
- [ ] **Step 2:** The code (decisions 3–6). Run: PASS, with `pnpm --filter @open-scheduler/core test` and
  `pnpm --filter @open-scheduler/core exec tsc --noEmit -p .`. Snapshot 3.

### Task 4: The CLI's extension point

**Files:**
- Modify: `cli.py`; `tests/test_cli.py`

**Interfaces:**
- Produces:

```python
ENTRY_POINT_GROUP = "open_scheduler.cli"

@dataclass(frozen=True)
class CommandContext:
    url: str | None                    # --url, else $OPEN_SCHEDULER_DATABASE_URL; None with database=False
    plugins: tuple[object, ...]        # --plugin, else $OPEN_SCHEDULER_PLUGINS
    disabled_plugins: tuple[str, ...]  # --disable, else $OPEN_SCHEDULER_DISABLED_PLUGINS
    parser: argparse.ArgumentParser    # the command's own, for usage errors (parser.error)

class CliCommands:
    def add(self, path: str, *, help: str, run: Callable[[argparse.Namespace, CommandContext], int],
            description: str | None = None, database: bool = True, plugins: bool = True) -> argparse.ArgumentParser
    def group(self, name: str, *, help: str) -> None  # a group's help, before or after its commands
```

- [ ] **Step 1:** Tests first, in `test_cli.py` (Review Focus 5). Run: FAIL.
  - A test extension (given through a monkeypatched `cli._extensions()`) adds `app serve` and `admin reset-password`.
    `main(["app", "serve", "--url", u])` runs it with the context. `$OPEN_SCHEDULER_DATABASE_URL` works.
  - A missing URL is a usage error naming the command.
  - `--plugin` loads, and `--disable` is passed through.
  - `database=False` has no `--url`.
  - `--help` lists them.
  - Broken extensions, each skipped with a warning on stderr while the library's commands still work: an import
    error, a callable that raises, a clash with `db`, a clash between two extensions, and a leaf named like a group.
- [ ] **Step 2:** The code (decision 7). The installed entry points are read with
  `importlib.metadata.entry_points(group=ENTRY_POINT_GROUP)`, in name order. Run: PASS. Snapshot 4.

### Task 5: The demo's UI module and settings page

**Files:**
- Create:
  - `examples/fastapi/src/demo_host/ui.js` (from `static/plugin-ui.js`, rewritten as a module of §3.1);
  - `examples/fastapi/static/settings.html`;
  - `js/e2e/tests/plugin-ui-module.spec.ts`.
- Modify:
  - `examples/fastapi/src/demo_host/plugin.py` (`ui_module`; a tenant settings panel's texts in `messages`);
  - every page that imported `/demo/plugin-ui.js` (`grep -rln plugin-ui --exclude-dir=node_modules --exclude-dir=.git
    --exclude-dir=private .`: `index`, `form`, `list`, `calendar`, `approvals`): build a client and a translator,
    sign in, then `await loadPluginUi(...)` before creating the elements; again after a user switch; still skipped
    with `?ui-plugins=off`;
  - `examples/fastapi/src/demo_host/app.py` (stop serving `/demo/plugin-ui.js`; serve `settings.html`);
  - `examples/fastapi/tests/test_app.py` (its assertions on `import('/demo/plugin-ui.js')` and the fetch of
    `/demo/plugin-ui.js` become assertions on `loadPluginUi` and the module route);
  - `js/package.json` (`scripts.lint` lints `../examples/fastapi/src/demo_host/ui.js` instead of the deleted file);
  - `js/elements/src/index.ts` (re-export what the pages need, see Interfaces);
  - `examples/fastapi/README.md`.
- Delete: `examples/fastapi/static/plugin-ui.js`.

**Interfaces:**
- Consumes: Tasks 2 and 3. The elements bundle (`/elements/os-elements.js`) re-exports only registry names today.
  Add what the pages need: `loadPluginUi`, `mountSettingsPanel`, `apiBaseUrl`, `createApiClient`,
  `createTranslator`, `loadServerPlugins` and `pluginMessages` (for `requires` and the panel's title).

- [ ] **Step 1:** Tests first. Run: FAIL.
  - `examples/fastapi/tests/test_plugin.py`: `GET /v1/plugins` lists `demo` with a `ui`, and the module route serves
    `ui.js`'s bytes.
  - `plugin-ui-module.spec.ts` (done-when 3):
    - the timeline shows a ticket on a bar and the "Comments…" item, both of which only the module adds;
    - `settings.html` mounts the demo's tenant panel with its title and text;
    - switching to the user scope unmounts it (its element is empty);
    - a module made to fail (`page.route` answering the module's URL with a syntax error) leaves the page working,
      with the warning in the console. No test-only switch in the demo.
- [ ] **Step 2:** The code. The existing `plugins.spec.ts` and `plugins-lifecycle.spec.ts` must pass unchanged,
  apart from how the page loads the plugin. Run: `cd examples/fastapi && uv run pytest -q`; `just lint`;
  `just e2e plugin-ui-module`; `just e2e plugins`. PASS. Snapshot 5.

### Task 6: Reads across workspaces, and holidays

**Files:**
- Create: `api/routes/holidays.py`, `tests/api/test_cross_workspace.py`, `tests/api/test_holidays_api.py`
- Modify:
  - `api/routes/bookings.py`, `api/routes/series.py` (optional `workspace_id`, `mine`, `approvable`);
  - `service/bookings.py`, `service/series.py` (the reads);
  - `engine/holidays.py` (`countries()`, `country(code)`, cached);
  - `schemas.py` (`HolidayCountryOut`, `HolidayCountryDetail`, `HolidayRegionOut`);
  - `storage/models.py` and a new migration `0013` (`ix_os_booking_created_by`);
  - `api/app.py`;
  - `tests/api/test_tenant_isolation.py` (new probes and `CHECKS`), `tests/api/test_privacy_sweep.py`;
  - `openapi.json`, `schema.ts`.

**Interfaces:**
- Produces:
  - `Bookings.list(workspace_id: uuid.UUID | None = None, *, …, mine: bool = False, approvable: bool = False)`,
    and the same parameters on `Series.list`;
  - the query flags `mine` and `approvable`;
  - `GET /v1/holidays/countries` → `list[HolidayCountryOut{code}]`;
  - `GET /v1/holidays/countries/{code}` → `HolidayCountryDetail{code, categories, languages,
    regions: list[HolidayRegionOut{code, name}]}`, 404 `holidays.unknown_country`.

- [ ] **Step 1:** Tests first (Review Focus 3). Run: FAIL.
  - Two workspaces the caller may view and one they may not: `mine` finds their bookings in both (created, booked
    for, and as a resource's user) and none in the third.
  - Someone else's private booking where the caller is a resource's user is listed only as the API would show it
    (redacted, or left out when `booking.view` says no).
  - `approvable` lists only requested bookings the approve endpoint would allow (Sam's `self_approve` case
    included), windowless; `approvable` with `status=confirmed` is empty.
  - A non-approver in a tenant with requested bookings: an empty page, with no booking read (a query counter on the
    session, or `workspace.approve` asked and no `booking.approve`).
  - A series whose only requested occurrences have started isn't approvable.
  - `workspace_id` plus the flags; neither a workspace nor a flag → 422 `value.invalid` on `workspace_id`; bookings
    with `mine` and neither a window nor `status` → 422.
  - 150 invisible bookings before visible ones still fill a page of 100.
  - `include=allowed,users` works across workspaces.
  - The same for series.
  - Tenant isolation: globex's same user id sees nothing of acme's.
  - Holidays: `DE` lists `BY` named "Bayern"; `BE`'s regions are named by their codes; categories include
    `public`; languages include `de` and are BCP 47 (`en-US`, not `en_US`); `XX` and `de` (lower case) → 404; the
    list holds `{code: "DE"}`; no tenant data.
  - The migration goes up and down on both databases (the existing migration tests pick `0013` up).
- [ ] **Step 2:** The code (decisions 11–14). `holidays.unknown_country` gets core texts and an `i18n.test.ts` entry.
  Then `just gen-client`. Run: PASS, with `uv run pytest -q`. Snapshot 6.

### Task 7: `purge_user`

**Files:**
- Create: `service/purge.py`, `tests/service/test_purge_user.py`
- Modify:
  - `service/__init__.py` (`Scheduler.purge_user`, `SchedulerSession.purge_user`, `forget_user` per decision 17);
  - `service/roles.py` (`remove_user_assignments`, decision 15);
  - `plugins/spec.py`, `plugins/declarations.py`, `plugins/__init__.py` (`PurgeContext`, hookspec `purge_user`);
  - `plugins/manager.py` (`Plugins.purge_user`, decision 16);
  - `data_out/ics_plugin.py` (its `purge_user`);
  - `schemas.py` (`PurgeReport`);
  - `api/routes/users.py` (docstring);
  - `tests/api/test_users_route.py`.

**Interfaces:**
- Produces:

```python
@dataclass(frozen=True)
class PurgeContext:
    tenant_id: str
    session: Session   # the purge's write: the tenant filter is on; flush, never commit
    now: datetime

class PurgeReport(_Out):
    user_id: str
    role_assignments: int
    notices: int                # recipient rows removed
    plugins: dict[str, int]     # each plugin's count

def purge_user(self, tenant_id: str, user_id: str) -> PurgeReport  # on Scheduler: as the library
def purge_user(self, user_id: str) -> PurgeReport                   # on SchedulerSession: as the caller
def remove_user_assignments(ctx: Context, s: OSSession, user_id: str) -> int  # service/roles.py
def purge_user(self, context: PurgeContext, user_id: str) -> dict[str, int]  # on Plugins
```

- [ ] **Step 1:** Tests first (Review Focus 4). Run: FAIL.
  - A user with assignments tenant-wide and in a workspace, as user principal, while a group's assignment stays;
    two notices, one shared with another user; and an ICS feed. After the purge:
    - the assignments are gone, with `role_assignment.deleted` events by `open-scheduler` (through `Scheduler`) or
      by the caller (through the session);
    - their recipient rows are gone, the unshared notice is gone, the shared one stays for the other user, and a
      notice stored with no recipient at all stays;
    - the feed is gone and its address 404s;
    - the report counts each.
  - The last admin → `LastAdmin`, nothing removed.
  - Two purges racing for the last two admins (two threads, PostgreSQL only, skipped on SQLite): exactly one
    succeeds.
  - Through the session: an admin whose role lacks a permission of the target's role → 403, nothing removed.
  - Another user also admin → allowed.
  - A group's tenant-wide admin assignment remaining → allowed.
  - A plugin whose `purge_user` raises: the error propagates and nothing is removed.
  - A plugin returning None counts 0.
  - The same user id in globex untouched.
  - Reserved ids, and ids outside 1–255 characters, raise `ValueError`.
  - Running it twice: the second report is all zeros.
  - `DELETE /v1/users` (decision 17): 204 after a purge; 404 when nothing was purged and the host doesn't know them;
    409 for the last admin; 403 for an assignment the caller may not unassign.
- [ ] **Step 2:** The code (decisions 15–17). Run: PASS. Snapshot 7.

### Task 8: The server's building blocks and discovery

**Files:**
- Create: `server/blocks.py`, `tests/server/test_blocks.py`
- Modify:
  - `server/__init__.py` (re-exports);
  - `server/app.py` (uses the blocks; private copies removed);
  - `server/database.py` (`MigrationHistory`, `extra=`);
  - `identity/keys.py` (`metadata()`, `form=`, `headers=`, `FetchError.status` and `body`);
  - `tests/identity/test_keys.py`.

**Interfaces:**
- Produces:
  - `open_scheduler.server`: `BodyLimit(app, limit)`, `PublicUrl(app, url)`, `StrictCors`,
    `cors_middleware(origins, extra_headers=()) -> Middleware`, `ReadinessProbe(database, plugins, extra=())`
    (awaitable, returns `str | None`), `GetOnlyRoute(endpoint)`, `worker_lifespan(scheduler, *, run_jobs=True)` (an
    async context manager), `MigrationHistory(name, version_table, config)`, `prepare_database(database, plugins, *,
    migrate, extra=())`, `readiness(database, plugins, histories=None, extra=())`, `MIGRATION_LOCK`;
  - `DiscoveredKeys.metadata() -> Mapping[str, object]`;
  - `default_fetch(url, *, form: Mapping[str, str] | None = None, headers: Mapping[str, str] | None = None,
    deadline_s=…, limit=…) -> bytes`;
  - `FetchError.status: int | None`, `FetchError.body: str | None`.

- [ ] **Step 1:** Tests first. Run: FAIL.
  - `test_blocks.py` builds a small Starlette app from the public names alone: a body over the limit → 413; the
    public URL's scheme and root path; an unlisted origin gets no CORS headers; the probe's answer; GET-only → 405
    for POST; the worker lifespan starts and stops a scheduler's worker.
  - An extra history (a throwaway Alembic history under `tmp_path` with its own version table): `readiness` says
    it's behind until `prepare_database(..., migrate=True, extra=[it])` runs it; a second run changes nothing; on
    PostgreSQL it runs inside the advisory lock (two concurrent prepares both succeed, one waits).
  - `import open_scheduler.server as s; s.__all__` lists them.
  - Keys:
    - `metadata()` returns the whole document after a fetch, through a test fetcher;
    - `KeysUnavailable` when none could be read;
    - `default_fetch(url, form=…, headers={"Authorization": …})` against a local `http.server` thread POSTs the
      encoded form with the content type and the header; a `Content-Type` in `headers` is refused (`ValueError`);
    - a 400 answer raises `FetchError` with `status == 400` and its body's first 2 KiB, and `str(error)` doesn't hold
      the body;
    - a redirect is still refused.
- [ ] **Step 2:** The code (decisions 8–10). The engine's suites (`tests/server/`) pass with only import changes.
  Run: PASS. Snapshot 8.

### Task 9: Docs, roadmap, and the whole suite

**Files:**
- Modify:
  - `docs/getting-started.md`:
    - §13: plugin UI modules and settings panels;
    - a new "§21. Building an app on the library": the CLI extension point, the server's building blocks,
      `purge_user`;
    - the reads across workspaces and holidays, where bookings, series and calendars are;
    - the engine section: `DELETE /v1/users` purges (and feeds are deleted, not paused);
    - the link to `static/plugin-ui.js` (around line 1547) now points at `src/demo_host/ui.js`;
    - plugin UI modules: world-readable, no secrets, one self-contained file; embedded hosts on another origin add
      their own CORS and a `script-src` entry; a host that wraps the mount in token sign-in lets
      `/v1/plugins/*/ui.js` through, as it does feeds;
    - CLI extensions import lightly; `Intl.DisplayNames` for country names.
  - `python/open-scheduler/tests/test_docs.py` (pins, including the one on `static/plugin-ui.js`),
    `docs/roadmap.md` (part B done), `docs/specs/2026-12-06-m7-app.md` (§3.5's holiday path and country names, per
    decision 14).

- [ ] **Step 1:** Docs and their pins. Python examples in the guide only where they run (the docs test runs them in
  order, and its count assertion is updated).
- [ ] **Step 2:** Run `just lint`, `just test`, `just e2e` (the whole Playwright suite: the demo's pages changed),
  `just e2e-ui-only`, `just e2e-examples` and `just test-pg`: exit 0 each. Snapshot 9. Ledger the results.
