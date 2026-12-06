"""Open Scheduler embedded in a Flask app (M6 spec §6; part C plan, decision 6): the app's own login and session sign
people in, Open Scheduler's API answers under `/scheduler/` through werkzeug's `DispatcherMiddleware` and a2wsgi, and
one SQLite file holds the app's `users` table and Open Scheduler's tables.

    uv run flask --app scheduler_app init-db      # the tables
    uv run flask --app scheduler_app seed         # two users and a workspace
    FLASK_DEBUG=1 uv run serve                    # waitress on http://127.0.0.1:8000
"""

import os
import secrets
from pathlib import Path
from typing import Final
from urllib.parse import quote, urlsplit

from flask import Flask, abort, redirect, render_template, request, send_from_directory, session, url_for
from open_scheduler.api import create_app as create_scheduler_api
from sqlalchemy import create_engine
from werkzeug.middleware.dispatcher import DispatcherMiddleware
from werkzeug.wrappers import Response

from scheduler_app.cli import DATABASE_URL, register_commands
from scheduler_app.hooks import FlaskHooks, signed_in
from scheduler_app.mount import mount_asgi
from scheduler_app.users import check_password, session_auth

__all__ = ["BUNDLE", "ELEMENTS_DIR", "EXAMPLE_DIR", "PREFIX", "create_app", "example_database_url"]

EXAMPLE_DIR: Final = Path(__file__).resolve().parent.parent
ELEMENTS_DIR: Final = EXAMPLE_DIR.parents[1] / "js" / "elements" / "dist" / "standalone"
BUNDLE: Final = "os-elements.js"
PREFIX: Final = "/scheduler"


def example_database_url() -> str:
    """The SQLite file of the app's tables and Open Scheduler's: `EXAMPLE_DB`, or `db.sqlite3` in this folder."""
    return f"sqlite:///{Path(os.environ.get('EXAMPLE_DB') or EXAMPLE_DIR / 'db.sqlite3')}"


def create_app(
    database_url: str | None = None,
    *,
    secret_key: str | None = None,
    elements_dir: Path = ELEMENTS_DIR,
    run_jobs: bool = True,
    debug: bool | None = None,
) -> Flask:
    """The app on `database_url` (default: `EXAMPLE_DB`). The secret key: `secret_key`, `FLASK_SECRET_KEY`, or one made
    once in the instance folder. `debug` (default: `FLASK_DEBUG`): cookies that work over plain http. `run_jobs`:
    start Open Scheduler's worker at the API's first request (WSGI has no startup event)."""
    app = Flask(__name__, instance_path=str(EXAMPLE_DIR / "instance"))
    if debug is not None:
        app.debug = debug
    app.config["SECRET_KEY"] = secret_key or os.environ.get("FLASK_SECRET_KEY") or _instance_key(app)
    app.config["SESSION_COOKIE_HTTPONLY"] = True
    app.config["SESSION_COOKIE_SAMESITE"] = (
        "Lax"  # with the API's JSON-only bodies, what keeps other sites from booking
    )
    app.config["SESSION_COOKIE_SECURE"] = not app.debug
    url = database_url or example_database_url()
    app.config[DATABASE_URL] = url
    engine = create_engine(url)  # the app's own, for its `users` table
    hooks = FlaskHooks(app, engine)
    api = create_scheduler_api(url, hooks, run_jobs=run_jobs)
    app.extensions.update(open_scheduler=api, example_users=engine, example_hooks=hooks)
    register_commands(app)
    app.wsgi_app = DispatcherMiddleware(app.wsgi_app, {PREFIX: mount_asgi(api)})  # pyright: ignore[reportAttributeAccessIssue]

    def back_here() -> str:
        return f"{url_for('login')}?next={quote(request.script_root + request.path)}"

    @app.get("/")
    def index() -> str | Response:
        user = signed_in(app, engine, session)
        if user is None:
            return redirect(back_here())
        config = {"apiBase": f"{request.script_root}{PREFIX}", "loginUrl": back_here()}
        name = user.full_name or user.username
        bundle = url_for("elements", name=BUNDLE)
        return render_template("index.html", config=config, bundle=bundle, name=name, csrf=_csrf_token())

    @app.route("/login", methods=["GET", "POST"])
    def login() -> str | Response:
        failed = False
        if request.method == "POST":
            _check_csrf()
            user = check_password(engine, request.form.get("username", ""), request.form.get("password", ""))
            if user is not None:
                session.clear()  # a new session for the user, with a new CSRF token
                session["user"] = user.username
                session["auth"] = session_auth(app.secret_key or "", user.password_hash)
                return redirect(_local(request.args.get("next")))
            failed = True
        action = url_for("login", next=request.args.get("next")) if request.args.get("next") else url_for("login")
        return render_template("login.html", csrf=_csrf_token(), failed=failed, action=action)

    @app.post("/logout")
    def logout() -> Response:
        _check_csrf()
        session.clear()
        return redirect(url_for("login"))

    @app.get("/elements/<path:name>")
    def elements(name: str) -> Response:
        return send_from_directory(elements_dir, name)

    return app


def _csrf_token() -> str:
    """The token the app's forms carry, kept in the session."""
    token = session.get("csrf")
    if not isinstance(token, str):
        token = session["csrf"] = secrets.token_urlsafe(32)
    return token


def _check_csrf() -> None:
    kept = session.get("csrf")
    if not isinstance(kept, str) or not secrets.compare_digest(request.form.get("csrf", ""), kept):
        abort(400, "The form's CSRF token is missing or wrong: reload the page.")


def _local(target: str | None) -> str:
    """`next`, if it is a path of this site; the page otherwise, so a link can't send a user elsewhere. Browsers drop
    tabs and line breaks from a URL and read a backslash as a slash (`/<tab>/evil.example` is `//evil.example`), so
    only a path of printable ASCII without backslashes, as the page makes them, is taken."""
    if (
        target
        and target.startswith("/")
        and not target.startswith("//")
        and all("!" <= char <= "~" and char != "\\" for char in target)
        and not urlsplit(target).netloc
    ):
        return target
    return url_for("index")


def _instance_key(app: Flask) -> str:
    """A secret key made once in the instance folder, readable only by its owner."""
    path = Path(app.instance_path) / "secret_key"
    if path.exists():
        return path.read_text().strip()
    path.parent.mkdir(parents=True, exist_ok=True)
    # Written whole to a file of its own, then linked into place: two processes starting at once read one key.
    draft = path.with_name(f".{path.name}.{os.getpid()}")
    descriptor = os.open(draft, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "w") as file:
        file.write(secrets.token_urlsafe(50))
    try:
        os.link(draft, path)
    except FileExistsError:
        pass  # another process made it first: use its key
    finally:
        draft.unlink()
    return path.read_text().strip()
