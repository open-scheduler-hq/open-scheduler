<div align="center">

<img src="docs/images/logo.svg" width="72" alt="">

# Open Scheduler

**One timeline for people and things.**

Plan vacations, book equipment and staff projects in one self-hosted app,<br>
or embed the same scheduling engine in your own product.

[![License: MIT](https://img.shields.io/badge/license-MIT-2563eb)](LICENSE)
[![Python 3.11+](https://img.shields.io/badge/python-3.11%2B-2563eb)](docs/getting-started.md#install)
[![Status: preparing 0.1.0](https://img.shields.io/badge/status-preparing%200.1.0-f59e0b)](CHANGELOG.md)

[Quick start](#quick-start) · [Templates](docs/developers/templates.md) · [Embed it](#build-it-into-your-product) · [Self-hosting](docs/self-hosting.md) · [Documentation](#documentation)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/staffing-dark.png">
  <img src="docs/images/staffing-light.png" alt="The project staffing timeline: people by team, their projects and leave as bars, and each day's utilization, red where someone is booked at 125%">
</picture>

Most teams keep leave in one tool, equipment in another and project plans in a spreadsheet, and none of them knows
about the others. In Open Scheduler they share one timeline: approve someone's vacation, and it shows on their row in
the project plan, with their capacity that week already reduced.

## Why Open Scheduler

- **Ready on day one.** Three templates with sample data: vacation and absence, equipment booking, project staffing.
- **Rules that hold.** Capacity, approvals, quotas and opening hours are checked on the server, also when two people
  book the last slot at the same moment.
- **Yours to run.** One container, SQLite or PostgreSQL, no cloud account and no telemetry.
- **Yours to build on.** A Python library, a REST API, web components and React: the app is built on the same pieces.
- **Private by default.** People without access to a workspace see only busy or free from it, never the reason, and
  colleagues see sick leave as "Away".
- **MIT licensed**, and it stays that way: see [our promises](#our-promises).

## Quick start

> [!NOTE]
> **Open Scheduler isn't released yet.** Everything described here is built, and 0.1.0 is being prepared. Until
> then there are no packages on PyPI or npm and no published images, so it runs from a checkout, and APIs may still
> change.

You need Docker with Compose 2.24 or later, and a checkout of this repository:

```sh
cd deploy/compose
docker compose up -d --build
docker compose logs app        # prints the address and your one-time setup code
```

Open <http://localhost:8080/setup>, enter the setup code, create your admin account, and start with the sample
workspaces. [Self-hosting](docs/self-hosting.md) covers PostgreSQL, email, HTTPS behind a proxy, Kubernetes, backups and
upgrades.

## Start from a template

<table>
  <tr>
    <td width="50%"><img src="docs/images/vacation.png" alt="The vacation timeline: approved leave, training and sick leave by person, with a blocked period at the turn of the year"></td>
    <td width="50%"><img src="docs/images/equipment.png" alt="The equipment timeline: instruments and laptops by site, with loans, maintenance and the pieces left each day"></td>
  </tr>
  <tr>
    <td valign="top"><strong>Vacation and absence.</strong> Requests with two-stage approval and substitutes, allowances with carry-over and pro-rating, half days, public holidays by country and region, and a warning when too many of a team are away.</td>
    <td valign="top"><strong>Equipment booking.</strong> Instruments only qualified people may book, loans by the piece ("3 of 5 left"), opening hours, maintenance, check-out and return, overdue notices, and a QR code for each item.</td>
  </tr>
</table>

**Project staffing**, pictured at the top, adds allocations in hours a day, tentative bookings, hour budgets per project
and utilization by person and team. A template is only a starting point: change its fields, rules and rows, or
[write your own](docs/developers/templates.md#write-your-own-pack).

## Features

| | |
|---|---|
| **Scheduling** | Exclusive, shared and partial capacity in one model · recurring bookings · time zones · working hours, holidays and blocked periods · your own resource types, booking types and fields |
| **Views** | Timeline, calendar and list · drag, resize and draw bookings · grouping, filters and utilization · live updates · light and dark · phones and touch · English and German |
| **People and access** | Roles per workspace · local accounts, any OpenID Connect provider and two-factor sign-in · invitations · strictly separated organizations |
| **Connections** | REST API with an OpenAPI description · signed webhooks · calendar feeds (ICS) · CSV export · email over SMTP · plugins in Python and TypeScript |
| **Running it** | Docker Compose or Helm, or without Docker · SQLite or PostgreSQL · local disk or S3-compatible storage · no Redis, no message broker |

### AI, if you want it

AI is off until an admin adds a key, and everything works without it. Use OpenAI, Anthropic, or any OpenAI-compatible
endpoint, such as a local model in Ollama.

- **Set up a workspace from a description,** and review it before anything is created.
- **Book from a sentence:** "I'm off Dec 23 to Jan 2" becomes a booking for you to check and save.
- **Connect your assistant over [MCP](docs/ai.md#connecting-an-assistant-mcp):** it reads the schedule with your
  permissions and proposes bookings.

The AI only suggests; a person always confirms. [What is sent and kept](docs/ai.md#what-is-sent-and-kept) is documented.

## Build it into your product

| You have | Use | Start here |
|---|---|---|
| A Python backend | The library, mounted in FastAPI, Django or Flask with your own login | [Guide](docs/getting-started.md#1-mount-the-api-in-your-app) · [FastAPI](examples/fastapi) · [Django](examples/django) · [Flask](examples/flask) |
| A backend in another language | The headless engine in a container, with your identity provider's tokens | [Guide](docs/getting-started.md#18-service-mode-tokens-from-your-identity-provider) · [Spring Boot](examples/spring-boot) |
| A web frontend | Web components or React components | [Guide](docs/getting-started.md#16-the-elements) · [React](examples/react) · [plain HTML](examples/plain-html) |

[Create the tables](docs/getting-started.md#create-the-tables), then mount the API in your app. Three hooks connect it
to your login:

```python
from fastapi import FastAPI, Request
from open_scheduler.api import create_app
from open_scheduler.hooks import AuthCheck, User


class MyHooks:
    def get_tenant_id(self, request: Request) -> str:
        return "default"

    def get_current_user(self, request: Request) -> User | None:
        user_id = request.session.get("user_id")  # set by your login, e.g. with SessionMiddleware
        return User(id=user_id) if user_id else None

    def authorize(self, check: AuthCheck) -> bool:
        return check.action != "tenant.admin" or check.user.id == "alice"


app = FastAPI()
app.mount("/scheduler", create_app("sqlite:///scheduler.db", MyHooks()))
```

Then put the timeline on a page:

```html
<script type="module" src="/static/os-elements.js"></script>

<os-timeline api-base="/scheduler" workspace="WORKSPACE-ID" view="week"></os-timeline>
```

To see it running first, run `just setup`, then `just demo`, and open <http://127.0.0.1:8000>
([what you need](docs/getting-started.md#try-the-demo-first)).

## Documentation

| | |
|---|---|
| [Getting started](docs/getting-started.md) | Embed the library: hooks, rules, permissions, events, plugins and UI |
| [Self-hosting](docs/self-hosting.md) | Run the app: Docker, Helm, sign-in, email, storage and upgrades |
| [Templates](docs/developers/templates.md) | The three templates, their settings, and writing your own |
| [AI](docs/ai.md) | Providers, workspace setup, booking from a sentence, MCP, and privacy |
| [API reference](openapi.json) | The library's REST API as OpenAPI |
| [Design](CLAUDE.md) and [roadmap](docs/roadmap.md) | How it's built, and what each milestone added |
| [Changelog](CHANGELOG.md) | What 0.1.0 contains |

## Our promises

1. **The core is and stays MIT.** No relicensing.
2. **Features never move from free to paid.**
3. **Your own AI key is never metered or charged.**
4. **Telemetry is off by default.** If it's ever added, it will be opt-in and anonymous.

## Contributing

Bug reports, ideas and pull requests are welcome. `just setup` installs everything, and `just lint` and `just test`
check a change; [Working on Open Scheduler](docs/getting-started.md#working-on-open-scheduler) lists the rest. Please
report vulnerabilities privately, as [SECURITY.md](SECURITY.md) describes.

If Open Scheduler looks useful to you, a star helps other people find it.

## License

[MIT](LICENSE). The timeline, calendar and list are built on
[Bryntum's Community components](https://github.com/bryntum/bryntum), also MIT. Third-party code in the web app and in
`@open-scheduler/elements` is listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
