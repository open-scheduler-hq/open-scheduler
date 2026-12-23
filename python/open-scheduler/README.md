# open-scheduler

**Open Scheduler, the library**: an embeddable, generic scheduling engine with a mountable REST API, from [Open
Scheduler](https://github.com/open-scheduler-hq/open-scheduler), the open-source scheduling platform for people and
things.

- **Resources and bookings, configured, not coded.** Resource types and booking types with their own fields, a resource
  tree, capacity (exclusive, shared or partial), approvals, quotas with carry-over, working hours, public holidays,
  series, and time zones.
- **A REST API you mount** next to your own routes: an ASGI app for FastAPI, Starlette, Django (ASGI) or Flask (through
  an adapter). Every query is filtered by tenant; your app says who the user is and what they may do through hooks.
- **Or call it without HTTP**: the rules engine is plain Python, on SQLAlchemy 2 with its own tables and migrations, so
  it lives in your app's SQLite or PostgreSQL database.
- **Events, live updates and signed webhooks**, calendar feeds (ICS), CSV exports, templates and a plugin system.
- **Service mode** for backends in any language: `open-scheduler serve` with JWT/JWKS sign-in, also as a container
  image.

The packages are on PyPI from 0.1.0 on; before that, install from a checkout of the repository (`pip install -e
"path/to/open-scheduler/python/open-scheduler"`). Python 3.11 or newer, with SQLite or PostgreSQL 15 or newer (the
`postgres` extra). The extras `jwt` and `server` are for service mode, `secrets` for sealed secrets.

Read [Getting started](https://github.com/open-scheduler-hq/open-scheduler/blob/main/docs/getting-started.md) for
mounting the API, the rules, the elements and the engine; the UI comes as the npm packages `@open-scheduler/elements`
and `@open-scheduler/react`.

MIT licensed.
