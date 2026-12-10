# M9 Part A: Providers and Settings Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Execution method chosen by the owner:** native (implemented in one session). A sub-agent on the Fable model
> reviews this plan before it is committed. After the last task, another reviews and tests the whole batch
> thoroughly, **before anything is committed**. The findings are fixed, and only then is the batch committed to `main`
> and pushed.

**Goal:** The first of M9's four parts (spec §2). Part A adds:

- **sealed secrets in the library** (`open_scheduler.secrets`), moved from the app with one registry of sealed columns,
  one fingerprint row and one rotation, and an explicit `secret_key` for embedded hosts (spec §2.5);
- **`open-scheduler-ai`**, a new package and built-in plugin `ai`, with its tables, its environment settings, and a
  status route (spec §2.1, §2.4);
- **providers:** Anthropic, OpenAI and OpenAI-compatible endpoints behind one `Provider` interface, through our own
  pinned `httpx2` transport, with explicit credentials, structured answers and one error vocabulary (spec §2.2, §2.3);
- **settings at three levels** (environment, instance, organization), the organization's API, the test call, the model
  list, **limits** (throttle, daily ceiling, sharing) and **use counts** (spec §2.4, §2.6, §2.7, §2.9);
- **the app:** the instance API, the app's construction of the plugin with its secrets and instance settings, the
  Instance → AI and Organization → AI screens, both images with the package (spec §2.9, §2.10, §2.1);
- **docs** and done-when 1–6.

Parts B–D use what part A builds: `Provider.complete`, the effective settings, `check_limits`/`record_usage`, and the
plugin's tables and routes. Part A ships no AI feature a person can use yet beyond "Test".

**Architecture:**

- **Secrets in the library.** `open_scheduler/secrets.py` holds `SecretBox` (the app's code, labels unchanged),
  `EncryptedColumn(table, column, key_column="id")`, `SecretError`, the `SecretStore` protocol, the registry and
  `rotate_secrets`. `Scheduler`/`create_app` take `secret_key`/`secret_key_old` (bytes) or `secrets` (a `SecretStore`);
  the engine reads `OPEN_SCHEDULER_SECRET_KEY(_FILE)` and `…_OLD`. A new core table `os_secret_key` keeps the
  fingerprint. The app keeps its key file and its `SecretError(StartError)` for start-up messages, and imports the rest.
- **The plugin owns its settings.** The entry point's `AiPlugin` is the only instance (an installed plugin can't be
  replaced by one given in code: `manager.py` raises "two plugins are named"). It reads the environment when the
  scheduler loads it. The app finds it in `scheduler.plugins` and calls `ai.attach(host)` after `create_app`, as it does
  `email.attach(state)`; `host` answers the share default (from `organization_creation`, read on every call, so a change
  needs no restart) and the app's environment. Without `attach` (the engine) the share default is `all`.
- **Providers are the plugin's**, registered under the entry point group `open_scheduler_ai.providers`; the core's hook
  specification doesn't change. The SDKs are imported only when a provider of their kind is built.
- **One transport, on `httpx2`.** The current `anthropic` and `openai` SDKs are built on `httpx2` (the `httpx` 2 line,
  already the repo's test client) and take `http_client: httpx2.Client`. Ours is `httpx2.Client(transport=
  httpx2.HTTPTransport` over an `httpcore2.ConnectionPool(network_backend=PinnedBackend(allow_private))`,
  `follow_redirects=False`, `trust_env=False`)`. `PinnedBackend.connect_tcp` runs the library's `delivery.check` on the
  host and dials the checked address, so TLS's name and `Host` stay the URL's. A 3xx answer is `ai.provider_error`;
  answers are cut at 4 MiB. `HTTPS_PROXY`/`https_proxy` from the environment, when set, is used for public hosts
  through `httpcore2`'s proxy pool (the address check then applies to the proxy's own address, which the operator
  chose); `NO_PROXY` is honoured.

**Tech Stack:** Python 3.11+, FastAPI, SQLAlchemy 2, Alembic (plugin migrations), `httpx2`, `anthropic`, `openai`,
`cryptography`; React + TypeScript (app-web), Vitest, Playwright; ICU messages (en, de).

**Spec:** `docs/specs/2026-12-10-m9-ai.md`. The parts that bind this plan: §1.4 items 1–6, §2 whole, §6, §7 (part A's
rows), §8 (the provider, secrets and limits bullets), §9 (part A's docs), §11 decisions 1, 2, 6, 7, 8, 11.

## Global Constraints

- MIT; new dependencies only with licenses on spec §2.1's allowed list; the license test reads `python/uv.lock`.
- Bryntum Community only; no Bryntum change in this part.
- The core's hook specification gains only `sealed_columns()`; nothing AI-specific enters the library.
- Never let the SDKs read the environment: every client gets `api_key`, `base_url`, `max_retries=0`, our `http_client`,
  and for OpenAI `organization=None`/`project=None` set explicitly (a keyless compatible endpoint gets the placeholder key
  `"none"`, never `OPENAI_API_KEY`); Anthropic's `ANTHROPIC_CUSTOM_HEADERS`, OpenTelemetry and log variables and OpenAI's
  `OPENAI_ORG_ID`/`OPENAI_PROJECT_ID`/`OPENAI_CUSTOM_HEADERS` are neutralised (explicit arguments where the SDK takes
  them, else the transport drops headers we didn't set). A test sets each variable and checks the wire request.
- A key is never returned, logged, put in a problem body, a `repr`, an exception message or a test snapshot; the hint is
  the last four characters only for keys of 20 or more (spec §1.4 item 2).
- CI never calls a real provider (spec §1.4 item 17).
- Tenant isolation test for every new endpoint, on SQLite and PostgreSQL (CLAUDE.md §4.12).
- en and de messages for every new string; app strings in `js/app-web/src/i18n/{en,de}.json`, server strings in the
  plugin's `messages()`.
- Stored secrets keep their exact format (`v1.<fingerprint>.<b64>`, HKDF labels `open-scheduler-app …`) and the key
  text is used as its bytes (the app's rule, 32 bytes at least): an existing database opens unchanged.
- `cryptography` stays optional for the library: `open_scheduler.secrets` imports it lazily, and `create_app` works
  without it (a subprocess test hides it).
- Plugin tables follow the storage rules: tenant data in `Record`/`TenantScoped` tables under the automatic filter;
  instance-wide data in `SystemTable`s read and written through system sessions only.
- Public commits as tony158 with the noreply address; fixtures use `.example`/`.test`/`.invalid`.

## Review Focus

1. **A key never leaks.** Through every read (`GET settings`, the instance API, status), every error (a provider's 401
   quoting the key, a `SecretError`, a validation error echoing the PUT body), the log line, `repr()` of the settings
   and provider objects, and the test call's answer. A key shorter than 20 characters has no hint.
2. **Rotation across owners.** With the app's TOTP, OIDC, email and SMTP secrets and the plugin's keys (instance row
   and two organizations' rows) sealed under key K1, starting with K2 and K1 as old, then `rotate-secrets`, then
   starting with K2 alone: every value opens; a value neither key opens changes nothing and names its table and column.
   An existing app database (fingerprint in `osa_setting`) migrates to `os_secret_key` and opens unchanged; the
   library's `open-scheduler rotate-secrets` on an app database re-seals the app's values too.
3. **SSRF.** A compatible base URL that resolves to 127.0.0.1, 10/8, 169.254.169.254, `::1`, an IPv4-mapped IPv6
   address, or a name that resolves public then private (rebinding: checked once, pinned): refused unless
   `OPEN_SCHEDULER_AI_PRIVATE_NETWORKS=true`; a 302 from the provider is never followed; `http://` to a public
   address is refused even with private networks on; the test call and the model list use the same checks.
4. **Which key is used.** Organization X with its own key, Y on the instance's, Z off, W created by a stranger on an
   instance where anyone may create organizations: X's requests use X's key only; Y's the instance's; Z's none (409);
   W's none unless the instance admin set `share: all`. Environment values win over the instance row field by field,
   and the organization's choice wins over both for that organization.
5. **Typos and missing pieces.** `OPEN_SCHEDULER_AI_FEATUERS` stops the engine and the app with a sentence naming it; the
   engine without a secret key starts, takes the key from the environment, and answers 422 `ai.no_secret_key` to a PUT
   with a key; a provider SDK missing from the environment (the extra not installed) answers `ai.provider_missing` with
   the pip command, not an import error.

Each line's tests go to the task that owns the code: 1 to Tasks 4, 5 and 6; 2 to Tasks 1 and 2; 3 to Task 4; 4 to
Tasks 5 and 6; 5 to Tasks 3, 4 and 5.

## Decisions made while planning (ledgered as rulings in Task 1)

1. **`EncryptedColumn(table, column, key_column="id")`** lives in `plugins/declarations.py` (no `cryptography` import), so
   rotation works for any table whose rows have one key column; no sealed column has a composite key.
2. **Rotation takes its sources explicitly, no global registry:** `rotate_secrets(database, box, *, plugins, extra=())`
   re-seals the plugins' `sealed_columns()` and the `extra` rotators (`ColumnRotator`, and the app's own
   `SettingFieldRotator` for `osa_setting` JSON fields). The app passes its rotators from `cli.extend`, which runs on
   every invocation, so `open-scheduler app rotate-secrets` and the library's `open-scheduler rotate-secrets` on an app
   database re-seal the same set; a test runs the library command against an app database.
3. **Rotation runs on Core statements in one system transaction** (`db.system_write()`), across tenants, as today.
4. **The fingerprint moves** to a core `SystemTable` `os_secret_key` with one seeded row (fixed id, `fingerprint` NULL),
   so the first start stores it atomically by `UPDATE … WHERE fingerprint IS NULL`, as the app does today. The app's
   migration copies `osa_setting['secret_key']` into it and deletes the old row (migration order is core, plugins,
   app, so the core table exists first).
5. **`SecretError`:** the library's is a `ValueError`, its messages host-neutral ("run the host's rotate-secrets
   command"); the app's subclasses both it and `StartError`, keeps its wording, and existing `except` clauses work.
6. **Settings tables:** `osp_ai_instance` (a `SystemTable`, one fixed-id row: provider, model, base_url, key_sealed,
   allowed_base_urls, features, share, ceiling, throttle_booking, throttle_setup, fallback, updated_at, updated_by),
   read through `scheduler.system_read()` and written through `db.system_write()`; `osp_ai_setting` (a `Record`, one
   per tenant: mode `instance|own|off`, provider, model, base_url, key_sealed, setup_on, booking_on, private_types, mcp,
   ceiling, updated_at, updated_by). Two sealed columns. Ruling against spec §2.4's "`tenant_id` NULL is the
   instance's row": same behaviour, storage rules kept.
7. **Counters are tenant-keyed `SystemTable`s** (`osp_ai_throttle(tenant_id, user_id, feature, window_start, count)`,
   `osp_ai_usage(tenant_id, day, feature, requests, input_tokens, output_tokens, errors)`), upserted with the dialect's
   `on_conflict_do_update` in their own short system transactions (the `KnownUsers._upsert` pattern): the throttle
   before the call, the usage after it, so a failed call is still counted and throttled. Every read filters by the
   caller's tenant explicitly, and the isolation tests cover them.
8. **Status in part A** answers `setup` and `booking` as "a provider is effective and the feature is on"; `mcp` is the
   organization's switch and the host's feature list (part D builds the route).
9. **The test call** asks for `{"ok": true}` against a one-field schema with `max_output_tokens` 1,000 and a 20 s
   deadline; it is counted in usage (feature `test`) and throttled like setup. Its answer is `{ok, model, latency_ms}`
   or the problem with the provider's message for the admin.
10. **The model list** is the SDKs' `models.list()`, cut to 200 ids, sorted; a failure gives `[]` and the screen offers a
    text field.
11. **The app holds no AI table.** Its `/api/app/v1/instance/ai` routes call the plugin's instance functions.
12. **Share default** comes from the attached host on every `effective()` call: `none` while `organization_creation ==
    "everyone"`, else `all`; an explicit `share` in the instance row or environment wins.
13. **Secrets on the scheduler:** `Scheduler.secrets: SecretStore | None`, settable after construction. The engine sets
    it from its variables at `create_app` (`secret_key=`, `secret_key_old=` parameters; the fingerprint is checked at
    the first start of the worker/lifespan, which touches the database); the app assigns its box in `start._finish`,
    after it loads its key file, as it does the file store.
14. **The key text** is used as bytes (`key_from_text(text) = text.encode()`, at least 32), the app's rule. The engine's
    `OPEN_SCHEDULER_SECRET_KEY(_FILE)`/`_OLD(_FILE)` join the engine's names; the app keeps reading the same four names
    itself and the engine's settings skip them when the app parses (the app's `_split` gets them first), so `describe`
    lists them once. A test: the same text gives the same fingerprint in engine and app.
15. **Generated types:** the plugin's routes are rendered into `python/open-scheduler-ai/openapi.json` (a drift test, a
    `just gen-client` line) and `js/app-web` generates `ai-schema.ts` from it, so the Organization screen uses
    generated types (CLAUDE.md §4.2).
16. **The e2e stub** is a small Python server in `tests/e2e_servers.py`'s style (OpenAI-compatible `/v1/models` and
    `/v1/chat/completions` from fixtures), started by the app's e2e config with
    `OPEN_SCHEDULER_AI_PRIVATE_NETWORKS=true`.
17. **Image sizes:** measured in Task 7 against the app's 270 MB and the engine's 250 MB budgets; a budget passed is
    raised by what the SDKs need, ruled with the measured sizes.
18. **Typos stop cleanly:** the engine's `checked_server` and the app's `serve` catch `PluginError` and print its
    sentence, no traceback; the strict-name check exempts Kubernetes service links (`*_SERVICE_*`, `*_PORT*`), as the
    engine's warning does.

## File Structure

- `python/open-scheduler/src/open_scheduler/secrets.py` (new): box (lazy `cryptography`), store protocol, rotators,
  `rotate_secrets`, `check_fingerprint`, `key_from_text`.
- Library storage: `SecretKeyRow` (`os_secret_key`, seeded) and its migration; `plugins/declarations.py`
  (`EncryptedColumn`), `plugins/spec.py` (`sealed_columns`); `service/__init__.py` (`Scheduler.secrets`), `api/app.py`
  (`secret_key`, `secret_key_old`), `server/settings.py` (the four names), `server/app.py` (`checked_server` catches
  `PluginError`), the library CLI (`rotate-secrets`); library `pyproject.toml` (`secrets` extra).
- App: `secrets.py` (key file, app `SecretError`, `SettingFieldRotator`, rotator list), `start.py` (assigns the box),
  `cli.py` (`extend` passes rotators; `serve` catches `PluginError`), `state.py`, `second_factor.py`, `outbox.py`,
  `oidc/*`, `mail/*` (`config.py` and its `seal_setting` callers), `api/routes_instance.py` (the SMTP password's
  `seal_setting`), an app migration (fingerprint move).
- `python/open-scheduler-ai/` (new): `pyproject.toml`, `README.md`, `openapi.json`, `src/open_scheduler_ai/{__init__,
  plugin,environment,models,settings,limits,usage,routes,messages,testing}.py`, `providers/{__init__,base,transport,
  anthropic,openai}.py`, `migrations/`, `tests/…`.
- `python/pyproject.toml` (member, root dependency, `tool.uv.sources`, pyright `include`, ruff first-party),
  `python/uv.lock`, `open-scheduler-app/pyproject.toml` (`open-scheduler-ai[anthropic,openai]`),
  `open-scheduler-app/tests/conftest.py` (test databases migrated with the `ai` plugin), `justfile`, `ci.yml`.
- App wiring: `app.py` (`ai.attach(host)`), `api/routes_instance.py`, `api/schemas.py`.
- `js/app-web/src/admin/{instance-ai,organization-ai}.tsx` (new), `layout.tsx`, `routing/routes.tsx`,
  `i18n/{en,de}.json`, `api/ai-schema.ts` (generated), `api/app-schema.ts` (regenerated), tests
  `test/admin-instance-ai.test.tsx`, `test/admin-organization-ai.test.tsx`.
- `python/open-scheduler-app/tests/e2e_servers.py` (or the repo's e2e server module): the AI stub;
  `js/e2e/tests-app/ai-settings.spec.ts`, `playwright.app.config.ts`.
- `deploy/app/Dockerfile`, `deploy/engine/Dockerfile`, both `.dockerignore`s, `check-context.sh`, both `smoke.sh`.
- `docs/ai.md` (new), `docs/self-hosting.md`, `docs/getting-started.md`, README, roadmap.

### Task 1: Sealed secrets in the library

**Files:** see File Structure, "Library"; `tests/test_secrets.py` (new, ported from the app's and extended),
`tests/server/test_settings.py`, `tests/server/test_imports.py`.

**Interfaces:**
- Produces: `open_scheduler.secrets`: `SecretBox(current: bytes, old: bytes | None = None)` with `.seal(plain, *, where,
  row_id)`, `.open(sealed, *, where, row_id)`, `.needs_rotation(sealed)`, `.fingerprint`, `.old_fingerprint`;
  `SecretStore` protocol (the same three methods plus `fingerprint`); `SecretError(ValueError)`; `Rotator` protocol
  (`rotate(connection, box) -> int`); `ColumnRotator(EncryptedColumn)`; `rotate_secrets(database, box, *, plugins:
  Plugins, extra: Sequence[Rotator] = ()) -> int`; `check_fingerprint(database, box) -> str | None`;
  `key_from_text(text: str) -> bytes`.
- `open_scheduler.plugins.EncryptedColumn(table, column, key_column="id")`; hook `sealed_columns() ->
  Sequence[EncryptedColumn]`.
- `Scheduler.secrets: SecretStore | None` (settable); `create_app(…, secret_key: bytes | None = None, secret_key_old:
  bytes | None = None)`.
- Engine variables `OPEN_SCHEDULER_SECRET_KEY(_FILE)`, `OPEN_SCHEDULER_SECRET_KEY_OLD(_FILE)`; CLI
  `open-scheduler rotate-secrets`.

- [ ] **Step 1: Write the failing tests:** round trip; binding to table, column and row; a literal sealed by the app's
  current code opens (fixture captured before the move); `needs_rotation`; `rotate_secrets` re-seals a plugin's
  `sealed_columns()` column and an `extra` rotator across two tenants, and a value neither key opens raises naming
  table and column with nothing changed; `check_fingerprint` stores on the seeded row, accepts the old during rotation,
  refuses another; the engine reads the `_FILE` forms; the same key text gives the app's fingerprint; `repr(box)` holds
  no key; `create_app` works with `cryptography` hidden (subprocess, import blocker) and `Scheduler.secrets` is None
  without a key; `tests/server/test_imports.py` still passes (the module doesn't import `server`).
- [ ] **Step 2: Run:** `cd python && uv run pytest open-scheduler/tests/test_secrets.py -p no:cacheprovider`.
  Expected: FAIL (no module).
- [ ] **Step 3: Implement** everything in Interfaces.
- [ ] **Step 4: Run** again, then `uv run pytest open-scheduler/tests/plugins open-scheduler/tests/server
  open-scheduler/tests/storage open-scheduler/tests/test_secrets.py -p no:cacheprovider`. Expected: PASS.

### Task 2: The app on the library's secrets

**Files:** see File Structure, "App"; app tests `test_secrets.py`, `test_cli.py`, and the tests that import
`open_scheduler_app.secrets`.

**Interfaces:**
- Consumes: Task 1.
- Produces: the app's `SecretError(open_scheduler.secrets.SecretError, StartError)`; `SettingFieldRotator(key, field)`;
  `app_rotators() -> list[Rotator]` (its three columns and the SMTP password); `start._finish` assigns
  `state.scheduler.secrets = box`; `open-scheduler app rotate-secrets` calls the library's `rotate_secrets` with the
  scheduler's plugins and `app_rotators()`; the library CLI, run through the app's `cli.extend`, gets them too.

- [ ] **Step 1: Write the failing tests:** an app database with the fingerprint in `osa_setting` upgrades and opens
  unchanged (fingerprint now in `os_secret_key`, the old row gone); `rotate-secrets` re-seals TOTP, OIDC, email, the
  SMTP password and a test plugin's `sealed_columns()` column together; the library's `rotate-secrets` on an app
  database re-seals the same set; existing app secret tests pass against the moved code.
- [ ] **Step 2: Run:** `uv run pytest open-scheduler-app/tests/test_secrets.py open-scheduler-app/tests/test_cli.py
  -p no:cacheprovider`. Expected: FAIL on the new tests.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the app's whole suite: `uv run pytest open-scheduler-app/tests -p no:cacheprovider`.
  Expected: PASS.

### Task 3: The package, its tables and its environment

**Files:** see File Structure, "`python/open-scheduler-ai/`" (package, `plugin.py`, `environment.py`, `models.py`,
`messages.py`, migrations) and the workspace wiring line; `tests/{conftest,test_package,test_environment,
test_licenses}.py`; `open-scheduler/src/open_scheduler/server/app.py` and the app's `cli.py` (clean `PluginError`
stop).

**Interfaces:**
- Produces: `AiPlugin` (`OPEN_SCHEDULER_NAME = "ai"`) with `attach(host: AiHost)`; `AiHost` protocol
  (`share_default() -> Literal["all","none"]`); `read_environment(environ) -> AiEnvironment` (raises `PluginError`
  naming an unknown `OPEN_SCHEDULER_AI_*`; exempts Kubernetes service-link names; knows all of spec §2.4's names,
  `PROPOSAL_URL` included); tables `osp_ai_instance` (system, seeded), `osp_ai_setting` (record), `osp_ai_throttle`,
  `osp_ai_usage` (tenant-keyed system tables); `sealed_columns()` answers both `key_sealed` columns; `messages()` en/de;
  `GET /v1/plugins/ai/status`.

- [ ] **Step 1: Write the failing tests:** the entry point loads `ai`; its migrations make the four tables on SQLite
  and PostgreSQL; `OPEN_SCHEDULER_AI_FEATUERS` stops the engine (`checked_server`) and the app (`serve`) with one
  sentence naming it, no traceback; each variable parses (`_FILE`, comma lists, booleans); a service-link name passes;
  `status` with nothing set answers all false; the license test.
- [ ] **Step 1b: The license test** resolves the lock's closure for the app with `open-scheduler-ai[anthropic,openai]`,
  reads each installed package's license metadata (the `tests/test_dependencies.py` pattern), uses a small checked-in
  table for packages not installed on this platform, and fails on one outside spec §2.1's list; a planted unknown
  license in a fixture table makes it fail.
- [ ] **Step 2: Run:** `uv run pytest open-scheduler-ai/tests -p no:cacheprovider`. Expected: FAIL.
- [ ] **Step 3: Implement** the package, the wiring (root and app dependencies, `tool.uv.sources`, pyright, ruff, `uv
  lock`), the app's test databases migrated with the `ai` plugin, and the `just test`/`test-pg` and CI lines.
- [ ] **Step 4: Run** `uv run pytest open-scheduler-ai/tests open-scheduler-app/tests -p no:cacheprovider`.
  Expected: PASS (the app's readiness sees `ai` migrated).

### Task 4: Providers and the transport

**Files:** `src/open_scheduler_ai/providers/{__init__,base,transport,anthropic,openai}.py`, `testing.py`;
`tests/providers/{test_transport,test_anthropic,test_openai,test_registry,test_environment_ignored}.py` with recorded
exchanges in `tests/providers/exchanges/*.json`.

**Interfaces:**
- Produces: `Provider` protocol, `Completion`, `Message`, `Answer`, `Usage`, `ProviderSettings(kind, model, base_url,
  key, fallback)` (its `repr` hides the key); `ProviderError(code, detail_for_admin, retry_after=None)` with spec
  §2.2's codes plus `ai.provider_missing`; `build_provider(settings, *, allow_private: bool, environ) -> Provider`;
  `pinned_client(*, allow_private, environ, connector=None) -> httpx2.Client` (the `connector` seam replaces the
  network backend in tests); `list_models(…) -> list[str]`; the entry point group `open_scheduler_ai.providers`;
  `FakeProvider`.

- [ ] **Step 1: Write the failing tests:**
  - transport: loopback, private, link-local, `::1`, IPv4-mapped IPv6 refused unless allowed; a name resolved once and
    dialled at the checked address with the URL's host as TLS name (a resolver stub returning public then private); a
    302 refused; `http` to a public address refused even with private allowed; over 4 MiB refused; `HTTPS_PROXY` used
    for a public host and `NO_PROXY` honoured;
  - Anthropic: the request body (model, `output_config.format` with the schema, `output_config.effort`, `max_tokens`,
    no prefill, explicit key and base URL); a JSON answer parsed; `refusal` → `ai.refused`; `max_tokens` stop →
    `ai.too_long`; 401 → `ai.key_refused` with the key nowhere in the error; 429 with `retry-after` retried once inside
    the deadline; usage read; fallback off unless set (then the beta header and `fallbacks`);
  - OpenAI: `response_format` `json_schema` strict; `json_object` when the schema is None; a compatible endpoint that
    answers 400 to `json_schema` retried with `json_object`; `max_completion_tokens` vs `max_tokens`; `refusal` and
    `content_filter` → `ai.refused`; `length` → `ai.too_long`; a keyless endpoint sends no `OPENAI_API_KEY`;
  - both: non-JSON or off-schema → `ai.bad_answer`; each of `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`,
    `ANTHROPIC_CUSTOM_HEADERS`, `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `OPENAI_ORG_ID`, `OPENAI_PROJECT_ID`,
    `OPENAI_CUSTOM_HEADERS` set and absent from the wire request; a missing SDK → `ai.provider_missing` with the pip
    command.
- [ ] **Step 2: Run:** `uv run pytest open-scheduler-ai/tests/providers -p no:cacheprovider`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** again. Expected: PASS.

### Task 5: Settings, limits, counts and the organization's API

**Files:** `src/open_scheduler_ai/{settings,limits,usage,routes}.py`, `openapi.json`; `tests/{test_settings,
test_limits,test_usage,test_routes,test_isolation,test_openapi}.py`.

**Interfaces:**
- Consumes: Tasks 1, 3, 4.
- Produces: `effective(scheduler, tenant_id) -> Effective(provider: ProviderSettings | None, features, mcp, ceiling,
  private_types)`; `check_limits(scheduler, tenant_id, user_id, feature)` (429 `ai.throttled`/`ai.ceiling`);
  `record_usage(scheduler, tenant_id, feature, usage: Usage | None, *, error: bool)`; `instance_read(scheduler)`,
  `instance_write(scheduler, changes, *, by)`, `instance_usage(scheduler, months)` for the app; the routes `GET
  status`, `GET|PUT settings`, `POST settings/test`, `GET usage`, `GET models` (spec §2.9), `tenant.admin` for all but
  status.

- [ ] **Step 1: Write the failing tests:** precedence (environment > instance row, field by field; the organization's
  mode and fields win for it); Review Focus 4's four organizations, and W's share flipping when the host's answer
  changes, with no restart; PUT with a key seals it (`v1.…` in the row), GET shows `key_set` and the hint rule; PUT
  with a key and no secret store → 422 `ai.no_secret_key`; a 422 for a malformed PUT doesn't echo the key; a base URL
  off the instance's list → 422 `ai.base_url_not_allowed`; the test call with the fake provider and a failing one (the
  admin sees the provider's message, cut to 300), counted and throttled; the model list; the throttle (instance
  limits, default 20 booking / 5 setup per 10 minutes) and the ceiling through a probe route; a failed call still
  counts; counts per day and feature summed per month; the log line holds feature, duration, tokens and code and no
  text or key (caplog); tenant isolation for every route and counter; a non-admin gets 403 on all but status; status
  hides provider and key; the OpenAPI drift test.
- [ ] **Step 2: Run:** `uv run pytest open-scheduler-ai/tests -p no:cacheprovider`. Expected: FAIL on the new tests.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** again; the concurrent first-request test on PostgreSQL with `just test-pg`'s AI line when
  PostgreSQL is free. Expected: PASS.

### Task 6: The app: attach, instance API, screens

**Files:** see File Structure, "App wiring" and `js/app-web/…`; tests `open-scheduler-app/tests/api/
test_instance_ai.py`, `js/app-web/test/admin-instance-ai.test.tsx`, `admin-organization-ai.test.tsx`.

**Interfaces:**
- Consumes: Task 5's functions and routes; Task 3's `attach`.
- Produces: `/api/app/v1/instance/ai` (`GET`, `PUT`, `DELETE`, `POST test`, `GET usage`) for a recently confirmed
  instance admin; Instance → AI; Organization → AI (`tenant.admin`); both read `GET /v1/plugins/ai/status`.

- [ ] **Step 1: Write the failing tests:** the instance routes (confirmation required, environment fields read-only,
  key write-only, share default following `organization_creation` live); the screens: fields, "Test" outcome lines,
  "set, ends in …", Replace/Remove, read-only environment values, private networks as the operator set it, the
  fallback's sentence, the MCP switch's sentence, private types in booking, the "what is sent" text and docs link, the
  use table; German complete (the i18n test).
- [ ] **Step 2: Run:** `uv run pytest open-scheduler-app/tests/api/test_instance_ai.py -p no:cacheprovider`; `cd
  js/app-web && npx vitest run test/admin-instance-ai.test.tsx test/admin-organization-ai.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement**, with `just gen-client` producing `ai-schema.ts` and `app-schema.ts`.
- [ ] **Step 4: Run** again, then `pnpm lint` and the type check in `js/`. Expected: PASS, clean.

### Task 7: Images, e2e, docs and done-when

**Files:** both Dockerfiles and `.dockerignore`s, `check-context.sh`, both `smoke.sh` (a step: status answers all
false; the app's instance AI route answers; the engine's status route answers), the e2e stub,
`js/e2e/tests-app/ai-settings.spec.ts`, `playwright.app.config.ts`; `docs/ai.md`, `docs/self-hosting.md`,
`docs/getting-started.md`, README, roadmap; docs tests.

- [ ] **Step 1: Write the failing tests:** the docs tests (`docs/ai.md`: "Turning it on", "Providers", "What is sent
  and kept", "Limits and counts"; self-hosting: the variables, `rotate-secrets`, `HTTPS_PROXY`; getting started:
  `secret_key`); the e2e spec (the instance provider set to the stub, "Test" works, an organization admin chooses "Use
  the instance's" and status turns on); the smoke steps.
- [ ] **Step 2: Run** the docs tests. Expected: FAIL.
- [ ] **Step 3: Implement**; build both images; `just app-smoke` and the engine's smoke if Docker answers (else a
  ruling); measure both images (decision 17).
- [ ] **Step 4: Run** the docs tests and `just e2e-app` (one Playwright run at a time). Expected: PASS.

### Task 8: Verification and review

- [ ] `just lint`; `just test`; `just test-pg` (in the background, one PostgreSQL run at a time); `just e2e`;
  `just e2e-ui-only`; `just e2e-app`; both smokes if Docker answers.
- [ ] A Fable sub-agent reviews and tests the whole batch (the diff without generated files, the plan, the spec, this
  Review Focus verbatim, the ledger's rulings; no PostgreSQL, e2e or Docker; no edits).
- [ ] One fix pass for Critical and Important findings, each RED→GREEN, then the whole suite green.
- [ ] Commit as tony158 with `-s` after a dry run; `scan_push` into a file and read it; push; copy the ledger to
  `private/ledgers/`; update the memory.
