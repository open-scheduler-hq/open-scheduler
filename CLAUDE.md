# Open Scheduler: project context

> **Status: M1–M11 are done; 0.1.0 was the first release, 0.2.0 is the latest** ([`CHANGELOG.md`](CHANGELOG.md)).
> This file is the agreed technical design. v1 was built in milestones, each with its own spec; the milestones are in
> [`docs/roadmap.md`](docs/roadmap.md), each milestone's spec in [`docs/specs/`](docs/specs/).

## 1. Vision

- An open-source (**MIT**), **generic, configurable scheduling platform** built on **Bryntum Scheduler Community**.
- **Library first:** the core ships as libraries (Python + TypeScript) that any project can integrate. The Open
  Scheduler app is built on top of those libraries, the same way an outside project would use them.
- **Flexibility and genericity come first.**
- **Deploy anywhere:** no tie to any cloud provider, and it runs on a private server.
- **BYOK AI:** smart features using the user's own model or key, and optional.

## 2. Product model

**A configurable core plus ready-made templates.** It is not a low-code table builder.

- **Tenant → workspaces.** A workspace is one scheduling space (e.g. "Vacation Planner", "Lab Equipment"), created from a
  template.
- **Resource types** have custom fields (Person: department, role; Device: serial number, location).
- **Resources** are the timeline rows, arranged in a **tree**. The tree is also how grouping works.
- **Resources are shared across workspaces within a tenant, and tenants are strictly isolated.**
  - Each resource exists **once per tenant**.
  - Each workspace picks which resources it includes and arranges **its own tree**.
  - Every booking type declares **what it blocks**: the resource everywhere (vacation), shared capacity (a project
    allocation uses part of a person's capacity), or capacity only within its own workspace (an on-call shift doesn't
    use the person's project capacity).
  - **Privacy:** other workspaces see **busy/free only** by default, never the details or the reason. Sick leave is
    health data under GDPR.
- **Booking types** have custom fields, a color and rules: needs approval, min/max length, capacity use, counts against a quota.
- **Capacity model:** resources have a capacity and bookings consume units of it. A person might have 100% or 8h/day, a room 10
  seats, a device 1. One rule engine covers exclusive booking, shared capacity and partial allocation.
- **Quotas / allowances**, e.g. 25 vacation days a year.
- **Availability:** working hours, holiday calendars, blocked periods.
- **Permissions per workspace:** view, book for self, book for others, approve, administer.
- **Views over the same data:** timeline (Bryntum Scheduler), calendar (Bryntum Calendar), list (Bryntum Grid).

### v1 templates

1. **Vacation / absence planning**
2. **Equipment booking**
3. **Project staffing** (partial allocation, utilization)

Every template needs:
- a one-command Docker Compose install with sample data
- local + OIDC login
- the REST API and webhooks
- ICS feeds and CSV export
- English + German
- a mobile-friendly web UI
- the MCP server

**Products** (M10, [spec](docs/specs/2026-12-18-m10-products.md)): the three templates grow into products an
organization adds from the app, each a template plus a wizard, its roles, pages and notice texts. A plugin declares
them; the library activates one per tenant in one write, and a workspace records its product. Writing one:
[docs/developers/products.md](docs/developers/products.md). The guides for their admins:
[Leave](docs/products/leave.md), [Equipment & rooms](docs/products/equipment.md),
[Resource planning](docs/products/planning.md).

**Gantt plans** (M12, [spec](docs/specs/2027-01-01-m12-gantt.md)) is a fourth product: plans of tasks, links, milestones
and the critical path. Its plans are the plugin's own rows, not bookings, and its dates are calculated on the server
([its guide](docs/products/gantt.md)). Part A is built, with own fields, views, plan templates and copy and paste;
assigning people and things (B), tracking (C) and a view of many plans (D) come next.

**Critical-path platform code** (Bryntum Community lacks it): availability blocks, filtering, tree grouping, recurrence
expanded on the server, and time zones. Staffing also needs a custom utilization row.

| | Vacation / absence | Equipment booking | Project staffing |
|---|---|---|---|
| Core flow | request → approve/decline with comment, email and history; custom leave types (paid/unpaid, counts or not); allowance per type, pro-rated for joiners, leavers and part-timers; manual adjustments | catalogue with types, fields, images and a tree (site → lab → instrument); book → approve → check out → return → overdue | people grouped by team; allocation in h/day or %; projects/clients for color and filtering; tentative vs confirmed; placeholder/role rows |
| Rules | carry-over with cap and expiry (e.g. German § 7 BUrlG: by end of March); blackout periods; max-away warning; substitute approver; two-stage approval; reasons hidden from colleagues | min/max duration, minimum notice, maximum advance booking; quotas per user and group; approval per resource; conflict check safe under simultaneous requests; qualified-users list per item | over-allocation warning; filter by skill/tag; hour budget per project |
| Time model | half days drawn at true width; working days from part-time schedules; public holidays by country/region plus company days off | opening hours, blackouts, maintenance blocks; recurring bookings; **quantity** (N identical units, remaining count shown) | working hours per person; capacity reduced automatically by approved leave and holidays |
| Views | team timeline (year/month); filter by department; "who's off today" | timeline for managers; calendar/list for borrowers; QR code per item | utilization row/heatmap, red above 100%; utilization by team and role |

## 3. Bryntum

- **Community tier only (MIT):** the `@bryntum/*-community` npm packages, v8.x. Never use the `-core` or `-enterprise`
  packages, and never copy paid-tier code.
- **What Community Scheduler includes:**
  - EventDrag, EventResize, EventDragCreate, EventEdit
  - EventMenu, ResourceMenu, ScheduleMenu
  - EventTooltip, ScheduleTooltip, TimeAxisHeaderMenu
  - Dependencies, ColumnLines
  - vertical mode, tree resources (Grid `Tree`)
  - about 45 locales, themes
- **Paid only, so not available to us:**
  - NonWorkingTime, TimeRanges, ResourceTimeRanges
  - EventFilter, Grid Group
  - recurrence, time zones, undo
  - Labels, Pan, StickyEvents, HeaderZoom
  - PdfExport, Print, Summary
  - Bryntum's own AI feature
- **We build the gaps ourselves, as MIT code:**
  - filtering UI (on the store filter API)
  - recurrence (expanded on the server)
  - time zones (store UTC, convert on the client)
  - grouping (tree resources)
  - availability blocks, non-working time and today markers (special non-draggable events or our own rendering)
- **Gantt Community** (`@bryntum/gantt-community`, an optional peer dependency) draws `<os-gantt>`. Critical path,
  undo, labels and the today line are our own ([docs/bryntum.md](docs/bryntum.md)).
- Bryntum is a **peer dependency** of our TS packages. A host app must never end up with two Bryntum copies or tiers.
- If your npm config routes the `@bryntum` scope to Bryntum's private registry, the `-community` packages return 404.
  Install them from the public npm registry.

## 4. Architecture

### 4.1 Library vs app boundary

Rule of thumb: **if a host app would want to make the decision itself (how users log in, how emails are sent, what admin
screens look like), it belongs in the app. If it's a scheduling rule that must behave the same everywhere, it's library.**

| | Library (embeddable scheduling engine) | App (built on the library) |
|---|---|---|
| Domain | resource types and fields, resource tree, booking types, capacity and conflicts, approval *states*, quotas, availability and holidays, recurrence, time zones | which templates to offer, workspace setup wizard |
| Data | database models, migrations, automatic tenant filter | organizations mapped to tenants |
| API | mountable REST API | mounts it, plus app-only endpoints |
| Users | **hooks only**: current user, permission decision | **login**, accounts, sessions, OIDC, user management |
| Notifications | **emits domain events** (`booking.requested`, `booking.approved`, …); **notices**: who should hear, checked through the hooks, the inbox, the channel hook | **email/SMTP**, notification preferences, channel plugins |
| UI | `core`, `elements`, `react` (the Bryntum wrapper lives here) | admin screens, settings, branding, app shell |
| Extensibility | plugin system and hook definitions | the built-in plugins it bundles |
| Files | pictures: the `FileStore` protocol, local disk and any S3-compatible store, uploads checked by their bytes | where they're kept (its settings), a resource's page, QR codes |
| Running it | embedded: the host's job; service mode: the headless engine image (§4.11) | Docker image, compose, Helm, job runner |

Templates: the **format and loader** are in the library; **template packs** are plugins.

### 4.2 Python library

- **A rules engine that works with any framework.** It's plain Python with no web framework: capacity/conflicts,
  recurrence, quotas, availability, permission checks. It can be called directly without HTTP.
- **Storage:** SQLAlchemy 2 + Alembic, with **our own table prefix and our own migration history**, so it can live
  inside a host app's database. Supports PostgreSQL and SQLite.
- **API:** built with FastAPI and shipped as an **ASGI app that hosts mount under a path**. FastAPI/Starlette mount it in
  one line, Django through ASGI routing, Flask through an adapter.
- **Host hooks:** current user, permission decision, tenant id. The app provides the defaults (local accounts + OIDC).
  The library also ships a **JWT/JWKS identity adapter** for service mode (§4.11).
- **OpenAPI generates the TypeScript client and types.** Never hand-write duplicate types.

### 4.3 Tenancy

- Every table has a `tenant_id`, supplied by the host through a hook. The **storage layer adds the tenant filter to
  every query automatically**, so individual endpoints can't forget it.
- PostgreSQL row-level security is optional extra protection. SQLite relies on the automatic filter alone.
- Single-tenant hosts configure one fixed ID (e.g. `"default"`). Going multi-tenant later needs no migration.
- IDs are UUIDs, and uniqueness rules apply per tenant, so tenants can be exported, imported, merged or moved.

### 4.4 TypeScript packages

- `@open-scheduler/core`: headless, no framework. Generated API client and types, sync with Bryntum stores, our
  implementations of the gap features, shared translations.
- `@open-scheduler/elements`: our own framework-free web components (`<os-timeline>`, `<os-calendar>`,
  `<os-booking-form>`, `<os-gantt>`). `<os-gantt>` takes tasks and links as data and loads nothing. Bryntum's `<bryntum-scheduler>` tag is only a proof of concept, so we don't build on it.
- `@open-scheduler/react`: a thin wrapper, shipping in v1. **No Angular or Vue wrappers** (owner, 2026-12-22, dropped):
  those apps use the web components of `@open-scheduler/elements` directly.
- These three never depend on MUI (§4.10). The elements take a page's look through optional `--os-*` CSS properties.

### 4.5 Plugins

- **Python:** plugins are pip packages that register through entry points and `pluggy` hooks. They can add booking
  rules, field types, notification channels, calendar sync, API routes, AI tools and template packs.
- **TypeScript:** a matching UI registry for field editors, timeline renderers, toolbar actions and settings panels.
- **Built-in features are plugins too** (email, ICS, templates), which keeps the core small and proves the hooks work.
- Hooks are versioned and **experimental during 0.x**. Each plugin declares which core versions it supports. Start with
  a small hook set and add hooks when real plugins need them. Docs say "install only trusted plugins".

### 4.6 Deployment

Minimal dependencies; nothing cloud-specific is ever required.

- **One container for the app** (API + built frontend), `docker compose` with Postgres, a Helm chart, and `pip install`.
  A separate **headless engine image** covers service mode.
- **SQLite by default**; **PostgreSQL** recommended for production. The core is tested on both and avoids
  PostgreSQL-only features.
- **Background jobs run in-process**, queued in a database table, with an optional separate worker. **No Redis or RabbitMQ.**
- **SMTP email** (provider APIs as plugins), **local disk or any S3-compatible storage**, **local + any OIDC** login.
- **Configuration:** environment variables plus a first-run setup screen.

### 4.7 API

- **Our own resource-oriented REST API (OpenAPI) is the single public contract:** `/workspaces`, `/resources`,
  `/bookings`, `/bookings/{id}/approve`, …
- **Bryntum is an implementation detail of `@open-scheduler/core`.** When the server rejects a change (conflict, quota,
  needs approval), the bar snaps back with a clear message.
- Bryntum's load/sync protocol is **not** the API. If edits to many items at once need batching, add a bulk REST endpoint.

### 4.8 Real-time updates

- **Server-Sent Events (SSE)**, driven by the library's domain events. `@open-scheduler/core` applies them to Bryntum's
  stores.
- Every event is **filtered by tenant and by the viewer's permissions**; busy/free visibility still applies.
- One instance passes events in memory. Several PostgreSQL instances fan them out through **LISTEN/NOTIFY**. No Redis.
- The same event stream feeds webhooks and plugins.
- A plugin adds events of its own (`event_kinds()`, `session.announce()`), each with a check of who may hear of it.

### 4.9 App login (app only; the library just has the current-user hook)

- **v1:**
  - first-run admin setup with no default passwords
  - local accounts (verification and reset via SMTP, plus admin-generated links when there's no SMTP)
  - **any OIDC provider**
  - **TOTP two-factor**
  - invitations, optional domain auto-join, a self-registration toggle (off by default)
  - an admin recovery CLI (`open-scheduler admin reset-password`)
- **Later:** passkeys, magic links, SAML, SCIM.
- **Sessions:** secure HTTP-only cookies in the browser, API tokens for integrations and MCP. **Never put tokens in
  `localStorage` or in URLs.**
  - **The first exception: calendar feeds** (the owner's choice, 2026-12-03). Google Calendar and Outlook.com can only
    subscribe to a plain URL, so a feed's URL carries a secret. That secret reads one feed and nothing else, is stored
    hashed, and can be rotated or revoked ([M4 spec §12](docs/specs/2026-12-03-m4-plugins-data-out.md)).
  - **The second exception: emailed and printed codes, in a link's fragment** (`…/reset-password#code=…`). An email's
    link must carry something, and a fragment never reaches a server, a log or a `Referer`. The codes are single-use,
    short-lived and hashed ([M7 spec decision 4](docs/specs/2026-12-06-m7-app.md#15-decisions)). The owner can
    overturn this; the alternative is typing a code from the email.
  - **The third exception: booking links, in a link's fragment** (the owner's choice, 2026-12-31; `…/book#link=…`,
    `…/visit#visit=…`). People without an account book from a link or a printed QR code, so the address must carry
    something. Unlike the second's, these codes aren't single-use, and stay in histories, bookmarks, posters and
    forwarded emails. They are stored hashed, with a sealed copy. At worst
    ([M10 spec §6.5](docs/specs/2026-12-18-m10-products.md#65-booking-links)):
    - **a link's code**, until an admin renews, switches off or deletes the link: see its items (description, picture,
      place, how many there are and are free); ask under a false name, 30 an hour per link, which emails our own words
      to any address, 3 an hour per address; hold times until an approver declines, 20 at once; really book where no
      approval is needed, only with an email server; and so keep others out.
    - **a visitor's code**, until 30 days after the booking or until the data is deleted: confirm the request; read
      the booking, the approver's comment and, once confirmed or without an email server, the name, email and note;
      see how many other requests and bookings a confirmed address has; cancel; once confirmed, delete all of that
      address's data, which cancels its bookings ahead; and reach the link's address while it's the one asked through.

### 4.10 Repository layout and tooling

```
open-scheduler/
├─ python/                         uv workspace
│  ├─ open-scheduler/              LIBRARY: engine, storage, mountable API, hooks, events, plugin system
│  ├─ open-scheduler-ai/           built-in plugin: BYOK providers, AI workspace setup, NL booking, MCP server
│  ├─ open-scheduler-products/     built-in plugin: the products (leave, equipment & rooms, planning, Gantt)
│  └─ open-scheduler-app/          APP backend: login/OIDC/TOTP, SMTP email, admin, setup wizard, CLI
├─ js/                             pnpm workspace
│  ├─ core/                        @open-scheduler/core
│  ├─ elements/                    @open-scheduler/elements
│  ├─ react/                       @open-scheduler/react
│  └─ app-web/                     APP frontend (React)
├─ docs/                           guides (getting started, self-hosting, templates, AI, Bryntum), specs
├─ deploy/                         app image, headless engine image, compose, Helm (one-click templates: later)
├─ examples/                       FastAPI, Django, Flask, Spring Boot (service mode), plain HTML, React
├─ scripts/                        release tag check, version bump, third-party notices
└─ openapi.json                    the library's API reference (the app's and the AI plugin's are in their packages)
```

| Concern | Python | TypeScript |
|---|---|---|
| Packages / workspace | uv | pnpm |
| Lint / format | ruff | Biome |
| Types | pyright (strict) | TypeScript strict |
| Tests | pytest (SQLite **and** PostgreSQL) | Vitest + Playwright |
| Build / publish | uv build → PyPI | Vite → npm |

- **MUI only in `js/app-web`** (M11, [spec](docs/specs/2026-12-24-m11-look.md)), and only its MIT-licensed packages:
  [the web app's look](docs/developers/web-app.md).
- Python and TS package versions **move together**.
- **GitHub Actions CI:** tests on SQLite on every push and on PostgreSQL each night; a release (tag `v<version>`) needs
  both, pushes both images and the Helm chart (an OCI chart) to GHCR, publishes to PyPI and npm by trusted publishing
  with signed provenance, and makes the GitHub release. The first upload is the owner's: their accounts and a public
  repository ([docs/developers/releasing.md](docs/developers/releasing.md)).
- **Task runner `just`:** `just dev`, `just test`, `just gen-client`.

### 4.11 Integration modes

| Mode | Who | How |
|---|---|---|
| **Embedded** | Python backends (FastAPI, Django, Flask) | `pip install open-scheduler`, mount the ASGI API, implement hooks |
| **Service** | any backend: Java/Spring Boot, .NET, Node, PHP, Go | run the **headless engine** container and call its REST API |
| **UI only** | any frontend | `@open-scheduler/elements` / `react` pointed at the engine |

Service mode:
- the **headless engine image**: library API only, no app login, email or admin
- a **JWT/JWKS identity adapter**, configured by environment variables, that maps token claims to user, tenant and roles
- **role mapping** through config
- **signed webhooks**
- the **OpenAPI spec published with every release**
- an `examples/spring-boot/` example

Trade-offs: an extra network hop, two deployments, data kept in sync via API and webhooks, and no transaction across both
systems.

### 4.12 Testing

- Test-first for the rules engine, with **property-based tests (Hypothesis)** for capacity, conflicts, quotas,
  recurrence and time zones.
- API tests run on SQLite and PostgreSQL. **Tenant-isolation tests are mandatory for every endpoint.**
- Each template gets end-to-end Playwright tests of its main flow.
- Built-in plugins are tested through the public hooks only.

### 4.13 i18n

- **v1: English and German, complete.** Other languages come from the community through Weblate.
- **Every user-facing string lives in ICU message files**, shared by the library UI packages and the app. Bryntum's own
  UI text uses its built-in locales.
- Public holidays come from an open holiday library. Dates, times and the first day of the week follow the user's locale.

## 5. AI (BYOK, optional)

**v1:**
1. **AI workspace setup:** a plain-language description becomes resource types, fields, booking rules and a resource
   tree, which the user reviews before anything is created.
2. **Natural-language booking:** "I'm off Dec 23 – Jan 2" becomes a proposed booking, checked by the rules engine and
   confirmed by the user.
3. **MCP server:** assistants can query the API and propose changes, limited to the user's permissions.

**Rules:**
- **AI is off until an admin adds a key**, and everything works without it.
- Providers: OpenAI, Anthropic, and any OpenAI-compatible endpoint (e.g. Ollama, vLLM, OpenRouter, Azure).
- **AI only suggests, and the user confirms.** It acts only within the user's permissions. Usage of the user's own key is never metered.

## 6. Licensing principles

- This repository is and stays **MIT**. No relicensing.
- Features never move from free to paid. Any optional commercial add-ons live outside this repository, as
  separately licensed plugins.
- Telemetry is **off by default**, opt-in and anonymous.
