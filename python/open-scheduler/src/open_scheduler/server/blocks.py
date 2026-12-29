"""The engine's building blocks (M7 spec §3.4), public for an app that builds its own server on the library, as the
engine does in `app.py`: a body limit, a public URL, CORS that answers listed origins only, compressed reads,
`/readyz`'s probe, routes that answer GET and HEAD, and a lifespan that runs a scheduler's worker. They need
Starlette, not uvicorn."""

import asyncio
import contextlib
import logging
from collections.abc import AsyncGenerator, Awaitable, Callable, Sequence
from typing import Final, NamedTuple
from urllib.parse import unquote, urlsplit

import anyio
import anyio.to_thread
from starlette.datastructures import Headers
from starlette.middleware import Middleware
from starlette.middleware.cors import CORSMiddleware
from starlette.middleware.gzip import GZipMiddleware
from starlette.requests import Request
from starlette.responses import Response
from starlette.routing import BaseRoute
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from ..api.problems import problem_response
from ..errors import RequestTooLarge
from ..plugins import Plugins
from ..service import Scheduler
from ..storage import Database
from .database import Histories, MigrationHistory, readiness

__all__ = [
    "CORS_EXPOSED",
    "CORS_HEADERS",
    "CORS_METHODS",
    "BodyLimit",
    "CompressedReads",
    "GetOnlyRoute",
    "PublicUrl",
    "ReadinessProbe",
    "StrictCors",
    "cors_middleware",
    "worker_lifespan",
]

_log = logging.getLogger(__name__)

_ALLOW: Final = "GET, HEAD"
_GZIP_LEVEL: Final = 4  # of 9: nearly as small for JSON, for a fraction of the processor time
CORS_METHODS: Final = ("GET", "POST", "PUT", "PATCH", "DELETE")
CORS_HEADERS: Final = ("Authorization", "Content-Type", "If-Match", "Last-Event-ID")  # spec §3.4, the stream's included
CORS_EXPOSED: Final = ("ETag", "Content-Disposition", "WWW-Authenticate", "Retry-After", "Location")


# --- routes that answer GET and HEAD, and /readyz ------------------------------------


class GetOnlyRoute:
    """A route's endpoint as an ASGI app (`Route(path, GetOnlyRoute(endpoint))`), so that every method reaches it (a
    function route would take GET only, and a mount after it would answer other methods 404): GET and HEAD are
    answered, others 405 as a problem with `Allow: GET, HEAD`."""

    def __init__(self, endpoint: Callable[[Request], Awaitable[Response]]) -> None:
        self.endpoint = endpoint

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        request = Request(scope, receive)
        if request.method in ("GET", "HEAD"):
            response = await self.endpoint(request)
        else:
            detail = f"{request.method} isn't allowed here: use GET"
            response = problem_response(405, "method_not_allowed", detail, headers={"Allow": _ALLOW})
        await response(scope, receive, send)


class ReadinessProbe:
    """`/readyz`'s check (`await probe()`: None when ready, else why not), in a thread and one at a time: a probe that
    arrives while one runs gets its answer, so a database that doesn't answer can't pile up threads. The histories,
    the core's, `plugins`' and the `extra` ones (an app's own), are read from disk at the first probe."""

    def __init__(self, database: Database, plugins: Plugins, extra: Sequence[MigrationHistory] = ()) -> None:
        self._database = database
        self._migrations = plugins
        self._extra = tuple(extra)
        self._histories: Histories | None = None
        self._running: asyncio.Task[str | None] | None = None

    def _check(self) -> str | None:
        try:
            if self._histories is None:
                self._histories = Histories(self._migrations, self._extra)
            return readiness(self._database, self._migrations, self._histories)
        except Exception as error:  # the probe answers 503, and says why without the error's text
            _log.warning("the readiness check failed", exc_info=True)
            return f"the readiness check failed ({type(error).__name__})"

    async def __call__(self) -> str | None:
        loop = asyncio.get_running_loop()
        running = self._running
        if running is None or running.done() or running.get_loop() is not loop:
            running = loop.create_task(anyio.to_thread.run_sync(self._check))
            self._running = running
        return await asyncio.shield(running)  # a probe that goes away leaves the check to finish for the next one


# --- CORS, the body limit and the public URL (spec §3.4; decisions 5, 6) ------------------------------------------


class CompressedReads:
    """GZip for the answers to GET that are 1 KB and more, when the client takes it: a year of a large workspace is
    many megabytes of JSON, a small fraction of that compressed. The event stream is left as it is, so each event
    still arrives at once, and so are pictures, which are compressed already. So are the answers to writes: theirs are
    small, and they show the whole secrets (a new webhook's, a feed's address), which a compressed length could give
    away."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    @property
    def routes(self) -> list[BaseRoute]:
        """The app's own: a mount finds a route by its name through them (`url_for`, for a feed's address)."""
        return getattr(self.app, "routes", [])

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["method"] != "GET":
            await self.app(scope, receive, send)
            return

        async def answer(scope: Scope, receive: Receive, compressed: Send) -> None:
            chosen = compressed

            async def choose(message: Message) -> None:
                nonlocal chosen
                if message["type"] == "http.response.start":
                    kind = Headers(raw=message.get("headers", [])).get("content-type", "")
                    # Around GZip, not through it: before Starlette 1.8 it held the stream's headers until an event.
                    if kind.startswith(("text/event-stream", "image/")):
                        chosen = send
                await chosen(message)

            await self.app(scope, receive, choose)

        await GZipMiddleware(answer, minimum_size=1024, compresslevel=_GZIP_LEVEL)(scope, receive, send)


class StrictCors(CORSMiddleware):
    """Starlette's CORS, but an origin that isn't listed gets no CORS header at all (spec §3.4): Starlette's adds
    `Access-Control-Expose-Headers` to every answer to a request with an `Origin`."""

    async def send(self, message: Message, send: Send, request_headers: Headers) -> None:
        origin = request_headers.get("Origin")
        if origin is not None and (self.allow_all_origins or self.is_allowed_origin(origin=origin)):
            await super().send(message, send, request_headers)
            return
        if message["type"] == "http.response.start" and origin is not None:
            message.setdefault("headers", [])
            message["headers"] = [*message["headers"], (b"vary", b"Origin")]
        await send(message)


def cors_middleware(origins: Sequence[str], extra_headers: Sequence[str] = ()) -> Middleware:
    """`StrictCors` for `origins`, as the engine sets it up (spec §3.4): its methods, the request headers it reads
    plus `extra_headers`, the answer headers a browser may read, preflights cached ten minutes. Put it before
    `BodyLimit`, so that a 413 carries the CORS headers too."""
    return Middleware(
        StrictCors,
        allow_origins=list(origins),
        allow_methods=CORS_METHODS,
        allow_headers=(*CORS_HEADERS, *extra_headers),
        expose_headers=CORS_EXPOSED,
        max_age=600,
    )


def _declared_length(scope: Scope) -> int | None:
    """The request's `Content-Length`, or None when it has none or none that is a number (an HTTP server refuses such
    a request; the body is counted as it arrives anyway)."""
    for name, value in scope["headers"]:
        if name == b"content-length":
            return int(value) if value.isdigit() else None
    return None


class BodyOverride(NamedTuple):
    """Another limit for the requests `applies` picks, answered with its own problem `code`."""

    applies: Callable[[Scope], bool]
    limit: int
    code: str = "request.too_large"


def _files_upload(scope: Scope) -> bool:
    path: str = scope.get("path", "").rstrip("/")
    return scope.get("method") == "POST" and path.endswith("/v1/files") and "/plugins/" not in path


def files_limit(limit: int) -> BodyOverride:
    """`POST …/v1/files`'s own limit, `create_app(max_file_bytes=…)` (M8 spec §6.1); never a plugin's route."""
    return BodyOverride(_files_upload, limit, "files.too_large")


def _plugin_route(name: str, method: str, path: str) -> Callable[[Scope], bool]:
    suffix = f"/v1/plugins/{name}{path}".rstrip("/")

    def applies(scope: Scope) -> bool:
        return scope.get("method") == method and str(scope.get("path", "")).rstrip("/").endswith(suffix)

    return applies


def plugin_limits(scheduler: Scheduler) -> list[BodyOverride]:
    """The active plugins' own body limits (`PluginRoutes.body_limits`, M10 spec §3.13), for `BodyLimit`'s
    `overrides`: each replaces the general limit on its method and route, wherever the API is mounted."""
    return [
        BodyOverride(_plugin_route(name, method, path), limit)
        for name, method, path, limit in scheduler.plugins.body_limits()
    ]


class BodyLimit:
    """At most `limit` bytes of body: a `Content-Length` over it answers 413 before the app
    runs; a body that streams past it makes `receive` raise `RequestTooLarge`, and whatever answer the app then
    starts (FastAPI's 400 for a body it couldn't read, a problem, an exception) is replaced by the 413. Nothing is
    buffered. The first of `overrides` that applies to a request replaces the limit for it (`files_limit`)."""

    def __init__(self, app: ASGIApp, limit: int, overrides: Sequence[BodyOverride] = ()) -> None:
        self.app = app
        self.limit = limit
        self.overrides = tuple(overrides)

    def _too_large(self, limit: int, code: str) -> Response:
        error = RequestTooLarge(limit, code=code)
        # The rest of the body isn't read: the connection can't carry another request.
        return problem_response(error.status, error.code, error.detail, error.params, headers={"Connection": "close"})

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        chosen = next((o for o in self.overrides if o.applies(scope)), None)
        limit, code = (chosen.limit, chosen.code) if chosen else (self.limit, "request.too_large")
        declared = _declared_length(scope)
        if declared is not None and declared > limit:
            await self._too_large(limit, code)(scope, receive, send)
            return
        received = 0
        tripped = False
        started = False

        async def limited() -> Message:
            nonlocal received, tripped
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > limit:
                    tripped = True
                    raise RequestTooLarge(limit, code=code)
            return message

        async def guarded(message: Message) -> None:
            nonlocal started
            if tripped and not started:
                return  # the app's answer to a body it couldn't read: replaced below
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, limited, guarded)
        except Exception:
            if started or not tripped:
                raise
        if tripped and not started:
            await self._too_large(limit, code)(scope, receive, send)


class PublicUrl:
    """Every request as if it came to `url`: its scheme, server, `Host` and `root_path`, from
    which Starlette builds absolute URLs (a feed's `url`). Put it first, so that everything after sees it. A proxy may
    keep the URL's path in the request or strip it: a stripped one is put back, so that the path holds the root path,
    as ASGI has it."""

    def __init__(self, app: ASGIApp, url: str) -> None:
        self.app = app
        parts = urlsplit(url)
        hostname = parts.hostname or ""
        host = f"[{hostname}]" if ":" in hostname else hostname.encode("idna").decode("ascii")
        default = 443 if parts.scheme == "https" else 80
        self.secure = parts.scheme == "https"
        self.host = (host if parts.port is None else f"{host}:{parts.port}").encode("ascii")
        self.server = (hostname, parts.port or default)
        self.raw_root = parts.path.rstrip("/").encode("ascii")
        self.root = unquote(parts.path.rstrip("/"))

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] in ("http", "websocket"):
            scope = dict(scope)
            if scope["type"] == "http":
                scope["scheme"] = "https" if self.secure else "http"
            else:
                scope["scheme"] = "wss" if self.secure else "ws"
            scope["server"] = self.server
            scope["headers"] = [*((k, v) for k, v in scope["headers"] if k != b"host"), (b"host", self.host)]
            path: str = scope["path"]
            if self.root and not (path == self.root or path.startswith(self.root + "/")):
                scope["path"] = self.root + path
                raw: bytes | None = scope.get("raw_path")
                if raw is not None:
                    scope["raw_path"] = self.raw_root + raw
            scope["root_path"] = self.root
        await self.app(scope, receive, send)


# --- the worker ---------------------------------------------------------------------------------------------------


@contextlib.asynccontextmanager
async def worker_lifespan(scheduler: Scheduler, *, run_jobs: bool = True) -> AsyncGenerator[None]:
    """An app's lifespan around `scheduler`: its worker runs while the app does (`run_jobs`), and at the end its
    streams end and the worker stops, waiting up to 30 seconds for its jobs in a thread (one of its own: requests that
    the stop cut off may still have all the others). An app with more to do at start and stop enters it inside its own
    lifespan."""
    if run_jobs:
        scheduler.start_worker()
    try:
        yield
    finally:
        scheduler.hub.close()
        if run_jobs:
            await anyio.to_thread.run_sync(scheduler.stop_worker, limiter=anyio.CapacityLimiter(1))
