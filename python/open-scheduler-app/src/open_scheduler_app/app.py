"""The app (M7 spec §4): the library's API under `/api/v1` with `AppHooks`, the app's own under
`/api/app/v1`, `/healthz` and `/readyz`, and every other path the built web app (`web.static`), behind the response
headers, the body limit, the readiness gate and `Identify`. Building it opens nothing: `open-scheduler app serve` runs
the start sequence first (`start.start`), and under another ASGI server the lifespan finishes it once the database
is ready.

    from open_scheduler_app import create_app, read_app_settings

    settings, warnings = read_app_settings(os.environ)
    app = create_app(settings)
"""

import contextlib
import functools
import logging
import ssl
import time
from collections.abc import AsyncGenerator, Callable, Sequence
from pathlib import Path
from typing import Final

import anyio
import anyio.to_thread
from fastapi import FastAPI
from fastapi.routing import iter_route_contexts
from starlette.applications import Starlette
from starlette.middleware import Middleware
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import BaseRoute, Mount, Route, compile_path
from starlette.types import ASGIApp, Receive, Scope, Send

from open_scheduler.api import create_app as create_library_app
from open_scheduler.api import scheduler_of
from open_scheduler.api.plugin_routes import PublicRoute
from open_scheduler.api.problems import problem_response
from open_scheduler.identity import default_fetch
from open_scheduler.server import (
    BodyLimit,
    CompressedReads,
    GetOnlyRoute,
    PublicUrl,
    ReadinessProbe,
    cors_middleware,
    files_limit,
    plugin_limits,
)

from .ai import attach_ai
from .api import create_app_api
from .clock import SYSTEM_CLOCK, Clock
from .errors import CODES
from .hooks import AppHooks
from .housekeeping import Housekeeper
from .mail.plugin import EmailPlugin
from .oidc.fetch import Fetch
from .outbox import JobOutbox, Outbox
from .paths import ASKED_AT
from .products import log_left_out
from .second_factor import tell_locked
from .settings import AppSettings
from .start import ensure_started, finish_start, load_plugins, migrate_app, migrations
from .state import STATE_KEY, AppState, app_state
from .storage import APP_HISTORY, open_database
from .throttle import Throttle
from .web import WEB_DIST, Identify, SecurityHeaders, web_app

__all__ = ["app_state", "create_app", "migrate_app"]

_log: Final = logging.getLogger("open_scheduler_app")
LIBRARY_DOCUMENT: Final = "/api/v1/openapi.json"
_NOT_READY: Final = ("the database doesn't answer", "the database isn't up to date", "the readiness check failed")


def _coarse(reason: str) -> str:
    """`/readyz`'s reason for anyone who asks, without signing in: the kind of wait, never which histories, revisions
    or plugins (the log has them)."""
    return next((said for said in _NOT_READY if reason.startswith(said)), "the app hasn't started")


def _needs_organization(api: FastAPI) -> Callable[[str], bool]:
    """Which paths act in an organization: the library's API but its public routes (plugins' public ones, their UI
    modules) and its document."""
    public = [
        compile_path(context.path)[0]
        for context in iter_route_contexts(api.routes)
        if isinstance(context.original_route, PublicRoute) and context.path
    ]

    def needs(path: str) -> bool:
        if not path.startswith("/api/v1/") or path == LIBRARY_DOCUMENT:
            return False
        inner = path.removeprefix("/api")
        return not any(regex.match(inner) for regex in public)

    return needs


class _AskedAt:
    """Notes the scheme and `Host` a request came with (`paths.ASKED_AT`), before the public address replaces them."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http":
            host = next((value for name, value in scope["headers"] if name == b"host"), b"")
            scope = {**scope, ASKED_AT: (scope.get("scheme", "http"), host.decode("latin-1"))}
        await self.app(scope, receive, send)


class _Ready:
    """Answers 503 `app.not_ready` under `/api/` until the start finished (`start.ensure_started`): `Identify` and
    the routes read tables a database that isn't migrated doesn't have."""

    def __init__(self, app: ASGIApp, *, state: AppState, probe: ReadinessProbe) -> None:
        self.app = app
        self.state = state
        self.probe = probe

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        waiting = scope["type"] == "http" and scope["path"].startswith("/api/") and not self.state.ready
        if waiting and await ensure_started(self.state, self.probe) is not None:
            response = problem_response(503, "app.not_ready", CODES["app.not_ready"], headers={"Retry-After": "10"})
            await response(scope, receive, send)
            return
        await self.app(scope, receive, send)


def create_app(
    settings: AppSettings,
    *,
    clock: Clock | None = None,
    outbox: Outbox | None = None,
    plugins: Sequence[object] = (),
    tls: Callable[[], ssl.SSLContext] | None = None,
    fetch: Fetch | None = None,
    monotonic: Callable[[], float] | None = None,
    web_dist: Path | None = None,
) -> Starlette:
    """The app for `settings`. `clock`: the time, for tests and demos (the library's API gets it too); `outbox`:
    where emails go (default: sent through SMTP by the `email` plugin's job when it's set, else logged); `plugins`:
    plugin objects in code, besides the app's own (`email`), those the settings name and the installed ones; `tls`:
    the TLS context SMTP connections use (default: the system's CAs); `fetch`: how the app reaches identity providers
    (default: the library's `default_fetch`); `monotonic`: the clock that spaces their fetches; `web_dist`: the
    built web app to serve (default: the package's `web_dist`). Raises `ValueError`
    naming the setting for a plugin that won't load, and what the library's `create_app` raises."""
    clock = clock or SYSTEM_CLOCK
    engine = settings.engine
    email = EmailPlugin()
    given = [email, *plugins, *load_plugins(settings)]
    database = open_database(engine.database_url)
    try:
        hooks = AppHooks(database)
        api = create_library_app(
            database,
            hooks,
            plugins=given,
            disabled_plugins=engine.disabled_plugins,
            clock=clock.now,
            event_retention=engine.event_retention.delta,
            notice_retention=engine.notice_retention.delta,
            stream_max_age=engine.stream_max_age,
            run_jobs=False,  # the lifespan starts the worker, once the start finished
            webhooks_allow_private_networks=engine.webhooks_allow_private_networks,
            webhook_timeout=engine.webhook_timeout.delta,
            schedules=engine.schedules,
            locale=engine.locale,
            max_file_bytes=engine.files.max_file_bytes,  # the store itself is made at the start (`start._files`)
        )
        state = AppState(
            settings=settings,
            database=database,
            scheduler=scheduler_of(api),
            migrations=migrations(settings, plugins),
            throttle=Throttle(database, settings.throttle, clock),
            outbox=outbox or JobOutbox(),
            clock=clock,
            tls=tls or ssl.create_default_context,
            fetch=fetch or default_fetch,
            monotonic=monotonic or time.monotonic,
        )
    except BaseException:
        database.engine.dispose()
        raise
    email.attach(state)
    hooks.attach(state)
    state.throttle.on_second_factor_lockout(functools.partial(tell_locked, state))
    attach_ai(state)
    log_left_out(state)
    if isinstance(state.outbox, JobOutbox):
        state.outbox.attach(state)
    probe = ReadinessProbe(database, state.migrations, extra=[APP_HISTORY])

    async def healthz(request: Request) -> Response:
        return JSONResponse({"status": "ok"}, headers={"Cache-Control": "no-store"})

    told: str | None = None  # the reason `/readyz` last logged: a probe every few seconds logs a change once

    async def readyz(request: Request) -> Response:
        nonlocal told
        reason = await probe()
        if reason is None:
            reason = await ensure_started(state, probe)
        if reason is None:
            told = None
            return JSONResponse({"status": "ready"}, headers={"Cache-Control": "no-store"})
        if reason != told:
            told = reason
            _log.warning("/readyz answers 503: %s", reason)
        body = {"status": "not_ready", "reason": _coarse(reason)}
        return JSONResponse(body, status_code=503, headers={"Cache-Control": "no-store"})

    async def library_document(request: Request) -> Response:
        return JSONResponse(api.openapi())

    routes: list[BaseRoute] = [
        Route("/healthz", GetOnlyRoute(healthz)),
        Route("/readyz", GetOnlyRoute(readyz)),
        Route(LIBRARY_DOCUMENT, CompressedReads(GetOnlyRoute(library_document))),
        Mount("/api/app", app=create_app_api(state)),  # not compressed: its answers hold sessions' secrets
        Mount("/api", app=CompressedReads(api)),
        Route("/{path:path}", web_app(web_dist or WEB_DIST)),  # last: every other path is the web app's
    ]
    middleware: list[Middleware] = [Middleware(_AskedAt)]
    if engine.public_url is not None:  # first, so that everything after sees the public address
        middleware.append(Middleware(PublicUrl, url=engine.public_url))
    middleware.append(Middleware(SecurityHeaders, https=settings.https))
    if engine.cors_origins:  # never with credentials: cookies don't cross origins (spec §5.2)
        middleware.append(cors_middleware(engine.cors_origins))
    middleware += [
        Middleware(
            BodyLimit,
            limit=engine.max_body_bytes,
            overrides=[files_limit(engine.files.max_file_bytes), *plugin_limits(scheduler_of(api))],
        ),
        Middleware(_Ready, state=state, probe=probe),
        Middleware(
            Identify,
            settings=settings,
            database=database,
            clock=clock,
            needs_organization=_needs_organization(api),
            scheduler=state.scheduler,
        ),
    ]

    @contextlib.asynccontextmanager
    async def lifespan(app: Starlette) -> AsyncGenerator[None]:
        try:
            reason = await anyio.to_thread.run_sync(finish_start, state)  # a key that doesn't fit stops the start
            if reason is not None:
                state.started.refused = reason
                _log.warning("the app waits for its database (%s): run `open-scheduler app migrate`", reason)
            state.started.serving = True
            run_jobs = engine.run_jobs
            if run_jobs and state.ready:
                state.scheduler.start_worker()
            keeper = Housekeeper(state)
            keeper.start()
            try:
                yield
            finally:
                keeper.stop()
                state.started.serving = False
                state.scheduler.hub.close()
                if run_jobs:
                    # In a thread of its own: requests that the stop cut off may still have all the others.
                    await anyio.to_thread.run_sync(state.scheduler.stop_worker, limiter=anyio.CapacityLimiter(1))
        finally:
            database.engine.dispose()

    app = Starlette(routes=routes, middleware=middleware, lifespan=lifespan)
    setattr(app.state, STATE_KEY, state)
    return app
