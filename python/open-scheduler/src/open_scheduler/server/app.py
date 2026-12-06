"""The engine's app (M6 spec §3): the library's API with the token hooks, `/healthz`, `/readyz` and `/openapi.json`,
CORS, a body limit and a public URL, and a lifespan that runs the worker and ends the streams. No uvicorn needed.

    from open_scheduler.server.app import create_server
    from open_scheduler.server.settings import read_settings

    app = create_server(read_settings(os.environ).settings)

`open-scheduler serve` runs it (`serve.py`). Under another ASGI server, the app honours every setting but `HOST`,
`PORT`, `ROOT_PATH` without a public URL, `FORWARDED_ALLOW_IPS`, `LOG_LEVEL` and `ACCESS_LOG`, which are uvicorn's, and
`MIGRATE`, which `serve` runs: a host runs `open-scheduler db upgrade` first, or calls `prepare_database`. Its streams
end at that server's own graceful timeout or at their `STREAM_MAX_AGE`, since only `serve` ends them before it waits for
connections to close."""

import contextlib
import logging
import os
from collections.abc import AsyncGenerator, Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Final

from fastapi import FastAPI
from starlette.applications import Starlette
from starlette.middleware import Middleware
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import BaseRoute, Mount, Route

from .. import env
from ..api import create_app, scheduler_of
from ..hooks import Hooks
from ..plugins import Plugins
from ..service import Scheduler
from ..storage import Database
from .blocks import BodyLimit, GetOnlyRoute, PublicUrl, ReadinessProbe, cors_middleware, worker_lifespan
from .database import prepare_database
from .settings import PREFIX, EngineSettings

if TYPE_CHECKING:
    from ..identity import KeyRing, RoleMap

__all__ = [
    "HooksFactory",
    "ServerState",
    "check_server",
    "checked_server",
    "create_server",
    "prepare_database",
    "server_state",
]

_log = logging.getLogger(__name__)

HooksFactory = Callable[[Database], Hooks]
"""Builds the host's hooks from the engine's database, so they may use `KnownUsers(database)`."""

_STATE: Final = "open_scheduler_server"
_ALLOW: Final = "GET, HEAD"
_METHODS: Final = ("GET", "POST", "PUT", "PATCH", "DELETE")
_HEADERS: Final = ("Authorization", "Content-Type", "If-Match", "Last-Event-ID")  # spec §3.4, the stream's included
_EXPOSED: Final = ("ETag", "Content-Disposition", "WWW-Authenticate", "Retry-After", "Location")
_IMAGE_UID: Final = 10001  # the user the image runs as (deploy/engine/Dockerfile)


@dataclass(frozen=True)
class ServerState:
    """What the engine is made of, for `serve` and tests: the API, its scheduler, the one database, and the plugins
    whose tables the engine migrates (every active one, without hooks: decision 4)."""

    settings: EngineSettings
    api: FastAPI
    scheduler: Scheduler
    database: Database
    migrations: Plugins


def server_state(app: Starlette) -> ServerState:
    """The state of an app `create_server` built."""
    found: object = getattr(app.state, _STATE, None)
    if not isinstance(found, ServerState):
        raise TypeError("not an app create_server built")
    return found


# --- building it --------------------------------------------------------------------------------------------------


def _loaded_plugins(settings: EngineSettings) -> list[object]:
    """The objects `OPEN_SCHEDULER_PLUGINS` names; a `ValueError` naming the variable for one that won't load."""
    loaded: list[object] = []
    for spec in settings.plugins:
        try:
            loaded.append(env.load_object(spec))
        except ValueError as error:
            raise ValueError(f"{PREFIX}PLUGINS: {error}") from None
    return loaded


def _hooks(
    settings: EngineSettings,
    database: Database,
    hooks: "Hooks | HooksFactory | None",
    keys: "KeyRing | None",
) -> "tuple[Hooks, RoleMap | None]":
    """The host's hooks, or `JwtHooks` from the settings with the role map and the users seen as configured; and the
    role map the engine built, if any."""
    if isinstance(hooks, Hooks):
        return hooks, None
    if hooks is not None:
        return hooks(database), None
    if settings.jwt is None:
        raise ValueError(
            "the settings were read for hooks of the host's own (read_settings(..., own_hooks=True)): pass them to "
            "create_server as hooks=..."
        )
    if settings.jwt.custom_keys and keys is None:
        raise ValueError(
            "the settings were read for a key ring of the host's own (read_settings(..., own_keys=True)): pass it to "
            "create_server as keys=..."
        )
    from ..identity import JwtHooks, KnownUsers, RoleMap  # needs the jwt extra, which names itself when it's missing

    roles = RoleMap(settings.role_map) if settings.role_map is not None else None
    users = KnownUsers(database, max_age=settings.known_user_max_age) if settings.known_users else None
    return JwtHooks(settings.jwt, roles=roles, users=users, keys=keys), roles


def create_server(
    settings: EngineSettings,
    *,
    hooks: "Hooks | HooksFactory | None" = None,
    keys: "KeyRing | None" = None,
    plugins: Sequence[object] = (),
) -> Starlette:
    """The engine's app for `settings` (M6 spec §3.3, §3.4). `hooks`: the host's, or a factory given the engine's
    database, instead of `JwtHooks` from the settings; `keys`: a key ring of the host's own, for settings read with
    `read_settings(environ, own_keys=True)`; `plugins`: plugin objects in code, besides those the settings name and the
    installed ones. It neither migrates nor connects: `serve` runs `prepare_database` first.

    Raises `ValueError` naming the setting for what can't work: a plugin that won't load, a role map whose preset or
    permission doesn't exist; and what `create_app` raises."""
    given = [*plugins, *_loaded_plugins(settings)]
    database = Database(settings.database_url)
    try:
        built, roles = _hooks(settings, database, hooks, keys)
        try:
            api = create_app(
                database,
                built,
                plugins=given,
                disabled_plugins=settings.disabled_plugins,
                event_retention=settings.event_retention.delta,
                notice_retention=settings.notice_retention.delta,
                stream_max_age=settings.stream_max_age,
                run_jobs=False,  # the lifespan starts the worker (decision 8)
                webhooks_allow_private_networks=settings.webhooks_allow_private_networks,
                webhook_timeout=settings.webhook_timeout.delta,
            )
        except ValueError as error:
            if roles is not None and not roles.bound:
                raise ValueError(f"{PREFIX}ROLE_MAP: {error}") from error
            raise
        migrations = Plugins(given, disabled=settings.disabled_plugins)
    except BaseException:
        database.engine.dispose()
        raise
    scheduler = scheduler_of(api)
    state = ServerState(settings, api, scheduler, database, migrations)
    probe = ReadinessProbe(database, migrations)

    async def healthz(request: Request) -> Response:
        return JSONResponse({"status": "ok"}, headers={"Cache-Control": "no-store"})

    async def readyz(request: Request) -> Response:
        reason = await probe()
        if reason is None:
            return JSONResponse({"status": "ready"}, headers={"Cache-Control": "no-store"})
        body = {"status": "not_ready", "reason": reason}
        return JSONResponse(body, status_code=503, headers={"Cache-Control": "no-store"})

    async def openapi(request: Request) -> Response:
        return JSONResponse(api.openapi())

    routes: list[BaseRoute] = [Route("/healthz", GetOnlyRoute(healthz)), Route("/readyz", GetOnlyRoute(readyz))]
    if settings.serve_openapi:
        routes.append(Route("/openapi.json", GetOnlyRoute(openapi)))
    routes.append(Mount("/", app=api))  # every other path is the API's, with its 404 problem

    middleware: list[Middleware] = []
    if settings.public_url is not None:  # first, so that everything after sees the public address
        middleware.append(Middleware(PublicUrl, url=settings.public_url))
    if settings.cors_origins:  # before the body limit, so that a 413 carries the CORS headers too
        middleware.append(cors_middleware(settings.cors_origins, settings.cors_headers))
    middleware.append(Middleware(BodyLimit, limit=settings.max_body_bytes))

    @contextlib.asynccontextmanager
    async def lifespan(app: Starlette) -> AsyncGenerator[None]:
        try:
            # The hub closes at the end; `serve` closed it already, before uvicorn waited for connections (decision 7).
            async with worker_lifespan(scheduler, run_jobs=settings.run_jobs):
                yield
        finally:
            database.engine.dispose()

    app = Starlette(routes=routes, middleware=middleware, lifespan=lifespan)
    setattr(app.state, _STATE, state)
    return app


# --- checking it (decision 18) ------------------------------------------------------------------------------------


def check_server(
    settings: EngineSettings,
    *,
    hooks: "Hooks | HooksFactory | None" = None,
    keys: "KeyRing | None" = None,
    plugins: Sequence[object] = (),
) -> list[str]:
    """What keeps the engine from starting with `settings`, each naming what to do; empty when it would start. It
    builds the app as the start does, without serving, migrating or connecting: the database URL's kind and driver, a
    SQLite file's directory, the plugins, the role map."""
    app, problems = checked_server(settings, hooks=hooks, keys=keys, plugins=plugins)
    if app is not None:
        server_state(app).database.engine.dispose()
    return problems


def checked_server(
    settings: EngineSettings,
    *,
    hooks: "Hooks | HooksFactory | None" = None,
    keys: "KeyRing | None" = None,
    plugins: Sequence[object] = (),
) -> tuple[Starlette | None, list[str]]:
    """The engine's app, or None and what keeps it from being built (`check_server`'s problems), as `serve` starts."""
    problems = _database_problems(settings.database_url)
    try:
        _loaded_plugins(settings)
    except ValueError as error:
        problems.append(str(error))
    if problems:
        return None, problems
    try:
        return create_server(settings, hooks=hooks, keys=keys, plugins=plugins), []
    except (ValueError, TypeError, ImportError) as error:  # a PluginError is a ValueError
        return None, [str(error)]


def _database_problems(url: str) -> list[str]:
    from sqlalchemy.engine import make_url
    from sqlalchemy.exc import ArgumentError, NoSuchModuleError

    name = env.DATABASE_URL
    try:
        parsed = make_url(url)
    except (ArgumentError, ValueError):
        return [f"{name}: this isn't a database URL (dialect+driver://user:password@host/db)"]
    backend = parsed.get_backend_name()
    if backend == "postgres":
        return [f"{name}: write postgresql+psycopg://…, not postgres://…, which SQLAlchemy doesn't know"]
    if backend not in ("postgresql", "sqlite"):
        return [
            f"{name}: {backend} isn't supported: use PostgreSQL (postgresql+psycopg://user:password@host/db) or "
            "SQLite (sqlite:////data/engine.db)"
        ]
    try:
        parsed.get_dialect().import_dbapi()
    except NoSuchModuleError:
        return [f"{name}: SQLAlchemy has no driver {parsed.drivername!r}: write postgresql+psycopg://… or sqlite:///…"]
    except ImportError:
        if parsed.get_driver_name() == "psycopg":  # postgresql://… too: SQLAlchemy 2.1's default driver
            return [
                f"{name}: PostgreSQL needs psycopg: pip install 'open-scheduler[postgres]', or build the engine's "
                "image with --build-arg EXTRAS=jwt,server,postgres"
            ]
        return [f"{name}: the driver {parsed.get_driver_name()!r} isn't installed"]
    if backend == "sqlite":
        return _sqlite_problems(name, parsed.database)
    return []


def _sqlite_problems(name: str, database: str | None) -> list[str]:
    if not database or database == ":memory:" or database.startswith("file:"):
        return []
    path = Path(database)
    directory = path.parent if str(path.parent) else Path(".")
    if not directory.is_dir():
        return [f"{name}: the directory {directory} doesn't exist: create it, or mount a volume there"]
    if not os.access(directory, os.W_OK | os.X_OK) or (path.exists() and not os.access(path, os.R_OK | os.W_OK)):
        uid = getattr(os, "getuid", lambda: "?")()
        return [
            f"{name}: {directory} isn't writable by this process (uid {uid}): SQLite writes its file and journal "
            f"there. The image runs the engine as uid {_IMAGE_UID}: give that user the volume (chown {_IMAGE_UID})"
        ]
    return []
