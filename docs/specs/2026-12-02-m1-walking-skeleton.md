# M1: Walking skeleton

> **Status:** done (2026-12-02): implemented, then reviewed as a whole branch, with the review's findings fixed (§12).
> The spec was reviewed before implementation too. Part of the
> [v1 roadmap](../roadmap.md). The overall design is in [`CLAUDE.md`](../../CLAUDE.md); this spec adds the detail M1
> needs and doesn't repeat it.

## 1. Goal and scope

M1 builds the thinnest slice of the library that goes through every layer: the data model, storage with tenant
isolation, the capacity and conflict check, the mountable REST API, the generated TypeScript client and a timeline
web component. It tests the riskiest parts early:

- Bryntum Scheduler Community, plus our own code, can show a shared resource tree, bookings with several resources and
  busy blocks, and can wait for the server before it accepts a drag.
- The automatic tenant filter works and is hard to bypass by accident.
- The OpenAPI → TypeScript pipeline keeps the server and the client in step.

### 1.1 In scope

- The Python package `open-scheduler`: data model, storage and migrations, tenant filter, capacity and conflict check,
  service layer, REST API, host hooks and a minimal plugin system.
- The TypeScript packages `@open-scheduler/core` and `@open-scheduler/elements` (`<os-timeline>`).
- `examples/fastapi/` with demo data.
- Tests, CI, tooling and `docs/getting-started.md`.

### 1.2 Out of scope

| Not in M1 | Comes in |
|---|---|
| Booking status and approvals, quotas, recurrence, availability (working hours, holiday calendars, blocked periods), time zones beyond storing UTC, half days, booking-type rules (min/max length, minimum notice, maximum advance) | M2 (part A: availability, time zones, half days, booking-type rules; part B: statuses, approvals and quotas, [M2 spec §5–§6](2026-12-02-m2-rules-engine.md#5-approval-part-b); part C: recurrence, as series expanded on the server, [M2 spec §7](2026-12-02-m2-rules-engine.md#7-recurrence-part-c)) |
| A ready-made per-workspace permission model, permission-based access to other workspaces' booking details, domain events, SSE, webhooks | M3 (part A: the permission model, [M3 spec §2–§3](2026-12-03-m3-permissions-events.md#2-who-a-booking-is-for-part-a); part B: access to the details, [M3 spec §4](2026-12-03-m3-permissions-events.md#4-privacy-part-b); part C: domain events and SSE, [M3 spec §5–§6](2026-12-03-m3-permissions-events.md#5-events-part-c); part D: webhooks, [M3 spec §7](2026-12-03-m3-permissions-events.md#7-jobs-and-webhooks-part-d)) |
| More plugin hooks, the TS UI registry, the template format, ICS, CSV | M4 |
| Filtering, calendar and list views, `<os-booking-form>` (custom fields, several resources), the React wrapper, mobile layout, the utilization row | M5 |
| Headless engine image, JWT/JWKS adapter, examples for other frameworks | M6 |
| Publishing to PyPI and npm | when the owner decides to tag 0.1.0 |

### 1.3 Done when

`just demo` starts the example host, and in the browser:

1. Dragging a booking onto a fully booked microscope snaps it back with a clear message, in English or German.
2. A person's vacation in the "Vacation" workspace shows as a grey busy block in the "Projects" workspace.
3. Drag-create makes a new booking, and a booking with two resources (the microscope kit) shows on both rows.
4. A `warn` case (Alice allocated above 100 %) is saved and shows a warning toast.
5. All tests and CI checks pass, on SQLite and on PostgreSQL. `docs/getting-started.md` shows the API mounted in a
   host and the same operations called without HTTP.

## 2. Data model

### 2.1 Conventions

- Every table name starts with `os_`. Every table has `tenant_id` (a string of up to 64 characters), which the storage
  layer fills in (§4.4).
- Primary keys are UUIDv7, so they sort by creation time. Every table also has a unique `(tenant_id, id)`, and every
  foreign key includes `tenant_id`, so the database itself refuses a link between two tenants' records.
- `created_at` and `updated_at` are UTC timestamps that the storage layer sets.
- Capacities and amounts are decimals with at most 4 decimal places, below 100,000,000. They are `NUMERIC(12,4)` on
  PostgreSQL and text on SQLite (SQLite has no exact decimal type), `Decimal` in Python, and JSON numbers in the API.
  All sums and comparisons happen in Python on `Decimal`, never in SQL, so they're exact. A value with more than 4
  decimal places is rejected with `value.invalid`.
- Times arrive as RFC 3339 timestamps with an offset; a timestamp without an offset is rejected. They are stored with
  microsecond precision and returned in UTC.
- The **main entities** (workspace, resource type, resource, booking type, booking) also have:
  - `description`: optional plain text (Markdown allowed), up to 10,000 characters.
  - `metadata`: a JSON object, `{}` by default, up to 16 KiB when serialized. Free-form data for host apps and plugins,
    for example an HR system's employee id. The engine doesn't check it and the UI doesn't show it. It is **not
    confidential**: anyone who can read the record can read its `metadata` and `fields`. Don't put secrets or
    sensitive personal data there; M3 adds finer visibility (done: private booking types and private fields, M3
    spec §4; a booking's `metadata` is hidden only with the rest of a private booking, so sensitive data belongs in
    a private field).
  - `external_id`: an optional string of up to 255 characters, unique per tenant within its table, and indexed, so
    other systems can look records up by their own ids.

### 2.2 Tables

| Table | Columns (besides §2.1) | Rules |
|---|---|---|
| `os_workspace` | `name` | `name` is 1–200 characters. |
| `os_resource_type` | `name`, `capacity_unit`, `default_capacity`, `field_defs` | `capacity_unit` is only a display label (`%`, `h/day`, `seats`, `units`), up to 20 characters. `default_capacity` > 0. |
| `os_resource` | `resource_type_id`, `name`, `capacity`, `fields` | Belongs to the tenant, not to a workspace. `capacity` > 0; when it's left out on create, it's copied from the type's `default_capacity`. `fields` is checked against the type's `field_defs` (§2.3). |
| `os_workspace_node` | `workspace_id`, `parent_id`, `resource_id`, `label`, `position` | Each workspace's own tree. Exactly one of `resource_id` and `label` (1–200 characters) is set: a node is either a resource or a group (`node.invalid_kind` otherwise), and it can't switch kind later. A resource appears at most once per workspace. `parent_id` is a node of the same workspace, or empty for a root node. Any node can have children, so a bookable lab can contain its instruments. `position` is dense (0, 1, 2, …) among siblings: inserting or moving a node shifts the siblings after it, and a position past the end means "last". Moves that would create a cycle are rejected. |
| `os_booking_type` | `workspace_id`, `name`, `color`, `field_defs`, `blocks`, `default_amount`, `on_conflict` | `color` is `#rrggbb`. `blocks` is `everywhere`, `shared` or `workspace` (§3.2). `default_amount` > 0, or empty for "the resource's full capacity". `on_conflict` is `reject` or `warn` (§3.3). |
| `os_booking` | `workspace_id`, `booking_type_id`, `start_at`, `end_at`, `fields`, `created_by`, `version` | `workspace_id` always equals the booking type's workspace. `end_at` > `start_at`; the range includes the start and excludes the end. `fields` is checked against the type's `field_defs`. `created_by` is the user id from the host hook. `version` starts at 1 and goes up by one on every change. |
| `os_booking_resource` | `booking_id`, `resource_id`, `amount` | The resources of a booking: at least one, and each resource at most once. `amount` > 0, or empty (`null`) for "the resource's full capacity", which follows later changes of the capacity. **Leaving `amount` out of a request and sending `null` are different:** left out, it's copied from the booking type's `default_amount` (which may itself be empty); `null` always means full capacity. Responses always include `amount`. Every resource must be in the booking's workspace tree. |

Indexes must make "the bookings of resource R that overlap [start, end)" fast; the plan picks them.

**Deleting:**

| Deleting a… | does this |
|---|---|
| workspace | also deletes its tree, booking types and bookings |
| resource type | fails with `resource_type.in_use` while resources use it |
| resource | fails with `resource.in_use` while any booking uses it; otherwise also removes its node from every tree, and that node's children move up to the node's parent, at its position |
| tree node | deletes the node and its subtree (the resources themselves stay); fails with `node.in_use` if a resource in the subtree has bookings in this workspace |
| booking type | fails with `booking_type.in_use` while bookings use it |
| booking | removes it (M1 has no cancelled state) |

Deleting a resource or a tree node takes the same resource lock as a booking write (§3.5), so a booking can't land on
a resource while it's being removed. Every write to a tree (adding, moving or deleting a node, or deleting a resource
that's in it) first locks its workspace's row, so writes to one tree take turns: positions stay dense and a resource
is added once. On PostgreSQL that's `FOR NO KEY UPDATE`, which booking writes in the workspace don't wait for.

### 2.3 Custom fields

`field_defs`, on resource types and booking types, is a list of field definitions:

| Key | Meaning |
|---|---|
| `key` | identifier, `[a-z][a-z0-9_]*`, up to 64 characters, unique within the list |
| `label` | display name |
| `description` | optional help text, shown under the input |
| `type` | `text`, `number`, `boolean`, `date` or `select` |
| `required` | `false` by default |
| `options` | `select` only: a list of `{value, label}` with unique values |

Values (`fields` on resources and bookings) are a JSON object from `key` to value: `text` is a string of up to 10,000
characters, `number` a JSON number, `boolean` true or false, `date` a `YYYY-MM-DD` string, and `select` one of the
option values. `null` or a missing key means "no value".

The checks are: unknown key, missing required value, wrong type, value not among the options. Each has its own error
code (§5.6).

- On create, every check runs.
- On update, the checks run only when the request changes `fields`. A drag that changes only the times never fails
  because someone later made a field required.
- When an update changes a booking's type, every check runs against the new type's definitions, and values for keys
  the new type doesn't define are dropped.
- Changing `field_defs` doesn't rewrite stored values. Keys that are no longer defined are left out of responses and
  dropped the next time `fields` is written.

## 3. Capacity and conflict rules

### 3.1 Terms

- **Capacity:** how much of a resource there is at any moment: 100 %, 8 h/day, 10 seats, 1 device. In M1 it's
  constant over time.
- **Amount:** how much of a resource a booking uses. Empty means the resource's full capacity.
- **`blocks`** (booking type): where its bookings count (§3.2).
- **`on_conflict`** (booking type): `reject` or `warn` (§3.3).

### 3.2 Pools

Each resource has one **shared pool**, and one **workspace pool** per workspace.

| A booking whose type `blocks`… | counts in |
|---|---|
| `everywhere` (the resource is away: vacation, sick leave, maintenance) | the resource's shared pool **and** every workspace pool of the resource |
| `shared` (uses part of the shared capacity: project allocation, equipment and room bookings) | the resource's shared pool |
| `workspace` (counts only where it's booked: on-call, a draft plan) | the workspace pool of the booking's own workspace |

The **load** of a pool at a moment is the sum of the amounts of all bookings that count in that pool and cover that
moment.

### 3.3 The check

The check runs when a booking is created, and when an update changes its times, resources, amounts or type. It looks
at each resource R of the booking B, in these pools of R:

| B's type `blocks` | pools checked for B |
|---|---|
| `shared` | the shared pool |
| `workspace` | B's own workspace pool |
| `everywhere` | the shared pool and B's own workspace pool |

An `everywhere` booking still **counts** in every workspace pool (§3.2), so a later `workspace` booking elsewhere is
checked against it. It just isn't itself checked against other workspaces' `workspace` bookings, which its author
can't see (they never appear as busy blocks, §5.3).

In each checked pool, with B's new values in place of its stored ones:

1. The **overflow** moments are the moments within B's range where the load is greater than R's capacity.
2. A moment is **rejecting** if it overflows, the type of B or of any booking covering it in that pool has
   `on_conflict: reject`, **and** B adds load there: on a create, always; on an update, only where B's new amount in
   that pool is greater than its stored amount at that moment. An update that shrinks or moves a booking out of an
   existing overflow is therefore never rejected for the overflow that remains.
3. An **overflow** as reported is a maximal continuous time interval of overflow moments **per resource**, merged
   across the checked pools. It carries its start and end, the peak load, the capacity, whether any of its moments is
   rejecting, and the **involved** bookings: those that cover an overflowing moment in a pool where they count, B
   excluded.

The outcome:

- **No overflow:** the booking is saved.
- **At least one rejecting overflow:** the booking is **rejected** with 409 `booking.conflict`. Nothing is saved.
  The response lists every overflow, each with its `reject` flag (§5.6).
- **Only non-rejecting overflows:** the booking is **saved**, and the response carries one `booking.over_capacity`
  warning per overflow.
- **Special case:** a single resource amount greater than that resource's capacity is rejected with 422
  `booking.amount_exceeds_capacity` when B's type is `reject`, before any overflow is computed. For a `warn` type it's
  an ordinary overflow. On an update it applies only to the amounts the update sets: an amount kept as stored isn't
  compared again with a capacity lowered since (§3.6), so such a booking can still be edited.

All resources of a booking are checked together, and the booking is saved or rejected as a whole. Comparisons are
exact decimal comparisons. Requests are served first come, first served: which of two competing bookings wins
depends on which arrives first. Deleting a booking never runs the check. Changing a resource's capacity or a booking
type's settings doesn't re-check existing bookings; an overflow they cause shows up in the next check that involves
them.

### 3.4 Examples

| Case | Setup | Result |
|---|---|---|
| Equipment | Microscope, capacity 1. "Booking": `shared`, amount 1, `reject` | An overlapping second booking is rejected. |
| Quantity | Laptop pool, capacity 10. "Loan": `shared`, amount 1, `reject` | 10 overlapping loans fit; the 11th is rejected. |
| Maintenance | "Maintenance": `everywhere`, `reject` | Blocks the microscope in every workspace. |
| Staffing | Alice, capacity 100 %. "Allocation": `shared`, amount set per booking, `warn` | 60 % + 60 % is saved, with the warning "Alice at 120 %". |
| Vacation | "Vacation": `everywhere`, `warn` | A vacation over Alice's allocation is saved with a warning, and the Projects workspace shows her overbooked. |
| On-call | "On-call": `workspace`, `warn` | Doesn't touch her project capacity, but her vacation still produces a warning. |

### 3.5 Simultaneous requests

The check and the write run in one transaction:

1. **PostgreSQL:** the transaction runs at `READ COMMITTED`, set on our own connection whatever the host's engine
   default is. (At `REPEATABLE READ` or above, a row lock doesn't refresh the snapshot, and two requests could both
   take the last slot.) On an update or delete it first locks the booking's own row and reads the booking again; no
   one else can change the booking after that. Then it locks the rows of every resource involved (the booking's
   resources as just read and, on an update, the new ones), in id order to avoid deadlocks, with
   `SELECT … ORDER BY id FOR UPDATE`. Locks are taken in one order (workspace rows for tree writes, then a booking's
   row, then resource rows), so no two writes can each wait for the other. One rare exception: deleting a resource
   also locks a tree that received the resource just before the resource's own lock. If that ever ends in a
   deadlock, PostgreSQL cancels one of the two writes, and nothing is half-saved.
2. **SQLite** allows only one writer at a time. Our write transactions start with `BEGIN IMMEDIATE` on our own
   connection, so no other write can slip in between the check and the write. We never add listeners to the host's
   engine. Reads take no write lock.
3. `If-Match` is compared with the version read after the booking's lock (§5.5). Only then come the check and the
   write.

When two requests compete for the last slot, exactly one succeeds. The same holds for two edits of one booking with
the same `If-Match`: exactly one succeeds, and the other gets 412.

### 3.6 Known limits in M1

- Two overlapping vacations of the same person only produce a warning. A "no overlap within the same type" rule can
  come in M2 as a booking-rule plugin. (Done in M2 as the built-in `overlap` rule: [M2 spec §4.2](2026-12-02-m2-rules-engine.md#42-rules).)
- Lowering a capacity doesn't reject existing bookings. Bookings with an empty amount follow the new capacity.
- Capacity is constant over time; working hours and part-time schedules come in M2. (M2 adds them as calendars, which
  rules and the timeline read: [M2 spec §3](2026-12-02-m2-rules-engine.md#3-calendars-and-availability). Capacity itself stays constant.)
- A `shared` booking and a `workspace` booking never see each other, even in the same workspace and even when both are
  `reject`, because they count in different pools. Templates use one or the other for a resource, not both.

### 3.7 The engine function

The check is a pure function in `open_scheduler.engine`. It takes plain, immutable data: the candidate booking, the
existing bookings that overlap it on the same resources (each with its workspace, `blocks`, `on_conflict`, times and
amounts; the candidate's stored version, if any, is among them), and the capacities of those resources. It returns
the overflows and whether they reject or warn.
It doesn't touch the database, so it can be tested directly and with Hypothesis. It works by sweeping over the start
and end points in time order; the tests compare it with a simple brute-force version (§8).

## 4. The Python package

### 4.1 Layout

```
python/                         uv workspace (one package in M1)
└─ open-scheduler/              PyPI: open-scheduler; import: open_scheduler
   ├─ src/open_scheduler/
   │  ├─ engine/    plain Python: capacity check, field validation; no database, no web code
   │  ├─ storage/   SQLAlchemy models (os_ tables), the tenant filter, Alembic migrations
   │  ├─ service/   the operations (create/move/delete booking, …), one transaction each
   │  ├─ api/       the FastAPI app factory; a thin layer that only calls the service
   │  ├─ hooks.py   the contract the host app implements (§4.7)
   │  └─ plugins/   pluggy hook definitions and entry-point loading (§4.8)
   └─ tests/
```

Each layer uses only the layers below it: `api` uses `service`, `service` uses `storage`, `engine`, `hooks` and
`plugins`, and `engine` imports nothing of ours.

### 4.2 Three ways to use it

1. **Mount the API:** `app.mount("/scheduler", create_app(db=..., hooks=...))` in FastAPI or Starlette. Django uses
   ASGI routing and Flask uses an adapter; their examples come in M6.
2. **Call it without HTTP:** `Scheduler(db, hooks)` exposes the same operations, with the same rules and transactions,
   to Django or Flask views, scripts and tests. The caller names the tenant and the user:
   `with scheduler.session(tenant_id="acme", user=user) as s: s.bookings.create(...)`.
3. **Use the engine alone:** the capacity check (§3.7) runs on plain data, with no database.

### 4.3 Database and migrations

- The host passes in its own SQLAlchemy engine or a database URL.
- Our tables are all `os_*`, and our Alembic history is tracked in its own `os_alembic_version` table, so we never
  touch the host's tables or its migrations.
- Migrations run with `open-scheduler db upgrade` or `open_scheduler.storage.migrate(engine)`.
- Supported: SQLite, and PostgreSQL 15 or newer (the versions still supported upstream). No PostgreSQL-only features
  in the core.

### 4.4 Tenant filter

- The library uses its own SQLAlchemy `Session` subclass; the host's sessions are never touched. Each of our sessions
  belongs to exactly one tenant, stored in `session.info`. The API opens one per request from the tenant hook; the
  service opens one per `scheduler.session(tenant_id=...)`. (A context variable would not reliably reach FastAPI's
  thread pool.)
- A session hook adds `tenant_id = <the session's tenant>` as a bound parameter to every ORM select, relationship
  load, update and delete on our tables, and fills in `tenant_id` on every insert. A flush that contains an object of
  another tenant fails.
- **A statement on our tables in a session without a tenant raises an error** instead of returning every tenant's
  rows. Forgetting the tenant is a loud bug, not a silent data leak.
- What the hook does **not** cover, and how it's handled:
  - Core and `text()` statements, and bulk inserts: library code doesn't use them on tenant tables; code review checks
    for it.
  - `Session.get()` answered from the identity map: harmless, because a session only ever loads its own tenant's
    objects.
  - Links between tenants: refused by the database itself through the `(tenant_id, id)` foreign keys (§2.1).
- Another tenant's records behave as if they didn't exist: reading, changing or deleting them returns 404.

### 4.5 Synchronous code

The service and storage layers use synchronous SQLAlchemy, with psycopg 3 for PostgreSQL. FastAPI runs those endpoints
in its thread pool. Django, Flask and scripts can call the service directly with no async setup, and synchronous code
is simpler to test. The live updates in M3 (SSE) get their own async path: the stream is the library's first `async`
endpoint, and its reads and hook calls run on a small thread pool of its own ([M3 spec §6.4](2026-12-03-m3-permissions-events.md#64-several-instances)).

### 4.6 Versions and dependencies

- Python 3.11 or newer (3.11 is the oldest version that still gets upstream support).
- Runtime dependencies: SQLAlchemy 2, Alembic, FastAPI, Pydantic 2, pluggy. PostgreSQL support is an optional extra,
  `open-scheduler[postgres]` (psycopg 3).
- UUIDv7: the standard library's `uuid.uuid7()` where it exists (Python 3.14+), otherwise a small built-in fallback.

### 4.7 Host hooks

```python
class Hooks(Protocol):
    def get_tenant_id(self, request: Request) -> str: ...
    def get_current_user(self, request: Request) -> User | None: ...   # None → 401
    def authorize(self, check: AuthCheck) -> bool: ...                 # False → 403

@dataclass(frozen=True)
class AuthCheck:
    tenant_id: str
    user: User
    action: str
    target: Workspace | ResourceType | Resource | BookingType | Booking | BookingDraft | None
```

- `request` is the Starlette request; Django and Flask hosts reach the API through ASGI as well.
- `User` has `id` (a string) and `display_name`.
- `authorize` takes one `AuthCheck` object, so later milestones can add fields without breaking hosts. Targets are
  the API's output models; `BookingDraft` is the booking as it would be saved (type, workspace, times, resources,
  fields), so a host can already tell "booking for myself" from "booking for others".
- The actions in M1:

  | Action | Target | Covers |
  |---|---|---|
  | `tenant.admin` | none | creating workspaces; creating, changing and deleting resource types and resources |
  | `workspace.view` | the workspace | reading a workspace, its tree, its booking types, its bookings and its timeline |
  | `workspace.admin` | the workspace | changing or deleting a workspace, its tree and its booking types |
  | `booking.create` | the `BookingDraft` | creating bookings |
  | `booking.update` | the stored `Booking` | changing bookings; checked again with the new `BookingDraft` |
  | `booking.delete` | the stored `Booking` | deleting bookings |

- Reading resource types and resources needs only a logged-in user in M1. M3 adds a ready-made permission model behind
  `authorize` (done: M3 spec §3; resources stay readable by every signed-in user, M3 spec §2.1).
- `GET /v1/workspaces` lists only the workspaces for which `workspace.view` is allowed.
- Called without HTTP (`scheduler.session(...)`), the service skips the first two hooks and still calls `authorize`.

**Order of checks**, so that errors never reveal another tenant's data:

1. No user → 401.
2. The request's shape is invalid → 422 `validation_failed` (`value.invalid`, `time.missing_offset`, …).
3. A record named in the path doesn't exist in this tenant → 404.
4. `authorize` says no → 403.
5. A record named in the body doesn't exist in this tenant → 422 `reference.not_found` (same answer for "another
   tenant's id" and "no such id").
6. Writes to an existing booking: lock (§3.5), then `If-Match` → 412.
7. Business rules → 422 (field checks, tree rules, …), then the capacity check → 409.

### 4.8 Plugins

- Plugins use pluggy. Installed plugins are found through the `open_scheduler.plugins` entry-point group. Hosts can
  also register plugins in code, and can turn automatic discovery off.
- M1 has **one hook**, `validate_booking`. It receives the same data as the capacity check (§3.7) and returns
  conflicts and warnings in the same shape. The built-in capacity check is itself registered through this hook.
- Each plugin declares the range of core versions it supports. **If an installed plugin doesn't support the running
  core version, startup fails with a clear error.** Skipping it quietly could silently switch off a rule.
- The hooks are experimental during 0.x. The docs say to install only trusted plugins.

## 5. REST API

### 5.1 Conventions

- JSON, with an OpenAPI 3.1 spec. All routes are under `/v1`, inside whatever path the host mounts the API at.
- Field names are snake_case everywhere, including the generated TypeScript types: one contract, no renaming layer.
- Times as in §2.1. IDs are UUIDv7 strings.
- `PATCH` changes only the fields it sends. `metadata`, `fields` and a booking's `resources` are replaced as a whole
  when sent.
- Lists take `?limit=` (default 100, at most 1,000) and `?cursor=`, and return `{"items": [...], "next_cursor": ...}`.
  They're ordered by `id` (creation order); the cursor is opaque.
- Requests with a body must be `Content-Type: application/json`; anything else gets 415 `unsupported_media_type`.
  Together with cookies set to `SameSite=Lax` or stricter by the host, this stops cross-site form posts (CSRF). The
  getting-started guide tells hosts to do so.
- Decimals are JSON numbers, never strings.
- Input the databases can't store is refused with `value.invalid`, on SQLite and PostgreSQL alike: text with a NUL
  character (in bodies, keys of `metadata` and `fields`, and text filters), numbers that JSON doesn't allow (NaN,
  Infinity; Python's JSON parser reads them, and 1e400 as Infinity), and a timestamp whose offset takes it out of
  the years 1–9999 in UTC.
- The API serves only its routes: no `/docs`, `/redoc` or `/openapi.json` (the pages would load scripts from a CDN,
  and the host decides what it serves). The OpenAPI document is `openapi.json` (§5.7) and `app.openapi()`.

### 5.2 Endpoints

| What | Endpoints |
|---|---|
| Workspaces | `GET`, `POST /v1/workspaces`; `GET`, `PATCH`, `DELETE /v1/workspaces/{id}` |
| Resource types | the same five under `/v1/resource-types` |
| Resources | the same five under `/v1/resources`; the list filters by `resource_type_id`, `external_id` and `q` (text search on the name) |
| Tree | `GET /v1/workspaces/{id}/nodes` (the whole tree, as a flat list with `parent_id` and `position`); `POST /v1/workspaces/{id}/nodes`; `PATCH`, `DELETE /v1/nodes/{id}` (rename, move to another parent or position, delete with subtree) |
| Booking types | `GET /v1/booking-types?workspace_id=` (`workspace_id` required), `POST /v1/booking-types`; `GET`, `PATCH`, `DELETE /v1/booking-types/{id}` |
| Bookings | `GET /v1/bookings?workspace_id=&from=&to=` (all three required) or `GET /v1/bookings?workspace_id=&external_id=` (no window); `POST /v1/bookings`; `GET`, `PATCH`, `DELETE /v1/bookings/{id}` |
| Timeline | `GET /v1/workspaces/{id}/timeline?from=&to=` (not paginated; the window bounds it) |

Lists of workspaces, resource types, resources and booking types also filter by `external_id`. Time windows (`from`,
`to`) may span at most 400 days.

### 5.3 Timeline

One call returns everything a timeline view needs:

```json
{
  "workspace": {...},
  "nodes": [{"id": "…", "parent_id": null, "position": 0, "resource_id": "…", "label": null}],
  "resources": [...],
  "resource_types": [...],
  "booking_types": [...],
  "bookings": [...],
  "busy": [{"resource_id": "…", "start": "…", "end": "…", "load": 100}]
}
```

- `resources` and `resource_types`: only those that appear in this workspace's tree.
- `bookings`: this workspace's bookings that overlap the window, in full.
- `busy`: the load that **other** workspaces put on resources in this tree, as merged segments. For each resource,
  the bookings of other workspaces whose type blocks `everywhere` or `shared` are summed into a step function, and
  every stretch with a constant load above zero becomes one entry, clipped to the window. **Nothing else:** no type,
  fields, description, ids, or individual booking boundaries. The load level stays, because staffing needs to know
  that someone is 50 % taken elsewhere. Bookings of other workspaces whose type blocks `workspace` are left out:
  they never affect this workspace's checks (§3.3).

### 5.4 Bookings

A booking in requests and responses:

```json
{
  "id": "…", "workspace_id": "…", "booking_type_id": "…",
  "start": "2026-12-14T09:00:00Z", "end": "2026-12-14T12:00:00Z",
  "resources": [{"resource_id": "…", "amount": null}],
  "fields": {}, "description": null, "metadata": {}, "external_id": null,
  "created_by": "…", "version": 3, "created_at": "…", "updated_at": "…"
}
```

- `POST` takes `booking_type_id`, `start`, `end`, `resources` and optionally `fields`, `description`, `metadata` and
  `external_id`. The workspace comes from the booking type. In `resources`, a missing `amount` means the type's
  default and `null` means full capacity (§2.2).
- `PATCH` can change any of these. `booking_type_id` can change only to another type of the same workspace; the field
  rules for a type change are in §2.3.
- `POST` and `PATCH` responses add `"warnings": [...]` (§5.6).
- `DELETE` returns 204.

### 5.5 Two people editing the same booking

- Every booking response carries an `ETag` header with its version, for example `"3"`.
- A `PATCH` or `DELETE` that sends `If-Match` with an outdated version fails with 412 `booking.stale`. The timeline
  always sends it, so it snaps back and reloads.
- `If-Match` accepts `"3"`, `W/"3"` and `*` (any existing version).
- Scripts can leave `If-Match` out; then the last write wins.
- `version` goes up when anything about the booking changes, including its `resources`. A `PATCH` that changes nothing
  leaves the version as it is.

### 5.6 Errors and warnings

Errors use the standard problem format (RFC 9457, `application/problem+json`) with a stable `code` and `params`:

```json
{
  "status": 409, "title": "Conflict", "code": "booking.conflict",
  "detail": "Microscope 2 is fully booked from 10:00 to 12:00 UTC.",
  "params": {"resource_id": "…", "resource_name": "Microscope 2", "start": "…", "end": "…"},
  "conflicts": [{"resource_id": "…", "start": "…", "end": "…", "load": 2, "capacity": 1, "reject": true,
                 "booking_ids": ["…"], "private": 0, "other_workspaces": 0}]
}
```

- Clients translate the `code`, filling in `params`, from the ICU message files (§6.4). `detail` is an English
  fallback for developers. `title` is the HTTP status phrase.
- For `booking.conflict`, `params` describes the first rejecting overflow; `conflicts` lists every overflow, rejecting
  or not, each with its `reject` flag.
- Involved bookings of the caller's own workspace appear in `booking_ids`; the booking being saved is never listed.
  Bookings of other workspaces are only counted, in `other_workspaces`. (M3 spec §4.4 changed this: `booking_ids`
  lists the bookings the user may view, from any workspace, and the others are counted, in `private` when they're in
  the caller's workspace and in `other_workspaces` when not.)
- `type` is left out, which per RFC 9457 means `about:blank`.

| Status | `code` | When |
|---|---|---|
| 401 | `unauthenticated` | the user hook returned no user |
| 403 | `forbidden` | the permission hook said no |
| 404 | `not_found` | the record doesn't exist in this tenant |
| 409 | `booking.conflict` | the capacity check rejected the booking (§3.3) |
| 409 | `resource.in_use`, `resource_type.in_use`, `booking_type.in_use`, `node.in_use` | a delete is blocked (§2.2) |
| 409 | `external_id.taken` | the `external_id` is already used in this tenant and table (the response doesn't say by which record) |
| 409 | `external_id.unavailable` | the `external_id` is held by a record the caller may not see (another workspace's, or a private booking; M3 spec §4). The answer doesn't say which record, nor where; the refusal itself still tells that the id is held, which uniqueness per tenant can't avoid (changed 2026-12-23) |
| 412 | `booking.stale` | `If-Match` names an outdated version |
| 415 | `unsupported_media_type` | a request body that isn't `application/json` |
| 422 | `validation_failed` | the request is invalid; `errors` lists each problem |

Each item in `errors` has a `code`, a `path` (for example `["fields", "serial_number"]`) and `params`. The item codes
in M1:

| Item `code` | Meaning |
|---|---|
| `value.invalid` | a basic format problem: missing property, too long, not a number, more than 4 decimal places, … |
| `reference.not_found` | an id in the body (booking type, resource, parent node, …) doesn't exist in this tenant |
| `booking.amount_exceeds_capacity` | one resource amount is larger than that resource's capacity, on a `reject` type (§3.3) |
| `time.missing_offset` | a timestamp without an offset |
| `time.window_too_large` | a `from`–`to` window longer than 400 days |
| `field.unknown`, `field.required`, `field.invalid_type`, `field.invalid_option` | custom field checks (§2.3) |
| `booking.end_before_start` | `end` is not after `start` |
| `booking.no_resources`, `booking.duplicate_resource` | the `resources` list is empty, or names a resource twice |
| `booking.resource_not_in_workspace` | a resource isn't in the booking's workspace tree |
| `booking.type_other_workspace` | a type change to another workspace's type |
| `node.cycle`, `node.duplicate_resource`, `node.parent_other_workspace`, `node.invalid_kind` | tree rule violations (§2.2) |

**Warnings** come back with successful `POST` and `PATCH` requests:
`{"code": "booking.over_capacity", "params": {"resource_id": "…", "start": "…", "end": "…", "load": 120, "capacity": 100}}`.

### 5.7 The OpenAPI file

FastAPI generates the spec. It's committed as `openapi.json` at the repository root. `just gen-client` regenerates the
TypeScript types from it, and CI fails if the file and the code disagree.

## 6. TypeScript

### 6.1 Layout

A pnpm workspace under `js/` with two packages in M1, both ESM only, built with Vite in library mode, with type
declarations. The React wrapper comes in M5.

### 6.2 `@open-scheduler/core`

Framework-free; it has no UI framework dependency.

- **API client:** types generated from `openapi.json` by `openapi-typescript`, used through `openapi-fetch`, a small
  typed fetch wrapper. No generated classes.
- **Bryntum sync:** maps the timeline response to Bryntum's stores:
  - The tree goes into Bryntum's tree resource store. Group nodes are parents you can't book on; resource nodes are
    bookable, including those with children.
  - Bookings go into the event store, and their resources into the assignment store, so a booking with several
    resources appears on each of its rows.
  - Busy blocks become grey events that can't be dragged, resized or edited. M2 uses the same technique for
    non-working time. (M2 draws non-working time and blocked periods differently, as a layer of its own on each row,
    painted on Bryntum's `renderRow`: [M2 spec §10.3](2026-12-02-m2-rules-engine.md#103-non-working-time-blocked-periods-and-the-current-time)
    and [`docs/bryntum.md`](../bryntum.md).)
  - We don't use Bryntum's CrudManager or its load/sync protocol.
- **Edits the server confirms (the snap-back):**
  - Bryntum's drag and resize, and its editor's save, can wait for an asynchronous check before a change becomes
    final. We hook in there and call the API. Drawing a booking opens the editor, so a new booking goes to the server
    when the editor saves it.
  - 2xx: the change stays; warnings appear as a toast.
  - 409 or 412: the bar snaps back to where it was, with the translated message. After a 412 the view reloads.
  - The bar moves for good only once the server has accepted the change.

### 6.3 `@open-scheduler/elements`: `<os-timeline>`

```html
<os-timeline api-base="/scheduler" workspace="…" locale="de" view="month" date="2026-12-14"></os-timeline>
```

| Attribute / property | Meaning |
|---|---|
| `api-base` | where the host mounted the API (required) |
| `workspace` | the workspace id (required) |
| `locale` | `en` (default) or `de`; switches our messages and Bryntum's built-in texts |
| `view` | `week` or `month` (default) |
| `date` | the date to start at, `YYYY-MM-DD`; default today |
| `credentials` | `same-origin` (default) or `include`, for an API on another origin |
| `getHeaders` (property only) | a function returning extra request headers, for hosts that use tokens |

- It loads `/timeline` for the visible range plus a margin, and loads again when you scroll or zoom past it.
- **Credentials:** it sends the host's cookies for same-origin requests by default. Tokens go only through
  `getHeaders`; never in attributes, URLs or `localStorage`.
- **User text is always HTML-escaped** (names, labels, descriptions, messages) wherever it reaches Bryntum's
  renderers, tooltips or our toasts. Descriptions are shown as plain text; nothing renders Markdown in M1.
- **What you can do in M1:**
  - expand and collapse the tree
  - see bars colored by booking type, and grey busy blocks. A bar's text is its booking type's name.
  - drag, resize and drag-create bookings, or double-click an empty spot to create one. Group rows can't be booked
    or dropped on; such a drop snaps back, and a double click there does nothing.
  - drag one row of a booking with several resources: the booking's times change for all of its resources, and only
    that one resource is swapped for the row it's dropped on. Dropping on a resource that's already in the booking
    snaps back with the `booking.duplicate_resource` message, without calling the server.
  - delete a booking from its right-click menu
  - edit a booking in Bryntum's built-in editor, limited to type, start, end and description, plus the amount for a
    booking with one resource. Drag-create opens the editor; on a rejection the editor stays open and shows the
    message. A drawn booking starts with its type's default amount, and an empty amount means the full capacity.
- **Limit in M1:** the editor has no custom fields, so a booking type with a required field can only be booked
  through the API until `<os-booking-form>` arrives in M5. The editor shows the field error message if you try.
- **DOM events:** `os-booking-saved` (with the booking and its warnings), `os-booking-deleted`, `os-booking-rejected`
  (with the problem) and `os-error`.
- It renders in a shadow DOM, with Bryntum's theme CSS loaded inside it.

### 6.4 i18n

- Our user-facing strings are ICU messages in `js/core/src/i18n/en.json` and `de.json`, formatted with
  `intl-messageformat`. Every error, item and warning code in §5.6 has a message in both languages; the message uses
  the code's `params`.
- Bryntum's own texts use its built-in English and German locales.
- Times show in the browser's time zone in M1. Time zone settings come in M2. (M2 shows the workspace's zone, or the
  one the `time-zone` attribute names: [M2 spec §10.2](2026-12-02-m2-rules-engine.md#102-display-time-zone).)

### 6.5 Bryntum dependency

- Bryntum Scheduler Community 8.x (`@bryntum/scheduler-community`, which pins `@bryntum/core-community`,
  `grid-community` and `engine-community` at the same exact version) is a **peer dependency** of `core` and `elements`,
  so a host never ends up with two copies. Each Bryntum package exports only its own classes (for example
  `LocaleManager` and `Toast` come from `@bryntum/core-community`, `TreeColumn` from `@bryntum/grid-community`), so
  every `@bryntum` package we import from is declared as a peer at the same exact version (pnpm is strict).
- What we learned about Bryntum (packages, features, the APIs we use) is kept in [`docs/bryntum.md`](../bryntum.md).
- The repository has its own `.npmrc` that sends the `@bryntum` scope to the public npm registry, so installs work
  even where a user's npm config sends `@bryntum` to Bryntum's private registry.

### 6.6 First step: a spike

The TypeScript work starts with a short spike that checks, in Community 8.x:

1. Events with several assignments, and tree resources.
2. Asynchronous finalization of drag, resize and drag-create.
3. Rendering inside a shadow DOM.

If any of these fails, the work stops and the owner decides how to proceed before anything is designed around it.

## 7. Example host and demo data

`examples/fastapi/` is a small FastAPI app:

- SQLite, with the database file git-ignored.
- A fixed tenant, `default`.
- A demo login: pick a user from a list; the choice is kept in a signed cookie with a random secret made at each
  start. It's clearly marked as not secure, and the server listens on `127.0.0.1` only.
- `authorize` allows everything for a logged-in user.
- The API is mounted at `/scheduler`. A plain HTML page shows `<os-timeline>`, with a workspace picker and an
  English/German switch.

`just demo` creates the database and loads this sample data:

| Workspace | Tree | Booking types |
|---|---|---|
| Lab equipment | Erlangen → Lab A → Microscope 1, Microscope 2; Erlangen → Laptops (capacity 10) | Booking (`shared`, amount 1, `reject`); Maintenance (`everywhere`, `reject`) |
| Vacation | Engineering → Alice, Bob; Design → Chris | Vacation (`everywhere`, `warn`) |
| Projects | Alice, Bob, Chris | Allocation (`shared`, amount 50 %, `warn`) |
| On-call | Alice, Bob | On-call (`workspace`, `warn`) |

Resource types: Person (`%`, capacity 100; fields: department, role) and Device (`units`, capacity 1; field: serial
number). A few sample bookings in the coming weeks show every case from §3.4, plus a microscope kit: one booking with
Microscope 1 and 2 laptops.

## 8. Testing

- **Engine:** unit tests plus Hypothesis property tests:
  - The sweep (§3.7) always agrees with a brute-force version that checks every moment, on random input.
  - With capacities and booking types held constant, no accepted create or update ever leaves a moment where a pool
    overflows while a `reject` booking covering it counts in that pool. (Changing a capacity or a type can create such
    an overflow; §3.3 allows that.)
  - An update that only shrinks a booking inside an existing overflow is accepted.
  - Field validation accepts exactly the values §2.3 allows.
- **Storage and service:** pytest on SQLite **and** PostgreSQL.
  - A query with no tenant set raises.
  - On PostgreSQL, two simultaneous requests for the last slot: exactly one succeeds.
- **API:** tests through FastAPI's test client for every endpoint, including error codes and `If-Match`.
- **Tenant isolation (mandatory):** one test goes through **every route in the OpenAPI spec**. Tenant B gets 404 for
  every record of tenant A, never 403, which would reveal that it exists. A route without an isolation case makes the
  test fail, so a new endpoint can't skip it.
- **Drift checks:** `openapi.json` matches the code, and the Alembic migrations match the models.
- **TypeScript:** Vitest for `core`: the mapping into Bryntum stores, error-code-to-message, and the snap-back logic
  with a mocked API.
- **End to end:** Playwright against the example host: create and move a booking; a conflict snaps back with its
  message; a busy block appears; switching to German translates the message.

## 9. Tooling and CI

| Concern | Python | TypeScript |
|---|---|---|
| Workspace | uv | pnpm 10 (pinned through `packageManager`), Node 24 or newer |
| Lint / format | ruff | Biome |
| Types | pyright (strict) | TypeScript (strict) |
| Tests | pytest + Hypothesis | Vitest + Playwright |

- `just setup | dev | build | test | test-pg | e2e | lint | fmt | gen-client | demo`. `just test-pg` starts a throwaway
  PostgreSQL in Docker.
- GitHub Actions on every push and pull request:
  - the oldest and the newest supported Python (3.11 and 3.15), each on SQLite and on PostgreSQL service containers
    (the oldest and newest supported: 15 and 19)
  - TypeScript lint, type checks, Vitest and build, on Node 24 (the oldest active LTS)
  - Playwright against the example host
  - the drift checks
- Python and npm packages share one version, `0.1.0.dev0`. Publishing waits until the owner decides to tag 0.1.0.
- `docs/getting-started.md` shows the three ways to use the library (§4.2) and how to put `<os-timeline>` on a page.

## 10. Repository layout after M1

```
open-scheduler/
├─ python/
│  ├─ pyproject.toml            uv workspace root
│  └─ open-scheduler/           the library
├─ js/
│  ├─ package.json, pnpm-workspace.yaml
│  ├─ .npmrc                    @bryntum scope → public npm registry
│  ├─ core/                     @open-scheduler/core
│  ├─ elements/                 @open-scheduler/elements
│  └─ e2e/                      Playwright tests against the demo host
├─ examples/fastapi/            demo host and sample data (its own uv project, like an outside app)
├─ docs/                        roadmap.md, getting-started.md, specs/
├─ openapi.json                 generated, committed
├─ justfile
└─ .github/workflows/ci.yml
```

## 11. Risks

| Risk | Mitigation |
|---|---|
| Bryntum Community lacks something §6 relies on (several assignments, tree resources, async finalization, shadow DOM) | The spike in §6.6 comes first; the owner decides before we design around a gap. Fallback for the shadow DOM: light DOM with scoped class names. |
| SQLite's Python driver handles transactions in its own way, which can defeat `BEGIN IMMEDIATE` | Emit `BEGIN IMMEDIATE` on our own connection when no transaction is open, without changing the host's engine (§3.5); the concurrency tests cover it on a file database. |
| Raw SQL, bulk inserts or a session that isn't ours bypass the tenant filter | Library code uses only ORM statements on tenant tables and only its own session class (§4.4); the `(tenant_id, id)` foreign keys refuse cross-tenant links in the database; code review checks for it. |
| A host engine set to a stricter isolation level breaks the lock | Our transactions set `READ COMMITTED` on their own connection (§3.5). |
| The capacity rules have an unintended edge case | Property tests against a brute-force version (§8); the examples in §3.4 are tests too. |

## 12. Decisions

Agreed with the owner on 2026-12-02:

- M1 is a walking skeleton through every layer, not the engine alone or the backend alone.
- Every main entity has `description` (plain text), `metadata` (free-form JSON for hosts and plugins) and
  `external_id`. Translated names can be added later as an extra column without breaking anything.
- A booking can use several resources, each with its own amount, from day one.
- `blocks` (`everywhere`, `shared`, `workspace`) and `on_conflict` (`reject`, `warn`) as in §3.
- Synchronous Python, Python 3.11+, the API under `/v1`, snake_case JSON, RFC 9457 errors with stable codes.
- Other workspaces' bookings show as busy blocks only, from M1 on.
- `<os-timeline>` as a web component in a shadow DOM; the React wrapper in M5.

Settled after the independent review of this spec (2026-12-02):

- Overflows are reported per resource as merged time intervals; an `everywhere` booking is checked against the shared
  pool and its own workspace pool only; an update is rejected only where it adds load to a rejecting overflow (§3.3).
- Busy blocks are merged load segments, without booking boundaries (§5.3).
- Omitted `amount` = the type's default; `null` = full capacity (§2.2).
- Tenant scoping per session plus `(tenant_id, id)` foreign keys; `READ COMMITTED` and row locks for writes (§3.5,
  §4.4); a fixed order of checks so errors never reveal another tenant's data (§4.7).
- `authorize` takes one `AuthCheck` object, so it can grow without breaking hosts (§4.7).
- JSON-only request bodies against CSRF; HTML-escaping of all user text in the UI (§5.1, §6.3).

Settled in the final review of the implementation (2026-12-02):

- An update locks the booking's row before its resources, so it holds the locks of the resources the check reads,
  even when another request moved the booking in between (§3.5).
- Writes to one tree take turns through a lock on the workspace's row (§2.2).
- An update compares only the amounts it sets with the capacity, and runs the check only when times, resources,
  amounts or type change (§3.3).
- Input the databases can't store is a 422 on both, never a 500; the API serves no docs pages (§5.1).
