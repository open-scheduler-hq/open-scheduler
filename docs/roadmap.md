# v1 roadmap

Open Scheduler v1 ships in milestones. Each milestone gets its own spec (in [`specs/`](specs/)), its own
implementation plan and its own code, and ends with something tested that you can run.

The library comes first (M1–M6). The app is built on it afterwards (M7–M9), the same way an outside project would use
it. The overall design is in [`CLAUDE.md`](../CLAUDE.md).

| # | Milestone | Delivers | Status |
|---|---|---|---|
| **M1** | **Walking skeleton** | Python package with the core data model (workspaces, resource types with fields, the resource tree, booking types with capacity, bookings with one or more resources); storage with migrations and the automatic tenant filter, on SQLite and PostgreSQL; the capacity and conflict check; the mountable REST API and host hooks; a minimal plugin system; the generated TS client; `@open-scheduler/core` and `<os-timeline>` with snap-back when the server rejects a change; an example FastAPI host; CI and tooling. | done: [spec](specs/2026-12-02-m1-walking-skeleton.md), [plan](plans/2026-12-02-m1-walking-skeleton.md), [getting started](getting-started.md) |
| M2 | Rules engine in depth | Availability (working hours, holiday calendars, blocked periods), time zones, recurrence expanded on the server, quotas and allowances, approval states, booking-type rules (min/max length, minimum notice, how far ahead you can book), half days. The timeline shows non-working time and a today marker. Property-based tests throughout. | done: [spec](specs/2026-12-02-m2-rules-engine.md); part A (calendars, time zones, booking rules, blocked periods, the timeline's shading): [plan](plans/2026-12-02-m2a-availability-and-rules.md); part B (approvals with history, quotas with allowances and grants, balances, dry runs, the timeline's status actions): [plan](plans/2026-12-02-m2b-approvals-and-quotas.md); part C (series expanded on the server, changed, approved or cancelled as a whole, with a repeat marker on the timeline): [plan](plans/2026-12-03-m2c-recurrence.md); all in [getting started](getting-started.md) |
| M3 | Permissions, privacy, events | Per-workspace permissions with a ready-made implementation behind the hook; permission-based access to other workspaces' booking details; domain events; SSE filtered by tenant and permissions (PostgreSQL LISTEN/NOTIFY across instances); signed webhooks. | done: [spec](specs/2026-12-03-m3-permissions-events.md); part A done (bookings for a user, roles and assignments, the ready-made model `decide()`, the first owner, booking around rules, what the timeline lets the user do): [plan](plans/2026-12-03-m3a-permissions.md), in [getting started](getting-started.md#9-permissions); part B done (private booking types and private fields, viewing before acting, every read redacted, quotas that count a private type, the timeline's private blocks and other workspaces' bookings): [plan](plans/2026-12-03-m3b-privacy.md), in [getting started](getting-started.md#10-privacy); part C done (the event log, read after a cursor and pruned; a stream of each viewer's changes to a timeline, across instances with PostgreSQL LISTEN/NOTIFY; `subscribe()` in `core`, and the timeline's live mode with its offline mark): [plan](plans/2026-12-03-m3c-events.md), in [getting started](getting-started.md#11-events-and-live-updates); part D done (jobs and a worker, in the app's process or its own; signed webhooks with retries, a log of attempts and pings, only to public addresses unless allowed; the demo's inbox): [plan](plans/2026-12-03-m3d-jobs-and-webhooks.md), in [getting started](getting-started.md#12-webhooks-and-the-worker) |
| M4 | Plugins and data out | More plugin hooks (API routes, job kinds, `on_event` for domain events, permissions and actions, tables, field types, rule kinds), the TS UI registry, the template format and loader, ICS feeds and CSV export as built-in plugins. Notification channels move to M7 and field editors to M5 ([spec §19](specs/2026-12-03-m4-plugins-data-out.md#19-decisions)). | in progress: [spec](specs/2026-12-03-m4-plugins-data-out.md) |
| M5 | UI depth | Filtering, tree grouping controls, calendar and list views, `<os-booking-form>` with custom fields and several resources, field editors in the UI registry (moved from M4), `GET /v1/me` for permission hints in UIs, complete English and German, mobile layout, the React wrapper, the staffing utilization row. | |
| M6 | Service mode | Headless engine image, JWT/JWKS identity adapter, role mapping, OpenAPI spec published per release, Django, Flask and Spring Boot examples. **The library v1 is complete here.** | |
| M7 | App | Login (local accounts, any OIDC provider, TOTP), first-run setup, SMTP email, admin screens, Docker image, compose and Helm. Moved from M4: notification channels and who gets notified, settings panels in the UI registry, loading plugin UI modules from the server. | |
| M8 | Templates | Vacation, equipment and staffing template packs with sample data and end-to-end tests. | |
| M9 | AI | BYOK providers, AI workspace setup, natural-language booking, the MCP server. | |

## Placement decisions

- **The shared-resource model is in M1's data model.** Resources belong to the tenant, each workspace arranges its own
  tree, and each booking type declares what it blocks. The conflict check works across workspaces from the start.
  Adding this later would mean reshaping tables.
- **Other workspaces' bookings show as busy blocks only, from M1 on.** M1 never exposes their details. M3 adds
  permission-based access to the details (done: M3 part B shows those the user may view in detail, the rest as load).
- **A minimal plugin system is in M1:** pluggy hooks and entry points, with one hook for booking rules that the
  built-in capacity check itself uses. It keeps "plugins from day one" without building hooks before a plugin needs
  them.
- **i18n starts in M1:** ICU message files and stable error codes from the first commit, so messages such as the
  snap-back explanation can be translated.
