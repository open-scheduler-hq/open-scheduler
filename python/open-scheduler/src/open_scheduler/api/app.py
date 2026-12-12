"""The mountable REST API (spec §5): an ASGI app that hosts mount under a path.

    from fastapi import FastAPI
    from open_scheduler.api import create_app

    host = FastAPI()
    host.mount("/scheduler", create_app("postgresql+psycopg://…", MyHooks()))
    # → /scheduler/v1/workspaces, /scheduler/v1/bookings, …

Run the migrations first (`open_scheduler.storage.migrate`). Every route asks `hooks.get_current_user` (no user →
401) and `hooks.get_tenant_id`, then `hooks.authorize` for each action (spec §4.7). Plugins' routes follow under
`/v1/plugins/<name>/` (M4 spec §3); their public ones ask no hook.
"""

import json
import logging
from collections.abc import Callable, Collection, Sequence
from datetime import datetime, timedelta
from typing import Any

from fastapi import APIRouter, FastAPI
from fastapi.openapi.utils import get_openapi
from sqlalchemy import Engine
from starlette.types import ASGIApp, Receive, Scope, Send

from .. import __version__
from ..files import FileStore
from ..hooks import AllowAll, BindScheduler, Hooks, UserDirectory, UserLookup
from ..secrets import MIN_KEY, SecretBox
from ..service import Scheduler
from ..service.delivery import DEFAULT_TIMEOUT
from ..service.events import DEFAULT_RETENTION
from ..service.files import DEFAULT_MAX_FILE_BYTES, MAX_FILE_BYTES
from ..service.notices import DEFAULT_NOTICE_RETENTION
from ..service.stream import DEFAULT_MAX_AGE
from ..storage import Database
from .plugin_routes import check_routes, include_plugin
from .problems import Problem, install_problem_handlers
from .routes.availability import availability
from .routes.bookings import bookings
from .routes.bridges import bridges as bridges_router
from .routes.calendars import calendars
from .routes.catalogue import resource_types, resources, workspaces
from .routes.events import events
from .routes.files import files as files_router
from .routes.holidays import holidays
from .routes.me import me
from .routes.notices import notices
from .routes.plugin_ui import plugin_ui
from .routes.plugins import plugins as plugins_router
from .routes.principals import principals
from .routes.quotas import quota_allowances, quota_grants, quotas
from .routes.roles import role_assignments, roles
from .routes.schedules import schedules as schedules_router
from .routes.series import series
from .routes.substitutes import approval_substitutes
from .routes.templates import templates
from .routes.users import users
from .routes.webhooks import webhooks
from .routes.workspace_parts import blocked_periods, booking_types, nodes, timeline, utilization
from .routing import STATE_KEY

_log = logging.getLogger("open_scheduler.api")

__all__ = ["create_app", "openapi_document", "render_openapi", "scheduler_of"]

API_PREFIX = "/v1"


def create_app(
    db: Database | Engine | str,
    hooks: Hooks,
    *,
    plugins: Sequence[object] = (),
    load_entry_points: bool = True,
    disabled_plugins: Collection[str] = (),
    clock: Callable[[], datetime] | None = None,
    event_retention: timedelta = DEFAULT_RETENTION,
    stream_max_age: timedelta = DEFAULT_MAX_AGE,
    run_jobs: bool = True,
    webhooks_allow_private_networks: bool = False,
    webhook_timeout: timedelta = DEFAULT_TIMEOUT,
    notice_retention: timedelta = DEFAULT_NOTICE_RETENTION,
    schedules: bool = True,
    locale: str = "en",
    files: FileStore | None = None,
    max_file_bytes: int = DEFAULT_MAX_FILE_BYTES,
    secret_key: bytes | None = None,
    secret_key_old: bytes | None = None,
) -> FastAPI:
    """Build the API for one database. `plugins` adds plugin objects in code; `load_entry_points=False` turns off
    the discovery of installed plugins; `disabled_plugins` names plugins to switch off, built-in ones included (M4 spec
    §2.3); `clock` returns the current time as an aware datetime (default: the system
    clock), for tests and demos that need a fixed "now"; `event_retention`, how long the worker keeps events (at
    least an hour; M3 spec §5.4); `stream_max_age`, how long a workspace's stream runs before the client loads the
    timeline again (§6.5).

    `run_jobs`: start the scheduler's worker at the first request (§7.2), since a mounted app gets no startup event;
    a host that runs jobs itself (`open-scheduler worker`, `Scheduler.run_worker`) passes False. `scheduler_of(app)`
    gives the scheduler, to start the worker at startup instead. `webhooks_allow_private_networks`, `webhook_timeout`
    and `notice_retention` are the scheduler's (`Scheduler`).

    Notices (M7 spec §2) need the hooks' `get_user`; without it, a warning says they're off. With it but without a
    `UserDirectory`, a warning says roles given to groups or everyone reach no one by notice.

    Hooks with `bind_scheduler` (`hooks.BindScheduler`) are bound to the scheduler here, once its plugins are loaded;
    what that raises, `create_app` raises (M6 spec §2.7).

    `files`: where pictures are kept (M8 spec §6.1: `LocalFiles`, `S3Files` or the host's own `FileStore`); without
    one, the files routes answer 501 and `image` fields are refused. `max_file_bytes`: the most `POST /v1/files` takes,
    1 byte to 20 MiB (`ValueError` otherwise); a host with a general body limit gives that route this one instead
    (`server.blocks.BodyLimit`'s `overrides`).

    `secret_key`: the host's key that seals stored secrets (M9 spec §2.5), at least 32 bytes; `secret_key_old`, the
    key it replaces, while rotating. They make the scheduler's `secrets` a `SecretBox` (which needs
    `open-scheduler[secrets]`; `SecretError` otherwise); a host with a store of its own sets `scheduler_of(app).secrets`
    instead. The host checks the key against the database once it is migrated (`secrets.check_fingerprint`)."""
    if secret_key_old is not None and secret_key is None:
        raise ValueError("secret_key_old is the key secret_key replaces: give secret_key too")
    if secret_key is not None and len(secret_key) < MIN_KEY:
        raise ValueError(f"secret_key must be at least {MIN_KEY} bytes")
    if not 1 <= max_file_bytes <= MAX_FILE_BYTES:
        raise ValueError(f"max_file_bytes must be 1 to {MAX_FILE_BYTES} bytes")
    if not isinstance(hooks, Hooks):  # pyright: ignore[reportUnnecessaryIsInstance] - untyped hosts
        raise TypeError("hooks must implement get_tenant_id, get_current_user and authorize")
    scheduler = Scheduler(
        db,
        hooks,
        plugins=plugins,
        load_entry_points=load_entry_points,
        disabled_plugins=disabled_plugins,
        clock=clock,
        event_retention=event_retention,
        stream_max_age=stream_max_age,
        webhooks_allow_private_networks=webhooks_allow_private_networks,
        webhook_timeout=webhook_timeout,
        notice_retention=notice_retention,
        schedules=schedules,
        locale=locale,
        files=files,
    )
    scheduler.max_file_bytes = max_file_bytes
    if secret_key is not None:
        scheduler.secrets = SecretBox(secret_key, secret_key_old)
    if scheduler.plugins.notice_kind_plugins:  # while a plugin makes notices: the notices plugin, or another
        _say_about_notices(hooks)
    if isinstance(hooks, BindScheduler):  # M6 spec §2.7: once the plugins are known, before serving
        hooks.bind_scheduler(scheduler)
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
    if run_jobs:
        app.add_middleware(_StartWorker, scheduler=scheduler)

    v1 = APIRouter(prefix=API_PREFIX)
    routers = (
        me,
        users,
        principals,
        workspaces,
        resource_types,
        resources,
        calendars,
        holidays,
        nodes,
        booking_types,
        blocked_periods,
        bookings,
        series,
        timeline,
        utilization,
        availability,
        quotas,
        quota_grants,
        quota_allowances,
        roles,
        role_assignments,
        approval_substitutes,
        events,
        webhooks,
        notices,
        files_router,
        plugins_router,  # `plugins` is the parameter
        plugin_ui,  # before the plugins' own routes: none can stand in for /plugins/<name>/ui.js
        templates,
        schedules_router,
        bridges_router,
    )
    for router in routers:
        v1.include_router(router)
    for name, routes in sorted(scheduler.plugins.routes.items()):  # after the core's, under /v1/plugins/<name>/
        check_routes(name, routes)
        include_plugin(v1, name, routes)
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
            _stream_schemas(schema)
            app.openapi_schema = dict(sorted(schema.items()))
        return app.openapi_schema

    app.openapi = openapi
    return app


def _say_about_notices(hooks: Hooks) -> None:
    """Warn at startup when notices can't work as a host may expect (M7 spec §2.4, §2.6)."""
    if not isinstance(hooks, UserLookup):
        _log.warning("notices are off: the hooks have no get_user, so no recipient can be checked (M7 spec §2.6)")
    elif not isinstance(hooks, UserDirectory):
        _log.warning(
            "the hooks have no UserDirectory (group_members, all_users): roles given to groups or to everyone reach "
            "no one by notice (M7 spec §2.4)"
        )


def scheduler_of(app: FastAPI) -> Scheduler:
    """The scheduler of an app `create_app` built. A host calls `scheduler_of(app).start_worker()` at its startup to
    run jobs right after a restart, `stop_worker()` at shutdown, or `run_due_jobs()`. Raises `ValueError` for another
    app."""
    scheduler = getattr(app.state, STATE_KEY, None)
    if not isinstance(scheduler, Scheduler):
        raise ValueError("this app wasn't built by create_app")
    return scheduler


class _StartWorker:
    """Starts the scheduler's worker at the app's first request or WebSocket (M3 spec §7.2): a mounted app gets no
    startup event. Later requests start nothing, also after the host stopped the worker."""

    def __init__(self, app: ASGIApp, scheduler: Scheduler) -> None:
        self.app = app
        self.scheduler = scheduler
        self.started = False

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if not self.started and scope["type"] in ("http", "websocket"):
            self.started = True
            self.scheduler.start_worker()
        await self.app(scope, receive, send)


def _stream_schemas(schema: dict[str, Any]) -> None:
    """A stream's messages carry a model (`LiveOps`, M3 spec §6.2): FastAPI documents every answer that isn't JSON as
    a string too, which no message would match."""
    for path in schema["paths"].values():
        for operation in path.values():
            for response in operation.get("responses", {}).values():
                stream = response.get("content", {}).get("text/event-stream")
                if stream is not None and "$ref" in stream.get("schema", {}):
                    stream["schema"] = {"$ref": stream["schema"]["$ref"]}


def openapi_document() -> dict[str, Any]:
    """The OpenAPI document, built without a real database or hooks (for the CLI and the drift test)."""
    return create_app("sqlite://", AllowAll(), load_entry_points=False).openapi()


def render_openapi() -> str:
    """`openapi.json` as committed at the repository root (spec §5.7)."""
    return json.dumps(openapi_document(), indent=2, ensure_ascii=False) + "\n"
