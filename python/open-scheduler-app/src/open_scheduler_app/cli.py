"""The app's commands on the `open-scheduler` command line (M7 spec §4.8), added through the
library's extension point: the entry point `app = "open_scheduler_app.cli:extend"` of the group `open_scheduler.cli`.

    open-scheduler app serve [--check]        # serve the app (migrating first, unless OPEN_SCHEDULER_MIGRATE=false)
    open-scheduler app migrate                # migrate the database and make the secret key if missing
    open-scheduler app worker                 # run the jobs and the housekeeping with the app's hooks
    open-scheduler app rotate-secrets         # seal every stored secret with OPEN_SCHEDULER_SECRET_KEY
    open-scheduler admin create --email E --name N   # an instance admin, and a link to set their password
    open-scheduler admin reset-password --email E    # a link to set a new password, valid for an hour
    open-scheduler admin disable-2fa --email E       # switch off the account's second factor; its sessions end
    open-scheduler admin list                 # the instance admins

Every command reads the environment `app serve` reads (one source of truth), so none takes `--url` or `--plugin`.
Only `app serve` and `app migrate` create anything; the others refuse, naming the absolute path, when the database or
the secret key isn't there, so a command run in the wrong directory can't start a second installation. The admin
commands act on the database directly, for an operator with shell access who is locked out. This module is imported
at every invocation of `open-scheduler`, so it imports the app only when one of its commands runs (`load`)."""

import argparse
import os
import sys
from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from collections.abc import Sequence

    from open_scheduler.cli import CliCommands, CommandContext
    from open_scheduler.secrets import Rotator
    from open_scheduler.storage import Database

    from .settings import AppSettings

__all__ = ["extend"]


def extend(commands: "CliCommands") -> None:
    """Add `app …` and `admin …` to the `open-scheduler` command line."""
    commands.group("app", help="run the Open Scheduler app (settings from the OPEN_SCHEDULER_* variables)")
    commands.group("admin", help="the app's instance admins and passwords, for an operator with shell access")
    commands.add(
        "app serve",
        help="serve the app (migrating the database first, unless OPEN_SCHEDULER_MIGRATE=false)",
        run=_serve,
        database=False,
        plugins=False,
        arguments=_check_option,
        load=_load_all,
    )
    commands.add(
        "app migrate",
        help="migrate the database and make the secret key if it's missing",
        run=_migrate,
        database=False,
        plugins=False,
        load=_load_start,
    )
    commands.add(
        "app worker",
        help="run the jobs and the housekeeping with the app's hooks (for web processes with RUN_JOBS=false)",
        run=_worker,
        database=False,
        plugins=False,
        load=_load_all,
    )
    commands.sealed(_app_rotators)  # the library's `rotate-secrets` re-seals the app's values too
    commands.add(
        "app rotate-secrets",
        help="seal every stored secret with OPEN_SCHEDULER_SECRET_KEY (the old key in OPEN_SCHEDULER_SECRET_KEY_OLD)",
        run=_rotate,
        database=False,
        plugins=False,
        load=_load_start,
    )
    commands.add(
        "admin create",
        help="create an instance admin and print a link to set their password (this ends the first-run setup)",
        run=_create,
        database=False,
        plugins=False,
        arguments=_email_and_name,
        load=_load_start,
    )
    commands.add(
        "admin reset-password",
        help="print a link to set a new password, valid for an hour",
        run=_reset,
        database=False,
        plugins=False,
        arguments=_email_option,
        load=_load_start,
    )
    commands.add(
        "admin disable-2fa",
        help="switch off an account's second factor (its recovery codes too) and end its sessions",
        run=_disable_2fa,
        database=False,
        plugins=False,
        arguments=_email_option,
        load=_load_start,
    )
    commands.add(
        "admin list", help="list the instance admins", run=_list, database=False, plugins=False, load=_load_start
    )


def _load_start() -> object:
    """What opens or migrates an installation, with the installed plugins that the app brings along."""
    from . import ai, start

    return ai, start


def _load_all() -> object:
    """The whole app, for the commands that make it."""
    from . import serve

    return serve


def _check_option(parser: argparse.ArgumentParser) -> None:
    parser.add_argument(
        "--check", action="store_true", help="print the settings (secrets masked) and their problems, then exit"
    )


def _email_option(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--email", required=True, help="the account's email address")


def _email_and_name(parser: argparse.ArgumentParser) -> None:
    _email_option(parser)
    parser.add_argument("--name", required=True, help="the name shown to others")


def _error(message: str) -> None:
    print(f"error: {message}", file=sys.stderr, flush=True)


def _warn(warnings: list[str]) -> None:
    for warning in warnings:
        print(f"warning: {warning}", file=sys.stderr)


def _settings() -> "AppSettings | None":
    """The settings from the environment; None, every problem printed, when one is wrong."""
    from open_scheduler.server import SettingsError

    from .settings import read_app_settings

    try:
        settings, warnings = read_app_settings(os.environ)
    except SettingsError as error:
        for problem in error.problems:
            _error(problem)
        return None
    _warn(warnings)
    return settings


def _installed(settings: "AppSettings", *, fingerprint: bool = True) -> "Database | None":
    """The installation's database, for a command that creates nothing; None, the reason printed, when it isn't one."""
    from .secrets import SecretError
    from .start import NotInstalled, open_installation

    try:
        database, _, warnings = open_installation(settings, fingerprint=fingerprint)
    except (NotInstalled, SecretError) as error:
        _error(str(error))
        return None
    _warn(warnings)
    return database


# --- app -------------------------------------------------------------------------------------------------------------


def _usable(settings: "AppSettings", *, make: bool) -> bool:
    """Whether the database can be opened, else each reason printed as one line: a data
    directory owned by another user, or PostgreSQL without its driver, would otherwise end in SQLAlchemy's traceback.
    `make`: `serve` and `migrate` make the data directory first, as they would anyway, so a new one isn't a problem."""
    from open_scheduler.server import database_problems

    from .secrets import KEY_FILE

    if make:
        try:
            settings.data_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
        except OSError as error:
            _error(f"OPEN_SCHEDULER_DATA_DIR: {settings.data_dir} can't be made: {error.strerror}")
            return False
    folder = settings.data_dir
    if make and settings.secret_key is None and not (folder / KEY_FILE).exists() and not os.access(folder, os.W_OK):
        # Checked before migrating: the key is made after the migration, in this folder.
        _error(
            f"OPEN_SCHEDULER_DATA_DIR: {folder} isn't writable by this process, and the app keeps its secret key "
            "there. The images run as uid 10001: give that user the volume (chown 10001), or give the key as "
            "OPEN_SCHEDULER_SECRET_KEY"
        )
        return False
    url = settings.engine.database_url
    if not make and _sqlite_folder_missing(url):
        return True  # the command's own check names the missing installation and says to migrate
    problems = database_problems(url)
    for problem in problems:
        _error(problem)
    return not problems


def _sqlite_folder_missing(url: str) -> bool:
    from sqlalchemy.engine import make_url
    from sqlalchemy.exc import ArgumentError

    try:
        parsed = make_url(url)
    except (ArgumentError, ValueError):
        return False
    database = parsed.database
    return parsed.get_backend_name() == "sqlite" and bool(database) and not Path(database).parent.is_dir()


def _serve(args: argparse.Namespace, context: "CommandContext") -> int:
    settings = _settings()
    if settings is None:
        return 1
    if args.check:
        from open_scheduler.plugins import PluginError

        from .settings import describe
        from .start import migrations

        for name, value in describe(settings):
            print(f"{name}: {value}")
        try:
            migrations(settings, ())  # every plugin as `serve` loads them: one whose settings are wrong stops here
        except (ValueError, PluginError) as error:
            _error(str(error))
            return 1
        return 0
    if not _usable(settings, make=True):
        return 1
    from .serve import serve

    return serve(settings)


def _migrate(args: argparse.Namespace, context: "CommandContext") -> int:
    from open_scheduler.stopping import stops_ignored, stops_raise

    try:
        with stops_raise(once=True):
            from open_scheduler.server import DatabaseNotReady

            from .secrets import SecretError
            from .start import migrate_app

            settings = _settings()
            if settings is None or not _usable(settings, make=True):
                return 1
            try:
                warnings = migrate_app(settings)
            except DatabaseNotReady as error:
                _error(error.reason)
                return 1
            except (SecretError, ValueError) as error:
                _error(str(error))
                return 1
    except KeyboardInterrupt:
        _error(
            "stopped before the database was ready: no migration is half applied; run `open-scheduler app migrate` "
            "again to finish"
        )
        return 1
    with stops_ignored():  # the work is done: a stop from here on comes too late
        _warn(warnings)
        print(f"The database is migrated; the data directory is {settings.data_dir}.")
    return 0


def _worker(args: argparse.Namespace, context: "CommandContext") -> int:
    settings = _settings()
    if settings is None or not _usable(settings, make=False):
        return 1
    from .serve import worker

    return worker(settings)


def _app_rotators() -> "Sequence[Rotator]":
    from .secrets import app_rotators

    return app_rotators()


def _rotate(args: argparse.Namespace, context: "CommandContext") -> int:
    from sqlalchemy import inspect

    from open_scheduler.plugins import Plugins
    from open_scheduler.secrets import ColumnRotator

    from .secrets import SecretError, rotate_secrets
    from .start import NotInstalled, load_plugins, migrations, open_installation

    settings = _settings()
    if settings is None:
        return 1
    try:
        database, box, _ = open_installation(settings, fingerprint=False)
    except (NotInstalled, SecretError) as error:
        _error(str(error))
        return 1
    # A switched-off plugin's secrets too: after the rotation the old key is gone, and switching the plugin back on
    # would find them sealed with it. Only the tables it made, while it was on.
    try:
        plugins = Plugins(load_plugins(settings))
    except Exception as error:  # a PluginError, or a switched-off plugin's import failing: the rest still rotates
        _warn([f"a switched-off plugin won't load, so its secrets, if any, stay under the old key: {error}"])
        plugins = migrations(settings, ())
    tables = set(inspect(database.engine).get_table_names())
    columns = [ColumnRotator(where) for where in plugins.sealed_columns if where.table in tables]
    try:
        changed = rotate_secrets(database, box, extra=columns)
    except SecretError as error:
        _error(str(error))
        return 1
    finally:
        database.engine.dispose()
    print(
        f"Sealed {changed} stored secret{'' if changed == 1 else 's'} with OPEN_SCHEDULER_SECRET_KEY: the app no "
        "longer needs OPEN_SCHEDULER_SECRET_KEY_OLD."
    )
    return 0


# --- admin -----------------------------------------------------------------------------------------------------------


def _create(args: argparse.Namespace, context: "CommandContext") -> int:
    from .accounts import create_user
    from .clock import SYSTEM_CLOCK
    from .codes import RESET_LIFETIME, issue, link
    from .errors import AppError
    from .setup import close_setup
    from .storage import writing

    settings = _settings()
    database = _installed(settings) if settings is not None else None
    if settings is None or database is None:
        return 1
    try:
        with writing(database) as s:
            user = create_user(
                s,
                email=args.email,
                name=args.name,
                password=None,
                instance_admin=True,
                email_verified=True,
                clock=SYSTEM_CLOCK,
            )
            close_setup(s)  # an instance admin now exists: the first-run setup and its code end
            code = issue(
                s, "reset_password", user_id=user.id, email=user.email, lifetime=RESET_LIFETIME, clock=SYSTEM_CLOCK
            )
            email = user.email
    except AppError as error:
        _error(f"{args.email}: {error.detail}")
        return 1
    finally:
        database.engine.dispose()
    print(f"Created the instance admin {email}. They set their password with this link, once, within an hour:")
    print(link(settings.public_url, "reset-password", code))
    return 0


def _reset(args: argparse.Namespace, context: "CommandContext") -> int:
    from .accounts import user_by_email
    from .clock import SYSTEM_CLOCK
    from .codes import RESET_LIFETIME, issue, link
    from .storage import writing

    settings = _settings()
    database = _installed(settings) if settings is not None else None
    if settings is None or database is None:
        return 1
    try:
        with writing(database) as s:
            user = user_by_email(s, args.email)
            if user is None:
                _error(f"no account has the email {args.email}")
                return 1
            if user.disabled_at is not None:
                _error(f"the account {user.email} is disabled")
                return 1
            code = issue(
                s, "reset_password", user_id=user.id, email=user.email, lifetime=RESET_LIFETIME, clock=SYSTEM_CLOCK
            )
            email = user.email
    finally:
        database.engine.dispose()
    print(f"{email} sets a new password with this link, once, within an hour:")
    print(link(settings.public_url, "reset-password", code))
    return 0


def _disable_2fa(args: argparse.Namespace, context: "CommandContext") -> int:
    """What an instance admin's `DELETE /instance/users/{id}/second-factor` does, for an operator whose admins are
    locked out, without the email: the operator tells the account's owner."""
    from .accounts import user_by_email
    from .clock import SYSTEM_CLOCK
    from .storage import writing
    from .users import remove_second_factor

    settings = _settings()
    database = _installed(settings) if settings is not None else None
    if settings is None or database is None:
        return 1
    try:
        with writing(database) as s:
            user = user_by_email(s, args.email)
            if user is None:
                _error(f"no account has the email {args.email}")
                return 1
            was_on = remove_second_factor(s, user.id, clock=SYSTEM_CLOCK)
            email = user.email
    finally:
        database.engine.dispose()
    if was_on:
        print(f"Switched off the second factor of {email}, with its recovery codes; its sessions ended.")
    else:
        print(f"{email} had no second factor; its sessions ended.")
    return 0


def _list(args: argparse.Namespace, context: "CommandContext") -> int:
    from sqlalchemy import select

    from .storage import UserRow, reading

    settings = _settings()
    database = _installed(settings) if settings is not None else None
    if settings is None or database is None:
        return 1
    try:
        with reading(database) as s:
            admins = s.scalars(
                select(UserRow).where(UserRow.instance_admin.is_(True)).order_by(UserRow.created_at, UserRow.id)
            ).all()
            lines = [
                "\t".join([user.email, user.display_name, *(["(disabled)"] if user.disabled_at is not None else [])])
                for user in admins
            ]
    finally:
        database.engine.dispose()
    if not lines:
        print(f"No instance admin yet: set up at {settings.public_url}/setup, or run `open-scheduler admin create`.")
    for line in lines:
        print(line)
    return 0
