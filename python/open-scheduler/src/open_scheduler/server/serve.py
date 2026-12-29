"""`open-scheduler serve` (M6 spec §3.1): the engine under uvicorn until Ctrl+C or SIGTERM. Needs the `server` extra.

At the start it builds the app (`checked_server`), migrates the database or checks it, and says what it serves. At a
stop the hub closes first, so open streams end at once with `restart` (`closing`) and their clients reconnect to another
engine; then uvicorn waits up to 30 seconds for the other requests, and the lifespan stops the worker, up to 30
seconds for its jobs (decision 7). Both signals end with exit code 0, or with 1 when the work wasn't finished: the
database not yet migrated, or jobs still running, which the log names."""

import contextlib
import logging
import socket
import sys
from collections.abc import Sequence
from typing import TYPE_CHECKING, Final

from .. import __version__
from ..hooks import Hooks
from ..secrets import SecretError, check_fingerprint
from ..stopping import stops_ignored, stops_raise
from .app import HooksFactory, ServerState, checked_server, server_state
from .database import DatabaseNotReady, prepare_database
from .settings import EngineSettings, masked_url

if TYPE_CHECKING:
    from ..identity import JwtSettings, KeyRing
    from ..service import Scheduler

__all__ = ["GRACE_S", "KEEP_ALIVE_S", "STOPPED_EARLY", "clean_up", "serve"]

_log = logging.getLogger("open_scheduler.server")

GRACE_S: Final = 30  # for the requests still running at a stop, then for the worker's jobs
# How long a quiet connection stays open: longer than Caddy, the proxy the guide shows, keeps its own (2 minutes). A
# proxy that sends a request just as the server hangs up answers it with 502; some load balancers wait longer still.
KEEP_ALIVE_S: Final = 130
_FORMAT: Final = "%(asctime)s %(levelname)s %(name)s: %(message)s"
STOPPED_EARLY: Final = "stopped before the database was ready: no migration is half applied, and the next start goes on"
_KEYS: Final = {
    "pem": "public keys",
    "secret": "a shared secret",
    "custom": "the host's key ring",
    "discovery": "keys from the issuer's discovery document",
}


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
    printed to stderr) or a stop left work unfinished. `hooks`, `keys` and `plugins` as for `create_server`."""
    try:
        import uvicorn
    except ImportError:
        _error("serve needs uvicorn: pip install 'open-scheduler[server]'")
        return 1
    logging.basicConfig(level=settings.log_level.upper(), format=_FORMAT)
    app, problems = checked_server(settings, hooks=hooks, keys=keys, plugins=plugins)
    if app is None:
        for problem in problems:
            _error(problem)
        return 1
    state = server_state(app)
    hub = state.scheduler.hub

    class Server(uvicorn.Server):
        async def shutdown(self, sockets: list[socket.socket] | None = None) -> None:
            hub.close()  # the streams end now, before uvicorn waits for connections to close
            await super().shutdown(sockets)

    server = Server(
        uvicorn.Config(
            app,
            host=settings.host,
            port=settings.port,
            log_level=settings.log_level,
            access_log=settings.access_log,
            proxy_headers=True,
            forwarded_allow_ips=list(settings.forwarded_allow_ips),
            root_path="" if settings.public_url else settings.root_path,  # the public URL's middleware sets it
            lifespan="on",
            timeout_keep_alive=KEEP_ALIVE_S,
            timeout_graceful_shutdown=GRACE_S,
            server_header=False,
        )
    )
    try:
        try:
            with stops_raise():
                prepare_database(state.database, state.migrations, migrate=settings.migrate)
                if state.scheduler.secrets is not None:
                    warning = check_fingerprint(state.database, state.scheduler.secrets)
                    if warning is not None:
                        _log.warning("%s", warning)
                _announce(settings, state, own_hooks=hooks is not None)
        except DatabaseNotReady as error:
            _error(error.reason)
            return 1
        except SecretError as error:
            _error(str(error))
            return 1
        except KeyboardInterrupt:
            _error(STOPPED_EARLY)
            return 1
        try:
            with stops_raise():  # uvicorn raises a signal it caught again once it has stopped
                server.run()
        except KeyboardInterrupt:
            pass
        except SystemExit as stopped:  # uvicorn exits when it can't listen, having logged why
            return stopped.code if isinstance(stopped.code, int) else 1
    finally:
        clean_up(state.scheduler)
    return 0 if server.started and not state.scheduler.worker_left_jobs else 1
