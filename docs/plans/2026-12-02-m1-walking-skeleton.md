# M1 Walking Skeleton Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Execution method chosen by the owner:** native (implemented in one session), then one thorough review and test
> pass by a sub-agent on the Fable model over the whole branch, then merge to `main`.

**Goal:** The thinnest slice of the library through every layer: data model, storage with tenant isolation, the
capacity check, the mountable REST API, the generated TS client and `<os-timeline>`, runnable with `just demo`.

**Architecture:** A Python package (`open_scheduler`) layered engine → storage → service → api, with host hooks and
pluggy plugins; a pnpm workspace with `@open-scheduler/core` (API client, i18n, mapping, edit controller) and
`@open-scheduler/elements` (`<os-timeline>` on Bryntum Scheduler Community); an example FastAPI host.

**Tech Stack:** Python 3.11+, uv, SQLAlchemy 2.1, Alembic, FastAPI, Pydantic 2, pluggy, psycopg 3, pytest,
Hypothesis, ruff, pyright · Node 24 LTS (CI), pnpm 10, TypeScript, Vite, Vitest, Biome, Playwright,
openapi-typescript, openapi-fetch, intl-messageformat, `@bryntum/scheduler-community` 8.x · just · GitHub Actions.

**Spec:** [`docs/specs/2026-12-02-m1-walking-skeleton.md`](../specs/2026-12-02-m1-walking-skeleton.md)

## Global Constraints

- Python `>=3.11`; every table name starts with `os_`; every table has `tenant_id` `String(64)`; primary keys UUIDv7.
- Capacities/amounts: ≤ 4 decimal places, < 100,000,000; `NUMERIC(12,4)` on PostgreSQL, text on SQLite, `Decimal`
  in Python, JSON numbers in the API; sums only in Python. Times RFC 3339 with offset in, UTC out, microsecond
  precision; ranges `[start, end)`.
- Node 24 or newer; pnpm 10 pinned via `packageManager`.
- `description` ≤ 10,000 chars; `metadata` JSON object ≤ 16 KiB serialized; `external_id` ≤ 255 chars, unique per
  tenant per table; workspace `name` 1–200 chars; `capacity_unit` ≤ 20 chars; field `key` `[a-z][a-z0-9_]*` ≤ 64.
- Routes under `/v1`; snake_case JSON; RFC 9457 problems with stable `code`; list `limit` default 100, max 1,000;
  time windows ≤ 400 days.
- Bryntum: Community tier only, `@bryntum/*-community` 8.x, as a peer dependency; the repo `.npmrc` sends `@bryntum`
  to `https://registry.npmjs.org/`.
- Python and npm package versions are identical: `0.1.0.dev0`.
- Runtime Python deps limited to SQLAlchemy, Alembic, FastAPI, Pydantic, pluggy, packaging; psycopg only in the
  `postgres` extra (LGPL-3.0, never vendored).
- Library code uses ORM statements only on tenant tables; no raw SQL against them.
- User-facing strings only in `js/core/src/i18n/{en,de}.json` (ICU); `detail` in problems is developer-facing English.
- Commits authored as `tony158 <4982505+tony158@users.noreply.github.com>`.

## Review Focus

1. **Another tenant's ids:** any route given an id from another tenant answers 404 and never changes data. Pinned by
   the route-complete isolation test (Task 8).
2. **Booking exactly at a boundary:** a booking ending at 10:00 and one starting at 10:00 never conflict. Pinned in the
   engine examples (Task 2) and an API test (Task 7).
3. **Drag of a multi-resource booking from row A to row B where B is already in the booking:** must not create a
   duplicate resource; the server answers 422 `booking.duplicate_resource` and the bar snaps back. Pinned in Task 10
   (controller) and Task 7 (API).
4. **Naive timestamps and DST-free UTC:** `2026-12-14T09:00:00` without an offset is rejected with
   `time.missing_offset`; `+01:00` input comes back as `Z`. Pinned in Task 7.
5. **Two requests for the last slot at the same time:** exactly one wins, on PostgreSQL and SQLite. Pinned in Task 6.

---

## File structure

```
.npmrc · justfile · openapi.json · .github/workflows/ci.yml
python/pyproject.toml                         uv workspace + dev tools config
python/open-scheduler/pyproject.toml
python/open-scheduler/src/open_scheduler/
  __init__.py            version, public re-exports
  ids.py                 uuid7()
  errors.py              SchedulerError hierarchy (code, status, params)
  hooks.py               Hooks protocol, User
  schemas.py             Pydantic input/output models shared by service and API
  engine/types.py        Blocks, OnConflict, Allocation, BookingSpec
  engine/capacity.py     check_capacity(), Overflow
  engine/fields.py       FieldDef, validate_field_defs(), validate_values(), Issue
  storage/types.py       UTCDateTime, DecimalType (SQLite-safe)
  storage/base.py        Base, mixins
  storage/models.py      the seven tables
  storage/tenant.py      tenant context + session hooks
  storage/db.py          Database (engine + sessionmaker), write lock helper
  storage/migrate.py     migrate(), alembic config
  storage/migrations/    env.py, versions/0001_initial.py
  plugins/spec.py        hookspecs, Finding
  plugins/manager.py     PluginManager wrapper, version check
  plugins/builtin_capacity.py
  service/scheduler.py   Scheduler, SchedulerSession
  service/workspaces.py · resource_types.py · resources.py · nodes.py · booking_types.py · bookings.py · timeline.py
  service/pagination.py
  api/app.py             create_app()
  api/problems.py        exception handlers
  api/routes/*.py        one router per resource
  cli.py                 open-scheduler db upgrade | openapi
python/open-scheduler/tests/...
js/package.json · js/pnpm-workspace.yaml · js/biome.json · js/tsconfig.base.json
js/core/  src/api/{schema.d.ts,client.ts,problem.ts} src/i18n/{en.json,de.json,index.ts}
          src/timeline/{mapping.ts,controller.ts} src/index.ts
js/elements/ src/os-timeline.ts src/index.ts vite.config.ts
js/e2e/   playwright.config.ts tests/*.spec.ts
examples/fastapi/ pyproject.toml src/demo_host/{app.py,hooks.py,seed.py,static/index.html}
docs/getting-started.md
```

---

### Task 1: Repository tooling

**Files:** create `.npmrc`, `justfile`, `python/pyproject.toml`, `python/open-scheduler/pyproject.toml`,
`python/open-scheduler/src/open_scheduler/__init__.py`, `python/open-scheduler/tests/test_version.py`,
`js/package.json`, `js/pnpm-workspace.yaml`, `js/biome.json`, `js/tsconfig.base.json`; modify `.gitignore`.

**Produces:** `open_scheduler.__version__ == "0.1.0.dev0"`; `just setup|lint|test|test-pg|gen-client|demo|dev`.

- [ ] `python/pyproject.toml`: `[tool.uv.workspace] members = ["open-scheduler"]`; dependency group `dev` with pytest,
  hypothesis, ruff, pyright, httpx, psycopg[binary]; ruff (line length 120, select E,F,I,B,UP,SIM,RUF), pyright strict
  on `open-scheduler/src`, pytest `testpaths`, marker `postgres`.
- [ ] Library `pyproject.toml`: hatchling, name `open-scheduler`, version `0.1.0.dev0`, `requires-python >=3.11`,
  deps `sqlalchemy>=2.1,<2.2`, `alembic>=1.16`, `fastapi>=0.115`, `pydantic>=2.10,<3`, `pluggy>=1.5`,
  `packaging>=24`; extra `postgres = ["psycopg[binary]>=3.2"]`; script `open-scheduler = "open_scheduler.cli:main"`;
  include `storage/migrations/**`.
- [ ] Test `test_version.py`: version equals `0.1.0.dev0` and equals every `js/*/package.json` version.
- [ ] `.npmrc`: `@bryntum:registry=https://registry.npmjs.org/`.
- [ ] `just` recipes: `setup` (uv sync + pnpm install), `lint` (ruff check, ruff format --check, pyright, biome),
  `test` (pytest on SQLite + vitest), `test-pg` (starts `postgres:17` in Docker on a free port, exports
  `OS_TEST_POSTGRES_URL`, runs pytest `-m postgres` and the rest, removes the container), `gen-client`, `demo`, `dev`.
- [ ] Run `just setup && just lint && just test` → green. Commit.

### Task 2: Engine — capacity check

**Files:** `engine/types.py`, `engine/capacity.py`, `engine/__init__.py`, `ids.py`;
tests `tests/engine/test_capacity_examples.py`, `tests/engine/test_capacity_properties.py`, `tests/test_ids.py`.

**Produces:**
```python
class Blocks(StrEnum): EVERYWHERE = "everywhere"; SHARED = "shared"; WORKSPACE = "workspace"
class OnConflict(StrEnum): REJECT = "reject"; WARN = "warn"
@dataclass(frozen=True) class Allocation: resource_id: str; amount: Decimal | None   # None = full capacity
@dataclass(frozen=True) class BookingSpec:
    id: str; workspace_id: str; blocks: Blocks; on_conflict: OnConflict
    start: datetime; end: datetime; allocations: tuple[Allocation, ...]
@dataclass(frozen=True) class Overflow:
    resource_id: str; start: datetime; end: datetime; peak_load: Decimal; capacity: Decimal
    reject: bool; involved_ids: frozenset[str]          # candidate excluded
def check_capacity(candidate: BookingSpec, existing: Sequence[BookingSpec],
                   capacities: Mapping[str, Decimal]) -> list[Overflow]
def oversized_allocations(candidate: BookingSpec, capacities: Mapping[str, Decimal]) -> list[str]  # resource ids
def uuid7() -> uuid.UUID
```

Semantics (spec §3.3): `existing` may contain the candidate's stored version (same `id`), used as "old contribution"
and otherwise ignored. A booking counts in the shared pool iff `blocks ∈ {everywhere, shared}`; in workspace pool W iff
`blocks == everywhere` or (`blocks == workspace` and `workspace_id == W`). Pools checked for the candidate: `shared` →
shared; `workspace` → own workspace pool; `everywhere` → shared + own workspace pool. Amount `None` resolves to R's
capacity. Per (resource, checked pool): clip counted bookings to the candidate's range; sweep (+amount at start,
−amount at end; ends before starts at equal times) into constant-load segments. A segment overflows if load >
capacity; it is **rejecting** if it overflows, some counted booking covering it (or the candidate) has
`on_conflict == reject`, and the candidate's new amount there is greater than its old amount (old = 0 on create).
Overflowing segments of all checked pools of one resource are merged into maximal intervals; each `Overflow` carries
the peak load over its pools, `reject = any segment rejecting`, and the involved bookings (counted in a checked pool,
overlapping, candidate excluded).

- [ ] Write example tests, one per row of spec §3.4, plus: touching boundaries never overflow; a `warn` amount >
  capacity alone overflows and `oversized_allocations` reports it; a multi-resource booking where only one resource
  overflows yields one overflow; two overlapping vacations in a tenant with four workspaces yield exactly one overflow;
  an on-call draft in another workspace does not affect a new vacation, but a new on-call booking warns against an
  existing vacation; a pre-existing all-`warn` overflow plus a new `reject` booking rejects; shrinking a `reject`
  booking inside an overflow caused by a lowered capacity is accepted (non-rejecting overflow remains).
- [ ] Write property tests (Hypothesis, integer-minute times, amounts from {None, 0.5, 1, 2, 50, 60}): (a) the sweep
  equals a brute-force reference that evaluates every elementary segment; (b) with constant capacities and types,
  sequential creates/updates accepted iff no overflow rejects never leave a moment where a pool overflows while a
  covering `reject` booking counts in it; (c) an update that only shrinks a booking is never rejected.
- [ ] Implement, run, commit.

### Task 3: Engine — custom fields

**Files:** `engine/fields.py`; tests `tests/engine/test_fields.py`.

**Produces:**
```python
class FieldType(StrEnum): TEXT, NUMBER, BOOLEAN, DATE, SELECT
@dataclass(frozen=True) class Issue: code: str; path: tuple[str | int, ...]; params: Mapping[str, object]
class FieldOption(BaseModel): value: str; label: str
class FieldDef(BaseModel): key: str; label: str; description: str | None; type: FieldType; required: bool = False;
                           options: list[FieldOption] | None
def validate_field_defs(defs: Sequence[FieldDef]) -> list[Issue]     # key pattern, unique keys, options rules
def validate_values(defs: Sequence[FieldDef], values: Mapping[str, object]) -> list[Issue]
def visible_values(defs: Sequence[FieldDef], values: Mapping[str, object]) -> dict[str, object]  # drops undefined keys
```
Codes: `field.unknown`, `field.required`, `field.invalid_type`, `field.invalid_option`, `value.invalid` (defs).
`bool` is not a number; `date` must parse as `YYYY-MM-DD`; text ≤ 10,000 chars (`value.invalid`).

- [ ] Tests for each type, each code, `null` = no value, undefined keys hidden by `visible_values`. Implement. Commit.

### Task 4: Storage — models, tenant filter, migrations

**Files:** `storage/types.py`, `storage/base.py`, `storage/models.py`, `storage/tenant.py`, `storage/db.py`,
`storage/migrate.py`, `storage/migrations/{env.py,script.py.mako,versions/0001_initial.py}`; tests
`tests/conftest.py` (fixture `db` parametrized over SQLite and, when `OS_TEST_POSTGRES_URL` is set, PostgreSQL with a
fresh schema per test session), `tests/storage/test_tenant_filter.py`, `tests/storage/test_migrations.py`,
`tests/storage/test_types.py`.

**Produces:**
```python
class Database:  # storage/db.py
    def __init__(self, url_or_engine: str | Engine) -> None
    engine: Engine; dialect_name: str
    def session(self, tenant_id: str) -> OSSession     # our Session subclass, one tenant per session
    def begin_write(self, s: OSSession) -> None        # PG: READ COMMITTED; SQLite: BEGIN IMMEDIATE if none open
    def lock_resources(self, s: OSSession, ids: Sequence[uuid.UUID]) -> None   # PG: ORDER BY id FOR UPDATE
    def lock_booking(self, s: OSSession, booking_id: uuid.UUID) -> None
def session_tenant(s: Session) -> str                              # storage/tenant.py; raises TenantNotSetError
def migrate(engine: Engine) -> None                                # storage/migrate.py
models: Workspace, ResourceType, Resource, WorkspaceNode, BookingType, Booking, BookingResource
```
Every table has `UniqueConstraint(tenant_id, id)`; every foreign key is composite `(tenant_id, x_id)` →
`(tenant_id, id)`.
Details:
- `UTCDateTime` rejects naive datetimes on bind, stores UTC, returns aware UTC. `DecimalType` uses `NUMERIC(12,4)`
  on PostgreSQL and a fixed-format string on SQLite (no float round-trip).
- Mixins: `TenantScoped` (`tenant_id`), `Timestamps`, `MainEntity` (`description`, `meta` mapped to column
  `metadata`, `external_id` + `UniqueConstraint(tenant_id, external_id)`).
- Tenant filter: `do_orm_execute` on `OSSession` adds `with_loader_criteria(TenantScoped, lambda cls: cls.tenant_id ==
  tenant, include_aliases=True)` (tenant read from `session.info`, becomes a bound parameter) to every
  select/update/delete whose mappers include a `TenantScoped` class, raising `TenantNotSetError` when the session has
  no tenant; `before_flush` fills `tenant_id` on new objects and raises if any object carries another tenant's id.
- Write lock (spec §3.5): PostgreSQL sets `READ COMMITTED` on the session's connection, then
  `SELECT id FROM os_resource WHERE id IN (...) ORDER BY id FOR UPDATE`, then the booking row; SQLite emits
  `BEGIN IMMEDIATE` on the DBAPI connection when no transaction is open yet (pysqlite legacy transaction mode). The
  host's engine gets no listeners.
- Alembic: programmatic config, `version_table="os_alembic_version"`, `include_name` limited to `os_` tables.
- Index: `os_booking_resource (tenant_id, resource_id)`, `os_booking (tenant_id, workspace_id, start_at)`,
  `os_booking (tenant_id, end_at)`.

- [ ] Tests: query without tenant raises; two sessions of different tenants in one process never see each other's
  rows via select, ORM update and delete statements, and relationship loads; insert fills `tenant_id`; a flush with an
  object of another tenant fails; a cross-tenant foreign key is refused by the database; `migrate()` on an empty DB
  then `compare_metadata` reports no differences; host tables in the same DB are ignored; datetime/decimal round trips
  (including `0.1 + 0.1 + 0.1 == 0.3` after storage on SQLite).
- [ ] Implement, generate `0001_initial` with autogenerate, review it by hand, run on SQLite and PostgreSQL. Commit.

### Task 5: Plugins

**Files:** `plugins/spec.py`, `plugins/manager.py`, `plugins/builtin_capacity.py`; tests `tests/plugins/test_manager.py`.

**Produces:**
```python
@dataclass(frozen=True) class Finding: code: str; reject: bool; params: Mapping[str, object]
hookspec: validate_booking(candidate: BookingSpec, existing: Sequence[BookingSpec],
                           capacities: Mapping[str, Decimal]) -> list[Finding]
class Plugins:
    def __init__(self, extra: Sequence[object] = (), *, load_entry_points: bool = True) -> None
    def validate_booking(self, ...) -> list[Finding]     # flattened results of all plugins
```
Each plugin module/object exposes `OPEN_SCHEDULER_REQUIRES` (a PEP 440 specifier); missing or not matching the core
version raises `IncompatiblePluginError` at construction. Entry-point group `open_scheduler.plugins`. The built-in
capacity plugin maps each `Overflow` to `Finding("booking.conflict" if reject else "booking.over_capacity", reject,
{resource_id, start, end, load, capacity, involved_ids})`.

- [ ] Tests: builtin registered; extra plugin's findings are merged; incompatible plugin raises with its name;
  `load_entry_points=False` skips discovery. Implement. Commit.

### Task 6: Service layer

**Files:** `errors.py`, `hooks.py`, `schemas.py`, `service/*.py`; tests `tests/service/test_*.py`.

**Produces:**
```python
class User(BaseModel): id: str; display_name: str
@dataclass(frozen=True) class AuthCheck: tenant_id: str; user: User; action: str; target: object | None
class Hooks(Protocol): get_tenant_id(request) -> str; get_current_user(request) -> User | None;
                       authorize(check: AuthCheck) -> bool
class Scheduler:
    def __init__(self, db: Database | Engine | str, hooks: Hooks | None = None, *,
                 plugins: Sequence[object] = (), load_entry_points: bool = True) -> None
    # without hooks, every authorize() is allowed (for scripts and tests); hosts pass hooks
    def session(self, tenant_id: str, user: User) -> ContextManager[SchedulerSession]
class SchedulerSession: workspaces, resource_types, resources, nodes, booking_types, bookings, timeline
errors: SchedulerError(status, code, detail, params) → Unauthenticated 401, Forbidden 403, NotFound 404,
        Conflict 409 (+conflicts), InUse 409, ExternalIdTaken 409, Stale 412, ValidationFailed 422 (+issues)
schemas: WorkspaceIn/Patch/Out, ResourceTypeIn/Patch/Out, ResourceIn/Patch/Out, NodeIn/Patch/Out,
         BookingTypeIn/Patch/Out, BookingIn/Patch/Out (+warnings on writes), TimelineOut, BusyBlock, Page[T]
```
Each operation runs in one transaction and follows the order of checks in spec §4.7 (path lookup 404 → authorize
403 → body references 422 `reference.not_found` → lock → If-Match 412 → business 422 → capacity 409). Booking writes:
validate → resolve default amounts (omitted → type default; `null` → full) → `begin_write`, `lock_resources`
(old ∪ new), `lock_booking` → re-read → `expected_version` check → `oversized_allocations` on `reject` types → 422 →
load overlapping bookings on those resources from all workspaces → `Plugins.validate_booking` → raise `Conflict` if
any finding rejects → write, bump `version` only if something changed → return with warnings. Deletion rules and
re-parenting per spec §2.2, with the resource lock. Node positions dense, moves shift siblings and refuse cycles.
Pagination by id with opaque cursors. Timeline per spec §5.3 with busy blocks merged into load segments.

- [ ] Tests per service (SQLite and PostgreSQL): CRUD, every error code from spec §5.6 that the service raises,
  deletion rules, field rules on create vs. update (a drag never fails on a newly required field), the §3.4 cases
  end to end, busy blocks never carry ids or details, simultaneous last-slot requests (threads + barrier) → exactly one
  success (PostgreSQL and file-based SQLite).
- [ ] Implement. Commit.

### Task 7: REST API

**Files:** `api/app.py`, `api/problems.py`, `api/routes/*.py`; tests `tests/api/test_*.py`.

**Produces:** `create_app(db, hooks, *, plugins=(), load_entry_points=True) -> FastAPI` serving spec §5 under `/v1`.
Problems as `application/problem+json` with `title`; Pydantic validation errors become 422 `validation_failed` with
item codes (`time.missing_offset` for naive datetimes, otherwise `value.invalid`); bodies other than
`application/json` → 415; decimals serialized as JSON numbers; `ETag: "<version>"` on booking responses; `If-Match`
parsed (`"3"`, `W/"3"`, `*`).

- [ ] Tests through `TestClient` for every endpoint: happy paths, 401/403/404/409/412/422, ETag/If-Match, pagination,
  `external_id` filters, window limit, boundary-touching bookings, naive timestamp rejected, `+01:00` returned as `Z`,
  duplicate resource in a booking → 422 `booking.duplicate_resource`.
- [ ] Implement. Commit.

### Task 8: Tenant-isolation test, CLI, OpenAPI file

**Files:** `tests/api/test_tenant_isolation.py`, `cli.py`, `openapi.json`, `tests/test_openapi_drift.py`.

- [ ] Isolation test: seed tenant A with one record of every kind; a registry maps every `(method, path)` of the app
  to a request made as tenant B with A's ids; assert 404 (or, for lists, that A's records are absent) and that A's
  data is unchanged afterwards. The test fails if a route has no registry entry.
- [ ] CLI: `open-scheduler db upgrade --url URL`, `open-scheduler openapi` (prints the spec). Drift test compares the
  committed `openapi.json` with the generated one.
- [ ] Commit.

### Task 9: `@open-scheduler/core`

**Files:** `js/core/package.json`, `tsconfig.json`, `vite.config.ts`, `src/api/schema.d.ts` (generated),
`src/api/client.ts`, `src/api/problem.ts`, `src/i18n/{en,de}.json`, `src/i18n/index.ts`, `src/timeline/mapping.ts`,
`src/timeline/controller.ts`, `src/index.ts`, `test/*.test.ts`.

**Produces:**
```ts
createApiClient(opts: { baseUrl: string; getHeaders?: () => Record<string,string> | Promise<...>; fetch?: typeof fetch })
class ProblemError extends Error { problem: Problem }
createTranslator(locale: 'en' | 'de'): { t(code: string, params?: Record<string, unknown>): string; formatProblem(p: Problem): string }
toSchedulerData(t: Timeline): { resources: ResourceRow[]; events: EventRow[]; assignments: AssignmentRow[] }
class TimelineController {
  constructor(opts: { client: ApiClient; workspaceId: string })
  load(from: Date, to: Date): Promise<SchedulerData>
  create(input: BookingInput): Promise<EditResult>
  update(id: string, patch: BookingPatch): Promise<EditResult>        // sends If-Match with the known version
  remove(id: string): Promise<EditResult>
}
type EditResult = { ok: true; booking: Booking; warnings: Warning[] } | { ok: false; problem: Problem; reload: boolean }
```
Mapping: tree rows from nodes (group nodes `bookable: false`), events from bookings, one assignment per booking
resource (`id = bookingId:resourceId`), busy blocks as events `busy:<n>` with `draggable: false`, `resizable: false`,
`cls: 'os-busy'`. Every `code` in spec §5.6 has an `en` and a `de` message; a test enforces it.

- [ ] Tests (Vitest, mocked fetch): mapping; translator covers every code in both languages; controller sends
  `If-Match`, returns `reload: true` on 412, maps 409/422 to problems, never sends duplicate resources when moving an
  assignment onto a resource already in the booking (returns a local `booking.duplicate_resource` problem).
- [ ] `just gen-client` writes `schema.d.ts` from `openapi.json`. Implement. Commit.

### Task 10: `@open-scheduler/elements` — `<os-timeline>`

**Files:** `js/elements/package.json`, `vite.config.ts` (two builds: library with `@bryntum/*` external; standalone
bundle with Bryntum included, for plain HTML hosts), `src/os-timeline.ts`, `src/styles.css`, `src/index.ts`, tests.

Behaviour per spec §6.3: shadow DOM with Bryntum's theme CSS inside and `rootElement` set to the shadow root; tree
column; `beforeEventDropFinalize`, `beforeEventResizeFinalize`, `beforeDragCreateFinalize` set `context.async = true`
and call `context.finalize(ok)` after the controller answers; editor limited to type/start/end/description (+amount for
single-resource bookings); event menu with Delete; toast for warnings and problems; DOM events `os-booking-saved`,
`os-booking-deleted`, `os-booking-rejected`, `os-error`; reload on visible-range change past the loaded window;
`credentials` attribute (`same-origin` default); every user string HTML-escaped (Bryntum's `StringHelper.encodeHtml`
or our own encoder) in renderers, tooltips and toasts; group rows refuse drops; dragging one assignment of a
multi-resource booking swaps only that resource and moves the booking's times.

- [ ] Spike step first (spec §6.6): a throwaway page in a real browser confirms multi-assignment events, tree rows,
  async finalize and shadow-DOM rendering. If something fails, record it in the spec's risk table with the fallback
  taken (light DOM for rendering problems).
- [ ] Tests: Vitest for attribute parsing and event dispatch; behaviour is covered end to end in Task 12.
- [ ] Commit.

### Task 11: Example host and demo data

**Files:** `examples/fastapi/pyproject.toml`, `src/demo_host/{app.py,hooks.py,seed.py}`, `static/index.html`.

- [ ] Demo login (pick a user; Starlette session cookie with a random secret per start, `SameSite=Lax`; "not secure"
  banner; binds `127.0.0.1`), tenant `default`, `authorize` allows everything, API mounted at `/scheduler`, page with
  workspace picker and en/de switch, standalone elements bundle served from `js/elements/dist`.
- [ ] `seed.py` uses `Scheduler` directly and creates the data in spec §7 (four workspaces including On-call, the
  microscope kit with two resources), with sample bookings relative to today.
- [ ] `just demo` = build elements + seed a fresh DB + run uvicorn on port 8000. Commit.

### Task 12: End-to-end tests

**Files:** `js/e2e/package.json`, `playwright.config.ts` (webServer runs the demo on a free port with a fresh DB),
`tests/timeline.spec.ts`.

- [ ] Scenarios: log in, open Lab equipment, create a booking by drag; drag a booking onto the busy microscope →
  snaps back with the English message; switch to German → German message; Projects shows Alice's vacation as a busy
  block; a warn case shows a toast. Commit.

### Task 13: CI, docs, finish

**Files:** `.github/workflows/ci.yml`, `docs/getting-started.md`, `docs/roadmap.md` (status), spec status.

- [ ] CI jobs: python (3.11, 3.15) × (sqlite, postgres 15, postgres 19 service containers); js on Node 24 (biome,
  tsc, vitest, build); e2e (Playwright with Chromium); drift (openapi, migrations, versions).
- [ ] Getting started: the three ways to use the library and `<os-timeline>` on a page.
- [ ] Full local run: `just lint`, `just test`, `just test-pg`, e2e. Commit; then the Fable review; then merge.
