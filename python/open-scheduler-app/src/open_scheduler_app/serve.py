"""`open-scheduler app serve` and `open-scheduler app worker` (M7 spec §4.8).

`serve` runs the start sequence (the database migrated or checked, the secret key loaded or made, the setup code
logged while setup isn't done), then the app under uvicorn until SIGTERM or Ctrl+C, as the engine's `serve`: proxy
headers from `FORWARDED_ALLOW_IPS`, no `Server` header, streams closed first at a stop, then up to 30 seconds for the
requests and the worker's jobs. `worker` runs the jobs with the app's hooks, and the housekeeping, for deployments
whose web processes run with `RUN_JOBS=false`."""

import contextlib
import logging
import socket
import sys
from typing import TYPE_CHECKING, Final

import uvicorn
from starlette.applications import Starlette

from open_scheduler.plugins import PluginError
from open_scheduler.server import DatabaseNotReady
from open_scheduler.server.serve import GRACE_S, KEEP_ALIVE_S, STOPPED_EARLY, STOPPED_READY, clean_up
from open_scheduler.stopping import stops_ignored, stops_raise

from . import __version__
from .app import create_app
from .errors import StartError
from .housekeeping import Housekeeper, housekeeping
from .settings import AppSettings
from .start import finish_start, missing_database, start
from .state import AppState, app_state

if TYPE_CHECKING:
    from open_scheduler.service.stream import Hub

__all__ = ["serve", "worker"]

_log: Final = logging.getLogger("open_scheduler_app")
_FORMAT: Final = "%(asctime)s %(levelname)s %(name)s: %(message)s"


def _error(message: str) -> None:
    print(f"error: {message}", file=sys.stderr, flush=True)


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
    """Run the app until stopped; the exit code: 0 after a stop, 1 when it can't start (the reason on stderr) or a stop
    left work unfinished. For a process that ends then: after a stop, SIGTERM and SIGINT do nothing any more."""
    logging.basicConfig(level=settings.engine.log_level.upper(), format=_FORMAT)
    state: AppState | None = None
    server: uvicorn.Server | None = None
    ready = False
    try:
        with stops_raise(once=True):  # uvicorn takes the stops while it runs, and raises them again at its end
            built = _built(settings)
            if built is None:
                return 1
            state = built.state
            server = _server(settings, built.app, state.scheduler.hub)
            for warning in start(state, migrate=settings.engine.migrate):
                _log.warning("%s", warning)
            ready = True
            _announce(state)
            server.run()
    except DatabaseNotReady as error:
        _error(error.reason)
        return 1
    except StartError as error:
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


def _server(settings: AppSettings, app: Starlette, hub: "Hub") -> uvicorn.Server:
    engine = settings.engine

    class Server(uvicorn.Server):
        async def shutdown(self, sockets: list[socket.socket] | None = None) -> None:
            hub.close()  # the streams end now, before uvicorn waits for connections to close
            await super().shutdown(sockets)

    return Server(
        uvicorn.Config(
            app,
            host=engine.host,
            port=engine.port,
            log_level=engine.log_level,
            access_log=engine.access_log,
            proxy_headers=True,
            forwarded_allow_ips=list(engine.forwarded_allow_ips),
            lifespan="on",
            timeout_keep_alive=KEEP_ALIVE_S,
            timeout_graceful_shutdown=GRACE_S,
            server_header=False,
        )
    )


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
            with stops_raise():
                print("worker started", flush=True)  # from here on a stop is graceful
                state.scheduler.run_worker(drain=GRACE_S)
        except KeyboardInterrupt:
            pass  # it came before the worker's loop, which catches it, or again while that waited for its jobs
        print("worker stopped", flush=True)
        return 1 if state.scheduler.worker_left_jobs else 0  # its log names them
    finally:
        if keeper is not None:
            with contextlib.suppress(KeyboardInterrupt), stops_raise():  # another stop ends the wait for its round
                keeper.stop()
        with stops_ignored():
            state.scheduler.hub.close()
            state.database.engine.dispose()
