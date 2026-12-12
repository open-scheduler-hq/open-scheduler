# Open Scheduler

**One timeline for people and things.** An open-source, self-hostable scheduling platform you can configure for
vacation planning, equipment booking, project staffing and more, or embed in your own product as a library.

> **Status: the v1 roadmap is done; not yet released.** The first release, 0.1.0, is being prepared (see the
> [changelog](CHANGELOG.md)). Nothing is on PyPI or npm yet, but everything runs from a checkout:
> see [Getting started](docs/getting-started.md) to try the demo, build it into your own app (FastAPI, Django or Flask),
> use it from React, or run it as a service for a backend in any language (the Spring Boot example shows how).
> The library v1 (M1–M6) is complete, and so is the app built on it: accounts, sign-in (passwords, any OIDC provider,
> a second factor), email, its web app and admin screens, in one container, with Docker Compose or Helm (see
> [Self-hosting](docs/self-hosting.md)). So are the three templates, vacation and absence, equipment booking and
> project staffing, offered right after setup with sample data (see [Templates](docs/templates.md)). So is the optional
> AI, with your own key: setting a workspace up from a description, booking from a sentence, and an MCP server through
> which a person's assistant reads their schedule and proposes bookings they save themselves (see [AI](docs/ai.md)).
> Star or watch the repo to follow along. The technical design is in [`CLAUDE.md`](./CLAUDE.md) and the plan in the [roadmap](docs/roadmap.md).

## Quick start

With Docker and Docker Compose 2.24 or later, from a checkout:

```sh
cd deploy/compose
docker compose up -d --build
docker compose logs app        # "… open http://localhost:8080/setup and enter the setup code …"
```

Open `http://localhost:8080/setup`, enter the setup code from the log, and make the first admin and the organization;
then start with the sample workspaces, or skip them. [Self-hosting](docs/self-hosting.md) covers PostgreSQL, email, a
proxy with https, Kubernetes, backups and upgrades.

## What it is

- **Generic and configurable.** Define resource types (people, devices, rooms, …) with their own fields, and booking
  types with rules: approvals, quotas, capacity, availability. Start from a template, or describe your use case and let
  AI set it up.
- **Library first.** A Python engine and API you can embed in FastAPI, Django or Flask, a headless service for any other
  backend (Java/Spring Boot, .NET, Node, …), and TypeScript UI components (web components + React: a timeline, a
  calendar, a list and a booking form, in light and dark, on phones too) built on
  [Bryntum Scheduler Community](https://github.com/bryntum/bryntum) (MIT).
- **Self-host anywhere.** One container, SQLite by default or PostgreSQL in production, no cloud lock-in.
- **Bring your own AI key, optional.** OpenAI, Anthropic, or a local model via any OpenAI-compatible endpoint
  (e.g. Ollama), plus an MCP server ([what is sent and kept](docs/ai.md)).

**First templates:** vacation & absence planning · equipment booking · project staffing.

## Our promises

1. **The core is and stays MIT.** No relicensing.
2. **Features never move from free to paid.**
3. **Your own AI key is never metered or charged.**
4. **Telemetry is off by default.** If it's ever added, it will be opt-in and anonymous.

## Security

Please report vulnerabilities privately, as [SECURITY.md](SECURITY.md) describes.

## License

[MIT](./LICENSE). The web app and `@open-scheduler/elements` bundle third-party code, Bryntum Community among it:
see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
