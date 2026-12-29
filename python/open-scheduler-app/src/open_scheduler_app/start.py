"""The start sequence. `serve` and `migrate` run it before anything is served: the
database migrated (or checked), the secret key loaded (made if missing) and checked against the database's
fingerprint. Under another ASGI server, the lifespan finishes it if the database is ready, else the app answers 503
on `/readyz` and `/api/` until `open-scheduler app migrate` ran (each request checks, as does the housekeeping)."""

import logging
import os
from collections.abc import Sequence
from pathlib import Path
from typing import Final

import anyio.to_thread
from sqlalchemy import Connection, event
from sqlalchemy.engine import make_url

from open_scheduler import env
from open_scheduler.plugins import Plugins
from open_scheduler.server import ReadinessProbe, prepare_database, readiness
from open_scheduler.server.settings import PREFIX
from open_scheduler.stopping import stops_ignored
from open_scheduler.storage import Database

from .errors import StartError
from .oidc.registry import shadowed_warnings
from .secrets import SecretBox, check_fingerprint, load_secret_key
from .settings import AppSettings
from .setup import log_setup_code, prepare_setup
from .state import AppState
from .storage import APP_HISTORY, open_database, reading

__all__ = [
    "NotInstalled",
    "ensure_started",
    "finish_start",
    "load_plugins",
    "migrate_app",
    "migrations",
    "missing_database",
    "open_installation",
    "start",
]

_log: Final = logging.getLogger("open_scheduler_app")
MIGRATE_HINT: Final = "open-scheduler app migrate"
"""What brings the app's database up to date: the library's tables, the plugins' and the app's (`db upgrade` leaves out
the app's)."""


def load_plugins(settings: AppSettings) -> list[object]:
    """The objects `OPEN_SCHEDULER_PLUGINS` names; a `ValueError` naming the variable for one that won't load."""
    loaded: list[object] = []
    for spec in settings.engine.plugins:
        try:
            loaded.append(env.load_object(spec))
        except ValueError as error:
            raise ValueError(f"{PREFIX}PLUGINS: {error}") from None
    return loaded


def migrations(settings: AppSettings, plugins: Sequence[object]) -> Plugins:
    """Every plugin whose tables the app migrates: those given, those the settings name, the installed ones."""
    return Plugins([*plugins, *load_plugins(settings)], disabled=settings.engine.disabled_plugins)


def _box(settings: AppSettings, *, create: bool) -> SecretBox:
    key = load_secret_key(settings, create=create)
    old = settings.secret_key_old
    return SecretBox(key, old.encode() if old is not None else None)


class NotInstalled(Exception):
    """The database a command that creates nothing needs isn't there, or isn't migrated; the message says what to do."""


def _sqlite_file(settings: AppSettings) -> Path | None:
    """The database's file, for SQLite on a plain path; None for another database, memory or a `file:` URI."""
    url = make_url(settings.engine.database_url)
    name = url.database
    if url.get_backend_name() != "sqlite" or not name or name == ":memory:" or name.startswith("file:"):
        return None
    return Path(name).resolve()


def missing_database(settings: AppSettings) -> str | None:
    """Why the database isn't there, for a SQLite file that doesn't exist (opening it would create it), else None."""
    path = _sqlite_file(settings)
    if path is None or path.exists():
        return None
    return (
        f"there is no database at {path}: run `open-scheduler app migrate` first, or check {PREFIX}DATA_DIR and "
        f"{PREFIX}DATABASE_URL"
    )


def open_installation(settings: AppSettings, *, fingerprint: bool = True) -> tuple[Database, SecretBox, list[str]]:
    """For the commands that create nothing (`app worker`, `app rotate-secrets`, `admin …`): the database, which must
    exist and be migrated, and the secret key, which must exist (and, with `fingerprint`, be the database's). Raises
    `NotInstalled` or `SecretError` naming what's missing, having created nothing; returns warnings."""
    missing = missing_database(settings)
    if missing is not None:
        raise NotInstalled(missing)
    box = _box(settings, create=False)
    database = open_database(settings.engine.database_url)
    try:
        reason = readiness(database, migrations(settings, ()), extra=[APP_HISTORY])
        if reason is not None:
            raise NotInstalled(f"{reason}: run `open-scheduler app migrate`")
        warning = check_fingerprint(database, box) if fingerprint else None
    except BaseException:
        database.engine.dispose()
        raise
    return database, box, [warning] if warning is not None else []


def _data_dir(settings: AppSettings) -> None:
    """`app serve` and `app migrate` make the data directory (mode 0700): the SQLite file and the key go there. The
    SQLite file, with emails, password hashes and bookings, is made 0600 before SQLite opens it (SQLite gives its
    `-wal` and `-shm` files the same mode), or set to 0600 if it exists, with the `-wal` and `-shm` files a stopped app
    may have left: a directory the operator made may let others in."""
    settings.data_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    path = _sqlite_file(settings)
    if path is None or os.name != "posix":
        return
    try:
        os.close(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600))
    except FileExistsError:
        for suffix in ("", "-wal", "-shm"):
            _keep_to_owner(path.with_name(path.name + suffix))
    except OSError:
        pass  # its directory doesn't exist or can't be written: opening the database says why


def _keep_to_owner(path: Path) -> None:
    """Set the database's file, or one SQLite keeps beside it, to 0600 if others may read it."""
    try:
        if path.stat().st_mode & 0o077:
            path.chmod(0o600)
    except FileNotFoundError:
        pass  # SQLite deletes the files beside the database when the last connection closes
    except OSError as error:
        _log.warning("the database file %s can be read by others, and its mode can't be changed: %s", path, error)


def migrate_app(settings: AppSettings, *, plugins: Sequence[object] = ()) -> list[str]:
    """`open-scheduler app migrate`: the database to this version (the library's tables, the plugins', the app's),
    the secret key made if missing and its fingerprint stored. It makes no setup code: the serving process logs the
    one that works. Returns warnings; raises `DatabaseNotReady` or `SecretError` with what to do. A stop that comes as
    the last migration commits, or after it, comes too late: what's left takes a moment, and the answer is that it's
    done."""
    _data_dir(settings)
    registry = migrations(settings, plugins)
    database = open_database(settings.engine.database_url)
    commits: list[Connection] = []
    event.listen(database.engine, "commit", commits.append)

    def key() -> list[str]:
        warning = check_fingerprint(database, _box(settings, create=True))
        return [warning] if warning is not None else []

    try:
        prepare_database(database, registry, migrate=True, extra=[APP_HISTORY])
        return key()
    except KeyboardInterrupt:
        with stops_ignored():
            # The core's history, the plugins' and the app's each commit once. Before the last of them the database
            # isn't asked: that it doesn't answer may be why the command was stopped.
            if len(commits) < 2 + len(registry.migrations):
                raise
            if readiness(database, registry, extra=[APP_HISTORY]) is not None:
                raise
            return key()
    finally:
        with stops_ignored():
            database.engine.dispose()


def start(state: AppState, *, migrate: bool) -> list[str]:
    """`open-scheduler app serve`, before serving: migrate the database (`MIGRATE`) or check it's up to date, then
    finish the start, making the key if it's missing. Returns warnings; raises `DatabaseNotReady` or `SecretError`."""
    _data_dir(state.settings)
    prepare_database(state.database, state.migrations, migrate=migrate, extra=[APP_HISTORY], upgrade_hint=MIGRATE_HINT)
    return _finish(state, create=True)


def _finish(state: AppState, *, create: bool, setup: bool = True) -> list[str]:
    with state.started.lock:
        if state.started.box is not None:
            return []
        box = _box(state.settings, create=create)
        _files(state)
        warning = check_fingerprint(state.database, box)
        state.scheduler.secrets = box  # plugins seal their secrets with it (M9 spec §2.5)
        code = prepare_setup(state.database, state.settings, state.clock) if setup else None
        state.started.box = box
        state.started.refused = None
        state.started.setup_code = code
    if code is not None:
        log_setup_code(state.settings.public_url, code)
    if state.started.serving and state.settings.engine.run_jobs:  # a start finished after the lifespan began
        state.scheduler.start_worker()
    with reading(state.database) as s:
        shadowed = shadowed_warnings(s, state)
    return [*([warning] if warning is not None else []), *shadowed]


def _files(state: AppState) -> None:
    """The store for pictures, made at the start, not by `create_app`, which makes nothing (M8 part E): a local
    directory is made and checked here. `StartError` naming the setting when it can't be used."""
    if state.scheduler.files is not None:
        return
    try:
        state.scheduler.files = state.settings.engine.files.store()
    except ValueError as error:
        raise StartError(f"pictures can't be kept: {error}") from error


def finish_start(state: AppState, *, checked: bool = False, setup: bool = True) -> str | None:
    """Finish the start once the database is ready (`checked`: the caller saw it is): None when the app started,
    else why not. Never makes the key: `app migrate` does. `setup` False (`app worker`): no setup code is made, which
    would replace the one the serving process logged. Raises `StartError` for a key that doesn't fit, or a store for
    pictures that can't be used."""
    if state.ready:
        return None
    if not checked:
        reason = readiness(state.database, state.migrations, extra=[APP_HISTORY])
        if reason is not None:
            return reason
    for warning in _finish(state, create=False, setup=setup):
        _log.warning("%s", warning)
    return None


async def ensure_started(state: AppState, probe: ReadinessProbe) -> str | None:
    """For a request while the app waits for its database: None once it started, else why not (logged once)."""
    if state.ready:
        return None
    reason = await probe()
    if reason is None:
        try:
            reason = await anyio.to_thread.run_sync(lambda: finish_start(state, checked=True))
        except StartError as error:
            reason = str(error)
    if reason is not None and reason != state.started.refused:
        state.started.refused = reason
        _log.warning("the app isn't ready (%s): run `open-scheduler app migrate`", reason)
    return reason
