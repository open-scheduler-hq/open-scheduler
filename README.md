<div align="center">

<img src="docs/images/logo.svg" width="72" alt="">

# Open Scheduler

**One timeline for people and things.**

Plan leave, book equipment and rooms, and staff projects in one self-hosted app,<br>
or embed the same scheduling engine in your own product.

[![License: MIT](https://img.shields.io/badge/license-MIT-2563eb)](LICENSE)
[![Python 3.11+](https://img.shields.io/badge/python-3.11%2B-2563eb)](docs/getting-started.md#install)
[![Release](https://img.shields.io/github/v/release/open-scheduler-hq/open-scheduler?color=2563eb)](CHANGELOG.md)
[![CI](https://github.com/open-scheduler-hq/open-scheduler/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/open-scheduler-hq/open-scheduler/actions/workflows/ci.yml)

[Quick start](#quick-start) · [Four products](#four-products) · [Embed it](#build-it-into-your-product) · [Self-hosting](docs/self-hosting.md) · [Documentation](#documentation)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/products/planning-schedule-dark.png">
  <img src="docs/images/products/planning-schedule-light.png" alt="Resource planning's Schedule: people and open roles by team, their projects as bars, and each day's utilization, red where someone is planned over 100%">
</picture>

Most teams keep leave in one tool, equipment in another and project plans in a spreadsheet, and none of them knows
about the others. In Open Scheduler they share one timeline: approve someone's vacation, and it shows on their row in
the project plan, with their capacity that week already reduced.

## Why Open Scheduler

- **Ready on day one.** Four products with their own pages and roles: Leave, Equipment & rooms, Resource planning
  and Gantt plans. Add the ones you need; a separate sample organization shows all four with data.
- **Rules that hold.** Capacity, approvals, quotas and opening hours are checked on the server, also when two people
  book the last slot at the same moment.
- **Yours to run.** One container, SQLite or PostgreSQL, no cloud account and no telemetry.
- **Yours to build on.** A Python library, a REST API, web components and React: the app is built on the same pieces.
- **Private by default.** People without access to a workspace see only busy or free from it, never the reason, and
  colleagues see sick leave as "Away".
- **MIT licensed**, and it stays that way: see [our promises](#our-promises).

## Quick start

> [!NOTE]
> **0.2.0 is the latest release.** It's complete enough to use; before 1.0, a minor version may still change APIs
> ([changelog](CHANGELOG.md)). Each release publishes the packages to PyPI and npm, and the images and the Helm chart
> to GHCR.

You need Docker with Compose 2.24 or later:

```sh
git clone --branch v0.2.0 https://github.com/open-scheduler-hq/open-scheduler.git
cd open-scheduler/deploy/compose
docker compose up -d --build
docker compose logs app | grep "setup code"    # the address and your one-time setup code
```

Open <http://localhost:8080/setup>, enter the setup code and create your admin account. Then set up your organization:
where it is, the products it uses (each asks a few questions) and its people. "Try it with sample data" makes a
separate organization with all four products to look around in. [Self-hosting](docs/self-hosting.md) covers
PostgreSQL, email, HTTPS behind a proxy, Kubernetes, backups and upgrades.

Port 8080 taken? Start it with `APP_PORT=8090 docker compose up -d --build` (or set `APP_PORT` in `.env`) and open
port 8090 instead.

**Without Docker** you need Python 3.11 or later. `pip install open-scheduler-app`, then `open-scheduler app serve`: it
serves the same app on <http://localhost:8080>, logs the setup code and keeps its data in the folder `data`
([more about it](docs/self-hosting.md#installing-with-pip)).

## Four products

Add the ones your organization needs, at setup or later. Leave and Resource planning share one list of people and
locations, so approved leave shows on the project plan and lowers that person's capacity. Each product's guide is
written for the admins who set it up.

<table>
  <tr>
    <td width="50%"><img src="docs/images/products/leave-team-calendar.png" alt="Leave's team calendar: who is off today and next week, and everyone's leave by team on a month's timeline"></td>
    <td width="50%"><img src="docs/images/products/equipment-find.png" alt="Equipment &amp; rooms' Find &amp; book: a search, a time, a site and the categories, and a card for each item free then"></td>
  </tr>
  <tr>
    <td valign="top"><strong><a href="docs/products/leave.md">Leave</a>.</strong> Requests approved by the manager, then HR, with stand-ins while a manager is away; allowances per location with carry-over and pro-rating; half days; public holidays by country and region; a warning when too many of a team are away; sick leave that colleagues see only as "Away".</td>
    <td valign="top"><strong><a href="docs/products/equipment.md">Equipment &amp; rooms</a>.</strong> Find what is free and book it; approval by the person responsible for an item; items only qualified people may book; loans by the piece ("3 of 5 free"), checked out and returned at the desk, with overdue notices; meeting rooms on a calendar or a timeline; a QR code for each item.</td>
  </tr>
</table>

**[Resource planning](docs/products/planning.md)**, pictured at the top: people and open roles by team, allocations
in hours a day, projects with clients and hour budgets, swapping a person into an open role, and utilization by
person, team and job role, red above 100%.

**[Gantt plans](docs/products/gantt.md)**: project plans with tasks and groups, four types of links with lag,
milestones, deadlines, progress and the critical path, planned forward from a start or back from a last day. Each plan
can have fields, statuses, words and saved views of its own; start one from a template, or paste it from a spreadsheet.
Undo, and colleagues' changes as they happen.

Under the products is a general scheduling engine. Its workspaces and screens stay available under Advanced, and
developers can start from its [templates](docs/developers/templates.md) or
[write a product](docs/developers/products.md) of their own.

## Features

| | |
|---|---|
| **Scheduling** | Exclusive, shared and partial capacity in one model · recurring bookings · time zones · working hours, holidays and blocked periods · your own resource types, booking types and fields |
| **Views** | Timeline, calendar and list · drag, resize and draw bookings · grouping, filters and utilization · live updates · light and dark · phones and touch · English and German |
| **People and access** | A shared list of people and locations, with CSV import · roles per product and workspace · local accounts, any OpenID Connect provider and two-factor sign-in · invitations · strictly separated organizations |
| **Connections** | REST API with an OpenAPI description · signed webhooks · calendar feeds (ICS) · CSV export · email over SMTP · plugins in Python and TypeScript |
| **Running it** | Docker Compose or Helm, or without Docker · SQLite or PostgreSQL · local disk or S3-compatible storage · no Redis, no message broker |

### AI, if you want it

AI is off until an admin adds a key, and everything works without it. Use OpenAI, Anthropic, or any OpenAI-compatible
endpoint, such as a local model in Ollama.

- **Book from a sentence,** on My leave and on Find & book: "I'm off Dec 23 to Jan 2" becomes a leave request for you
  to check and send.
- **Set up a workspace from a description,** under Advanced, and review it before anything is created.
- **Connect your assistant over [MCP](docs/ai.md#connecting-an-assistant-mcp):** it reads the schedule with your
  permissions and proposes bookings.

The AI only suggests; a person always confirms. [What is sent and kept](docs/ai.md#what-is-sent-and-kept) is documented.

## Build it into your product

| You have | Use | Start here |
|---|---|---|
| A Python backend | The library, mounted in FastAPI, Django or Flask with your own login | [Guide](docs/getting-started.md#1-mount-the-api-in-your-app) · [FastAPI](examples/fastapi) · [Django](examples/django) · [Flask](examples/flask) |
| A backend in another language | The headless engine in a container, with your identity provider's tokens | [Guide](docs/getting-started.md#18-service-mode-tokens-from-your-identity-provider) · [Spring Boot](examples/spring-boot) |
| A web frontend | Web components or React components | [Guide](docs/getting-started.md#16-the-elements) · [React](examples/react) · [plain HTML](examples/plain-html) |

`pip install open-scheduler`, [create the tables](docs/getting-started.md#create-the-tables), then mount the API in
your app. Three hooks connect it to your login:

<!-- The embedding example: python/open-scheduler/tests/test_docs.py runs it and calls it. -->
```python
# main.py. To run it: pip install uvicorn itsdangerous, then SESSION_SECRET=<a long random string> uvicorn main:app
import os

from fastapi import FastAPI, Request
from starlette.middleware.sessions import SessionMiddleware
from open_scheduler.api import create_app
from open_scheduler.hooks import AuthCheck, User


class MyHooks:
    def get_tenant_id(self, request: Request) -> str:
        return "default"

    def get_current_user(self, request: Request) -> User | None:
        user_id = request.session.get("user_id")  # set by your login
        return User(id=user_id) if user_id else None  # None: the API answers 401

    def authorize(self, check: AuthCheck) -> bool:
        return check.action != "tenant.admin" or check.user.id == "alice"


app = FastAPI()
app.add_middleware(SessionMiddleware, secret_key=os.environ["SESSION_SECRET"])  # your login's session
app.mount("/scheduler", create_app("sqlite:///scheduler.db", MyHooks()))
```

Then put the timeline on a page. The npm package `@open-scheduler/elements` holds a standalone bundle,
`dist/standalone/os-elements.js`; serve that file from your app, here as `/static/os-elements.js`:

```html
<script type="module" src="/static/os-elements.js"></script>

<os-timeline api-base="/scheduler" workspace="WORKSPACE-ID" view="week"></os-timeline>
```

To see it running first, run `just setup` in a checkout, then `just demo`, and open <http://127.0.0.1:8000>
([what you need](docs/getting-started.md#try-the-demo-first)).

## Documentation

| | |
|---|---|
| [Getting started](docs/getting-started.md) | Embed the library: hooks, rules, permissions, events, plugins and UI |
| [Self-hosting](docs/self-hosting.md) | Run the app: Docker, Helm, sign-in, email, storage and upgrades |
| [Leave](docs/products/leave.md), [Equipment & rooms](docs/products/equipment.md), [Resource planning](docs/products/planning.md), [Gantt plans](docs/products/gantt.md) | The four products, for the admins who set them up: roles, pages, settings and everyday use |
| [Templates](docs/developers/templates.md) and [product plugins](docs/developers/products.md) | For developers: the templates under the products, and writing your own |
| [The web app's look](docs/developers/web-app.md) | For contributors: its theme, its shared parts, and what checks them |
| [AI](docs/ai.md) | Providers, workspace setup, booking from a sentence, MCP, and privacy |
| [API reference](openapi.json) | The library's REST API as OpenAPI |
| [Design](CLAUDE.md) and [roadmap](docs/roadmap.md) | How it's built, and what each milestone added |
| [Changelog](CHANGELOG.md) | What each release contains |

## Our promises

1. **The core is and stays MIT.** No relicensing.
2. **Features never move from free to paid.**
3. **Your own AI key is never metered or charged.**
4. **Telemetry is off by default.** If it's ever added, it will be opt-in and anonymous.

## Contributing

Bug reports, ideas and pull requests are welcome. `just setup` installs everything, and `just lint` and `just test`
check a change; [CONTRIBUTING.md](CONTRIBUTING.md) says how to set up, what a change needs and how to sign off your
commits. Please report vulnerabilities privately, as [SECURITY.md](SECURITY.md) describes. Maintainers publish a
version as [docs/developers/releasing.md](docs/developers/releasing.md) describes.

If Open Scheduler looks useful to you, a star helps other people find it.

## License

[MIT](LICENSE). The timeline, calendar and list are built on
[Bryntum's Community components](https://github.com/bryntum/bryntum), also MIT. Third-party code in the web app and in
`@open-scheduler/elements` is listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
