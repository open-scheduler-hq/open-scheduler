"""`open-scheduler serve` (M6 spec §3.1): the engine under uvicorn until Ctrl+C or SIGTERM. Needs the `server` extra.

At the start it builds the app (`checked_server`), migrates the database or checks it, and says what it serves. At a
stop the hub closes first, so open streams end at once with `restart` (`closing`) and their clients reconnect to
another engine; then uvicorn waits up to 30 seconds for the other requests, and the lifespan stops the worker, up to
30 seconds for its jobs (decision 7); a second Ctrl+C while requests run ends both waits. What still runs then ends
with the process. Both signals end with exit code 0, or with 1 when the work wasn't finished: the database not yet
migrated, or jobs still running, which the log names."""

import asyncio
import contextlib
import logging
import signal
import socket
import sys
from collections.abc import Sequence
from types import FrameType
from typing import TYPE_CHECKING, Final

from .. import __version__
from ..hooks import Hooks
from ..secrets import SecretError, check_fingerprint
from ..stopping import stops_ignored, stops_raise
from .app import HooksFactory, ServerState, checked_server, server_state
from .database import DatabaseNotReady, prepare_database
from .settings import EngineSettings, masked_url

if TYPE_CHECKING:
    import uvicorn
    from starlette.applications import Starlette

    from ..identity import JwtSettings, KeyRing
    from ..service import Scheduler

__all__ = ["GRACE_S", "KEEP_ALIVE_S", "STOPPED_EARLY", "STOPPED_READY", "clean_up", "serve", "uvicorn_server"]

_log = logging.getLogger("open_scheduler.server")

GRACE_S: Final = 30  # for the requests still running at a stop, then for the worker's jobs
# How long a quiet connection stays open: longer than Caddy, the proxy the guide shows, keeps its own (2 minutes). A
# proxy that sends a request just as the server hangs up answers it with 502; some load balancers wait longer still.
KEEP_ALIVE_S: Final = 130
# For what a stop cut off to end by itself, before the process ends without it.
_CUT_OFF_S: Final = 0.5
_FORMAT: Final = "%(asctime)s %(levelname)s %(name)s: %(message)s"
STOPPED_EARLY: Final = "stopped before the database was ready: no migration is half applied, and the next start goes on"
STOPPED_READY: Final = "stopped before serving: the database is ready, and the next start goes on"
_KEYS: Final = {
    "pem": "public keys",
    "secret": "a shared secret",
    "custom": "the host's key ring",
    "discovery": "keys from the issuer's discovery document",
}


class _NotCutOff(logging.Filter):
    """uvicorn logs each request that a stop cuts off as an error with its traceback, beside the line that counts
    them."""

    def filter(self, record: logging.LogRecord) -> bool:
        return not (record.exc_info and isinstance(record.exc_info[1], asyncio.CancelledError))


_NOT_CUT_OFF: Final = _NotCutOff()


def _error(message: str) -> None:
    print(f"error: {message}", file=sys.stderr, flush=True)


def clean_up(scheduler: "Scheduler") -> None:
    """The lifespan's work, when uvicorn stopped before running it, and the database's connections. Another stop ends
    the wait for the worker's jobs, which its log then names."""
    scheduler.hub.close()
    with contextlib.suppress(KeyboardInterrupt), stops_raise():
        scheduler.stop_worker(GRACE_S)
    with stops_ignored():
        scheduler.db.engine.dispose()


def _tokens(jwt: "JwtSettings") -> str:
    source = jwt.key_source
    keys = f"keys from {masked_url(jwt.jwks_url)}" if source == "jwks" and jwt.jwks_url else _KEYS.get(source, source)
    fixed = jwt.fixed_tenant
    tenant = f"one tenant ({fixed})" if fixed is not None else f"the tenant from the claim {jwt.tenant_claim}"
    return f"issuer {jwt.issuer}; {keys}; {tenant}"


def _announce(settings: EngineSettings, state: ServerState, own_hooks: bool) -> None:
    """What the engine serves (spec §3.1): never the database URL, nor a secret."""
    host = f"[{settings.host}]" if ":" in settings.host else settings.host
    where = f"http://{host}:{settings.port}{'' if settings.public_url else settings.root_path}"
    public = f", public URL {settings.public_url}" if settings.public_url else ""
    _log.info("open-scheduler %s serving on %s%s", __version__, where, public)
    _log.info("database: %s (%s)", state.database.dialect_name, "migrated" if settings.migrate else "checked")
    _log.info("tokens: %s", "the host's hooks" if own_hooks or settings.jwt is None else _tokens(settings.jwt))
    names = state.scheduler.plugins.names
    _log.info("plugins: %s", ", ".join(names) if names else "none")
    _log.info("jobs: %s", "in this process" if settings.run_jobs else "left to a worker (RUN_JOBS=false)")


def serve(
    settings: EngineSettings,
    *,
    hooks: Hooks | HooksFactory | None = None,
    keys: "KeyRing | None" = None,
    plugins: Sequence[object] = (),
) -> int:
    """Run the engine for `settings` until stopped; the exit code: 0 after a stop, 1 when it can't start (each problem
    printed to stderr) or a stop left work unfinished. `hooks`, `keys` and `plugins` as for `create_server`. For a
    process that ends then: after a stop, SIGTERM and SIGINT do nothing any more."""
    try:
        import uvicorn
    except ImportError:
        _error("serve needs uvicorn: pip install 'open-scheduler[server]'")
        return 1
    logging.basicConfig(level=settings.log_level.upper(), format=_FORMAT)
    state: ServerState | None = None
    server: uvicorn.Server | None = None
    ready = False
    try:
        with stops_raise(once=True):  # uvicorn takes the stops while it runs, and they are raised again at its end
            app, problems = checked_server(settings, hooks=hooks, keys=keys, plugins=plugins)
            if app is None:
                for problem in problems:
                    _error(problem)
                return 1
            state = server_state(app)
            # With a public URL, that URL's middleware sets the root path.
            root_path = "" if settings.public_url else settings.root_path
            server = uvicorn_server(settings, app, state.scheduler, root_path=root_path)
            prepare_database(state.database, state.migrations, migrate=settings.migrate)
            if state.scheduler.secrets is not None:
                warning = check_fingerprint(state.database, state.scheduler.secrets)
                if warning is not None:
                    _log.warning("%s", warning)
            ready = True
            _announce(settings, state, own_hooks=hooks is not None)
            server.run()
    except DatabaseNotReady as error:
        _error(error.reason)
        return 1
    except SecretError as error:
        _error(str(error))
        return 1
    except KeyboardInterrupt:
        if server is None or not server.started:
            _error(STOPPED_READY if ready else STOPPED_EARLY)
            return 1
    except SystemExit as stopped:  # uvicorn exits when it can't listen, having logged why
        return stopped.code if isinstance(stopped.code, int) else 1
    finally:
        if state is not None:
            clean_up(state.scheduler)
    if state is None or not server.started:
        return 1
    return 1 if state.scheduler.worker_left_jobs else 0  # its log names them


def uvicorn_server(
    settings: EngineSettings, app: "Starlette", scheduler: "Scheduler", *, root_path: str = ""
) -> "uvicorn.Server":
    """uvicorn serving `scheduler`'s `app` as the settings say. Its `run` is for the main thread, in `stops_raise`."""
    import uvicorn
    from uvicorn.lifespan.on import LifespanOn

    class Server(uvicorn.Server):
        own_loop = False  # whether `run` made the loop, for a process that ends with it: a host's own goes on
        gave_up = False  # whether the loop was stopped with something left in it

        def run(self, sockets: list[socket.socket] | None = None) -> None:
            """uvicorn takes the stops only once its loop runs. One that comes while it makes that loop would leave it
            half made, with a warning of Python's: it counts as one that comes right after."""
            stops: list[int] = []

            def stop(signum: int, frame: FrameType | None) -> None:
                stops.append(signum)
                self.handle_exit(signum, frame)

            before = {signum: signal.signal(signum, stop) for signum in (signal.SIGTERM, signal.SIGINT)}
            self.own_loop = True
            try:
                super().run(sockets)
            except RuntimeError:  # asyncio's, for a loop that is stopped
                if not self.gave_up:
                    raise
            finally:
                logging.getLogger("uvicorn.error").removeFilter(_NOT_CUT_OFF)
                for signum, handler in before.items():
                    signal.signal(signum, handler)
            if stops:
                signal.raise_signal(stops[0])  # as uvicorn does with those it took: it gives them to `stop` here

        def give_up(self) -> None:
            """asyncio cancels what is left in the loop and waits until it has ended. From 4.17 on anyio lets nothing
            end before its thread does, and a request's thread may wait for good."""
            self.gave_up = True
            asyncio.get_running_loop().stop()

        async def hang_up(self) -> None:
            """At a second Ctrl+C uvicorn waits no longer, but asyncio does, from Python 3.12 on: until each connection
            is closed."""
            while not self.force_exit:
                await asyncio.sleep(0.1)
            for connection in list(self.server_state.connections):
                connection.transport.abort()

        async def shutdown(self, sockets: list[socket.socket] | None = None) -> None:
            if self.own_loop:  # `run` takes it away again
                logging.getLogger("uvicorn.error").addFilter(_NOT_CUT_OFF)
            scheduler.hub.close()  # the streams end now, before uvicorn waits for connections to close
            hanging_up = asyncio.create_task(self.hang_up())
            await super().shutdown(sockets)
            hanging_up.cancel()
            if isinstance(self.lifespan, LifespanOn) and not self.lifespan.shutdown_event.is_set():
                # After a second Ctrl+C uvicorn leaves out the app's own end, and would then break it off.
                if left := len(self.server_state.tasks):
                    _log.warning("stopped without waiting: %d %s cut off", left, "request" if left == 1 else "requests")
                scheduler.stop_worker(0)  # nor for its jobs, which the log names
                await self.lifespan.shutdown()
            if self.own_loop:
                asyncio.get_running_loop().call_later(_CUT_OFF_S, self.give_up)

    return Server(
        uvicorn.Config(
            app,
            host=settings.host,
            port=settings.port,
            log_level=settings.log_level,
            access_log=settings.access_log,
            proxy_headers=True,
            forwarded_allow_ips=list(settings.forwarded_allow_ips),
            root_path=root_path,
            lifespan="on",
            timeout_keep_alive=KEEP_ALIVE_S,
            timeout_graceful_shutdown=GRACE_S,
            server_header=False,
        )
    )
