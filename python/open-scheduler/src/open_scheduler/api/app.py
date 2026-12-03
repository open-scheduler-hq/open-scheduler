"""The mountable REST API (spec §5): an ASGI app that hosts mount under a path.

    from fastapi import FastAPI
    from open_scheduler.api import create_app

    host = FastAPI()
    host.mount("/scheduler", create_app("postgresql+psycopg://…", MyHooks()))
    # → /scheduler/v1/workspaces, /scheduler/v1/bookings, …

Run the migrations first (`open_scheduler.storage.migrate`). Every route asks `hooks.get_current_user` (no user →
401) and `hooks.get_tenant_id`, then `hooks.authorize` for each action (spec §4.7).
"""

import json
from collections.abc import Callable, Sequence
from datetime import datetime, timedelta
from typing import Any

from fastapi import APIRouter, FastAPI
from fastapi.openapi.utils import get_openapi
from sqlalchemy import Engine

from .. import __version__
from ..hooks import AllowAll, Hooks
from ..service import Scheduler
from ..service.events import DEFAULT_RETENTION
from ..storage import Database
from .problems import Problem, install_problem_handlers
from .routes.bookings import bookings
from .routes.calendars import calendars
from .routes.catalogue import resource_types, resources, workspaces
from .routes.events import events
from .routes.quotas import quota_allowances, quota_grants, quotas
from .routes.roles import role_assignments, roles
from .routes.series import series
from .routes.workspace_parts import blocked_periods, booking_types, nodes, timeline
from .routing import STATE_KEY

__all__ = ["create_app", "openapi_document", "render_openapi"]

API_PREFIX = "/v1"


def create_app(
    db: Database | Engine | str,
    hooks: Hooks,
    *,
    plugins: Sequence[object] = (),
    load_entry_points: bool = True,
    clock: Callable[[], datetime] | None = None,
    event_retention: timedelta = DEFAULT_RETENTION,
) -> FastAPI:
    """Build the API for one database. `plugins` adds plugin objects in code; `load_entry_points=False` turns off
    the discovery of installed plugins; `clock` returns the current time as an aware datetime (default: the system
    clock), for tests and demos that need a fixed "now"; `event_retention`, how long `Scheduler.prune_events()` keeps
    events (at least an hour; M3 spec §5.4)."""
    if not isinstance(hooks, Hooks):  # pyright: ignore[reportUnnecessaryIsInstance] - untyped hosts
        raise TypeError("hooks must implement get_tenant_id, get_current_user and authorize")
    scheduler = Scheduler(
        db, hooks, plugins=plugins, load_entry_points=load_entry_points, clock=clock, event_retention=event_retention
    )
    # No /docs, /redoc or /openapi.json: the pages load scripts from a CDN, and the host decides what it serves.
    # The document itself is `app.openapi()`, and `openapi.json` in every release.
    app = FastAPI(
        title="Open Scheduler",
        version=__version__,
        summary="Resources, workspaces and bookings with capacity rules.",
        generate_unique_id_function=lambda route: route.name,
        openapi_url=None,
        docs_url=None,
        redoc_url=None,
    )
    setattr(app.state, STATE_KEY, scheduler)
    install_problem_handlers(app)

    v1 = APIRouter(prefix=API_PREFIX)
    routers = (
        workspaces,
        resource_types,
        resources,
        calendars,
        nodes,
        booking_types,
        blocked_periods,
        bookings,
        series,
        timeline,
        quotas,
        quota_grants,
        quota_allowances,
        roles,
        role_assignments,
        events,
    )
    for router in routers:
        v1.include_router(router)
    app.include_router(v1)

    def openapi() -> dict[str, Any]:
        if app.openapi_schema is None:
            schema = get_openapi(
                title=app.title,
                version=app.version,
                summary=app.summary,
                routes=app.routes,
                tags=app.openapi_tags,
            )
            # Validation mode: `errors` and `conflicts` are optional, as in the responses (only sent when they apply).
            problem = Problem.model_json_schema(ref_template="#/components/schemas/{model}", mode="validation")
            nested: dict[str, Any] = problem.pop("$defs", {})
            components: dict[str, Any] = schema.setdefault("components", {}).setdefault("schemas", {})
            components.update({**nested, "Problem": problem})
            app.openapi_schema = dict(sorted(schema.items()))
        return app.openapi_schema

    app.openapi = openapi
    return app


def openapi_document() -> dict[str, Any]:
    """The OpenAPI document, built without a real database or hooks (for the CLI and the drift test)."""
    return create_app("sqlite://", AllowAll(), load_entry_points=False).openapi()


def render_openapi() -> str:
    """`openapi.json` as committed at the repository root (spec §5.7)."""
    return json.dumps(openapi_document(), indent=2, ensure_ascii=False) + "\n"
