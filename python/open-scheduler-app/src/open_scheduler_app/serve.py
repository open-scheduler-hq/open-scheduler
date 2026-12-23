"""`open-scheduler app serve` and `open-scheduler app worker` (M7 spec §4.8).

`serve` runs the start sequence (the database migrated or checked, the secret key loaded or made, the setup code
logged while setup isn't done), then the app under uvicorn until SIGTERM or Ctrl+C, as the engine's `serve`: proxy
headers from `FORWARDED_ALLOW_IPS`, no `Server` header, streams closed first at a stop, then up to 30 seconds for the
requests and the worker's jobs. `worker` runs the jobs with the app's hooks, and the housekeeping, for deployments
whose web processes run with `RUN_JOBS=false`."""

import contextlib
import logging
import signal
import socket
import sys
import threading
from collections.abc import Generator
from typing import Final

from starlette.applications import Starlette

from open_scheduler.plugins import PluginError
from open_scheduler.server import DatabaseNotReady
from open_scheduler.server.serve import GRACE_S

from . import __version__
from .app import create_app
from .errors import StartError
from .housekeeping import Housekeeper, housekeeping
from .settings import AppSettings
from .start import finish_start, missing_database, start
from .state import AppState, app_state

__all__ = ["serve", "worker"]

_log: Final = logging.getLogger("open_scheduler_app")
_FORMAT: Final = "%(asctime)s %(levelname)s %(name)s: %(message)s"


def _error(message: str) -> None:
    print(f"error: {message}", file=sys.stderr, flush=True)


@contextlib.contextmanager
def _stops_raise() -> Generator[None]:
    """SIGTERM and SIGINT raise `KeyboardInterrupt` meanwhile, so a service manager's stop is graceful."""
    if threading.current_thread() is not threading.main_thread():
        yield
        return
    stops = (signal.SIGTERM, signal.SIGINT)
    previous = {stop: signal.signal(stop, signal.default_int_handler) for stop in stops}
    try:
        yield
    finally:
        for stop, handler in previous.items():
            signal.signal(stop, handler if handler is not None else signal.SIG_DFL)


def _announce(state: AppState) -> None:
    """What the app serves: never the database URL, nor a secret."""
    settings = state.settings
    engine = settings.engine
    host = f"[{engine.host}]" if ":" in engine.host else engine.host
    _log.info(
        "open-scheduler-app %s serving on http://%s:%s, public URL %s",
        __version__,
        host,
        engine.port,
        settings.public_url,
    )
    _log.info("data directory: %s", settings.data_dir)
    _log.info("database: %s (%s)", state.database.dialect_name, "migrated" if engine.migrate else "checked")
    names = state.scheduler.plugins.names
    _log.info("plugins: %s", ", ".join(names) if names else "none")
    _log.info("jobs: %s", "in this process" if engine.run_jobs else "left to `open-scheduler app worker`")


class _Built:
    def __init__(self, app: Starlette) -> None:
        self.app = app
        self.state = app_state(app)


def _built(settings: AppSettings) -> _Built | None:
    try:
        return _Built(create_app(settings))
    except (ValueError, PluginError) as error:  # a plugin that won't load, or whose settings are wrong
        _error(str(error))
        return None


def serve(settings: AppSettings) -> int:
    """Run the app until stopped; the exit code: 0 after a stop, 1 when it can't start (the reason on stderr)."""
    import uvicorn

    logging.basicConfig(level=settings.engine.log_level.upper(), format=_FORMAT)
    built = _built(settings)
    if built is None:
        return 1
    app, state = built.app, built.state
    engine = settings.engine
    try:
        try:
            with _stops_raise():
                for warning in start(state, migrate=engine.migrate):
                    _log.warning("%s", warning)
        except DatabaseNotReady as error:
            _error(error.reason)
            return 1
        except StartError as error:
            _error(str(error))
            return 1
        except KeyboardInterrupt:
            _error("stopped before the database was ready")
            return 1
        _announce(state)
        config = uvicorn.Config(
            app,
            host=engine.host,
            port=engine.port,
            log_level=engine.log_level,
            access_log=engine.access_log,
            proxy_headers=True,
            forwarded_allow_ips=list(engine.forwarded_allow_ips),
            lifespan="on",
            timeout_graceful_shutdown=GRACE_S,
            server_header=False,
        )
        hub = state.scheduler.hub

        class Server(uvicorn.Server):
            async def shutdown(self, sockets: list[socket.socket] | None = None) -> None:
                hub.close()  # the streams end now, before uvicorn waits for connections to close
                await super().shutdown(sockets)

        server = Server(config)
        try:
            with _stops_raise():  # uvicorn raises a signal it caught again once it has stopped
                server.run()
        except KeyboardInterrupt:
            pass
        except SystemExit as stopped:  # uvicorn exits when it can't listen, having logged why
            return stopped.code if isinstance(stopped.code, int) else 1
        return 0 if server.started else 1
    finally:
        state.scheduler.hub.close()  # the lifespan's work, when uvicorn stopped before running it
        state.scheduler.stop_worker(GRACE_S)
        state.database.engine.dispose()


def worker(settings: AppSettings) -> int:
    """Run the jobs (notices delivered through the app's hooks) and the housekeeping until stopped. It never makes a
    setup code: the serving process logs the one that works."""
    logging.basicConfig(level=settings.engine.log_level.upper(), format=_FORMAT)
    missing = missing_database(settings)
    if missing is not None:
        _error(missing)
        return 1
    built = _built(settings)
    if built is None:
        return 1
    state = built.state
    keeper: Housekeeper | None = None
    try:
        try:
            reason = finish_start(state, setup=False)
        except StartError as error:
            _error(str(error))
            return 1
        if reason is not None:
            _error(f"{reason}: run `open-scheduler app migrate`")
            return 1
        housekeeping(state)
        keeper = Housekeeper(state)
        keeper.start()
        try:
            with _stops_raise():
                print("worker started", flush=True)  # from here on a stop is graceful
                state.scheduler.run_worker(drain=GRACE_S)
        except KeyboardInterrupt:
            pass  # it came before the worker's loop, which catches it, or again while that waited for its jobs
        print("worker stopped", flush=True)
        return 0
    finally:
        if keeper is not None:
            keeper.stop()
        state.scheduler.hub.close()
        state.database.engine.dispose()
