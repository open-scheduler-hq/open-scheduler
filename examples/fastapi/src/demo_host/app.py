"""The demo host (spec §7): Open Scheduler's API under /scheduler, a demo login, one page with <os-timeline>, a
webhook inbox (M3 spec §9 D) at /demo/inbox, which shows what the sample's webhook delivers to it, and the demo's
plugin (M4 spec §1.4), which adds comments on bookings under /scheduler/v1/plugins/demo/.

    demo-host --db demo.db --port 8000 [--stream-max-age SECONDS]

NOT SECURE: anyone who can open the page can sign in as any demo user. So the server listens on 127.0.0.1 only, and
the cookie's secret is new at every start, which signs everyone out. Webhooks may deliver to private addresses, the
inbox's among them, so one made in the demo can reach this machine's network.
"""

import argparse
import asyncio
import math
import secrets
import sys
from collections.abc import AsyncGenerator, Sequence
from contextlib import asynccontextmanager
from dataclasses import asdict
from datetime import UTC, datetime, timedelta
from pathlib import Path

import uvicorn
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse
from open_scheduler.api import create_app, scheduler_of
from open_scheduler.files import FileStore
from open_scheduler.hooks import User
from open_scheduler.service import Scheduler
from open_scheduler.service.stream import DEFAULT_MAX_AGE
from open_scheduler.storage import Database, migrate
from pydantic import BaseModel
from starlette.middleware.sessions import SessionMiddleware
from starlette.staticfiles import StaticFiles

from .hooks import SESSION_KEY, TENANT_ID, USERS, DemoHooks
from .inbox import MAX_BODY, Inbox
from .pictures import files_for
from .plugin import plugin

__all__ = ["ELEMENTS_DIR", "HOST", "HOST_USER", "INBOX_PATH", "SESSION_COOKIE", "create_host", "main"]

HOST = "127.0.0.1"
SESSION_COOKIE = "os_demo_session"
PROJECT_DIR = Path(__file__).resolve().parents[2]
STATIC_DIR = PROJECT_DIR / "static"
# The standalone <os-timeline> bundle, built by `just build` (Bryntum and @open-scheduler/core included).
ELEMENTS_DIR = PROJECT_DIR.parents[1] / "js" / "elements" / "dist" / "standalone"
BUNDLE = "os-elements.js"
# Seconds uvicorn waits for open connections when it stops: a timeline's stream would keep it waiting 15 minutes.
# The worker gets as long again for the jobs it runs; one cut short runs again at the next start.
SHUTDOWN_SECONDS = 5
INBOX_PATH = "/demo/inbox"
HOST_USER = User(id="demo-host", display_name="Demo host")  # who gives the inbox's webhooks their new secrets


class Login(BaseModel):
    user: str


class SessionOut(BaseModel):
    user: User | None
    users: list[User]


class DeliveryOut(BaseModel):
    number: int  # counts up from 1 at the host's start
    received_at: datetime
    type: str | None
    valid: bool  # signed with a secret the host keeps, recently
    headers: dict[str, str]
    body: str


class InboxOut(BaseModel):
    deliveries: list[DeliveryOut]  # newest first


def create_host(
    database_url: str,
    *,
    elements_dir: Path,
    stream_max_age: timedelta = DEFAULT_MAX_AGE,
    run_jobs: bool = True,
    inbox_url: str | None = None,
    files: FileStore | None = None,
) -> FastAPI:
    """The demo app, with the demo's plugin. Run the migrations first, with the plugin (`main` does).
    `stream_max_age`: how long a timeline's stream runs before the page loads the timeline again; `run_jobs`: run the
    scheduler's worker, which delivers webhooks and runs the plugin's handler, from the host's start until it stops;
    `inbox_url`: the inbox's own address. The webhooks to it get a new secret now, which the inbox keeps in memory to
    check deliveries with: the library shows a secret only when it's made. `files`: where pictures are kept (M8
    part E); without it, the demo has none."""
    hooks = DemoHooks()
    inbox = Inbox()
    if inbox_url is not None:
        for secret in _new_secrets(database_url, inbox_url):
            inbox.trust(secret)
    api = create_app(
        database_url,
        hooks,
        plugins=[plugin],
        stream_max_age=stream_max_age,
        run_jobs=False,  # the host starts the worker itself, so deliveries don't wait for the API's first request
        webhooks_allow_private_networks=True,  # the inbox is on 127.0.0.1
        files=files,
    )
    scheduler = scheduler_of(api)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncGenerator[None]:
        if run_jobs:
            scheduler.start_worker()
        try:
            yield
        finally:
            await asyncio.to_thread(scheduler.stop_worker, SHUTDOWN_SECONDS)

    host = FastAPI(title="Open Scheduler demo host", openapi_url=None, docs_url=None, redoc_url=None, lifespan=lifespan)
    host.add_middleware(
        SessionMiddleware,
        secret_key=secrets.token_urlsafe(32),
        session_cookie=SESSION_COOKIE,
        max_age=None,  # a browser-session cookie
        same_site="lax",
    )

    @host.get("/", include_in_schema=False)
    def page() -> FileResponse:
        return FileResponse(STATIC_DIR / "index.html", headers={"Cache-Control": "no-store"})

    @host.get("/demo/form", include_in_schema=False)
    def form_page() -> FileResponse:
        """<os-booking-form> on its own page (static/form.html)."""
        return FileResponse(STATIC_DIR / "form.html", headers={"Cache-Control": "no-store"})

    @host.get("/demo/list", include_in_schema=False)
    def list_page() -> FileResponse:
        """<os-list>: a window of bookings, or one status (static/list.html)."""
        return FileResponse(STATIC_DIR / "list.html", headers={"Cache-Control": "no-store"})

    @host.get("/demo/approvals", include_in_schema=False)
    def approvals_page() -> FileResponse:
        """<os-list status="requested"> on Vacation: the approvals inbox (static/approvals.html)."""
        return FileResponse(STATIC_DIR / "approvals.html", headers={"Cache-Control": "no-store"})

    @host.get("/demo/calendar", include_in_schema=False)
    def calendar_page() -> FileResponse:
        """<os-calendar>: Lab equipment with Microscope 1 picked at first (static/calendar.html)."""
        return FileResponse(STATIC_DIR / "calendar.html", headers={"Cache-Control": "no-store"})

    @host.get("/demo/balances", include_in_schema=False)
    def balances_page() -> FileResponse:
        """<os-balances>: a person's quota balances and bridge days (static/balances.html, M8 plan decision 33)."""
        return FileResponse(STATIC_DIR / "balances.html", headers={"Cache-Control": "no-store"})

    @host.get("/demo/settings", include_in_schema=False)
    def settings_page() -> FileResponse:
        """The plugins' settings panels, by scope (static/settings.html, M7 spec §3.2)."""
        return FileResponse(STATIC_DIR / "settings.html", headers={"Cache-Control": "no-store"})

    @host.get("/demo/session")
    def session(request: Request) -> SessionOut:
        return SessionOut(user=hooks.get_current_user(request), users=list(USERS.values()))

    @host.post("/demo/login", status_code=204)
    def login(body: Login, request: Request) -> Response:
        # A JSON body only: a form on another site can't send one, so it can't sign anyone in.
        if body.user not in USERS:
            raise HTTPException(status_code=422, detail="unknown demo user")
        request.session[SESSION_KEY] = body.user
        return Response(status_code=204)

    @host.post("/demo/logout", status_code=204)
    def logout(request: Request) -> Response:
        request.session.clear()
        return Response(status_code=204)

    @host.get(INBOX_PATH, include_in_schema=False)
    def inbox_page() -> FileResponse:
        return FileResponse(STATIC_DIR / "inbox.html", headers={"Cache-Control": "no-store"})

    @host.get(f"{INBOX_PATH}/deliveries")
    def inbox_deliveries(response: Response) -> InboxOut:
        response.headers["Cache-Control"] = "no-store"
        return InboxOut(deliveries=[DeliveryOut(**asdict(delivery)) for delivery in inbox.deliveries()])

    @host.post(INBOX_PATH, status_code=204)
    async def receive(request: Request) -> Response:
        """A webhook delivery, or anything else posted here: kept, and checked against the secrets the host keeps."""
        body = bytearray()
        async for chunk in request.stream():
            body += chunk
            if len(body) > MAX_BODY:
                return Response(status_code=413)
        inbox.receive(request.headers, bytes(body), datetime.now(UTC))
        return Response(status_code=204)

    host.mount("/scheduler", api)
    host.mount("/elements", StaticFiles(directory=elements_dir, check_dir=False), name="elements")
    return host


def _new_secrets(database_url: str, inbox_url: str) -> list[str]:
    """Give each webhook to `inbox_url` a new secret, as the demo host, and return them."""
    # No hooks: every check passes, as in the seed. With the plugin, as every process that writes (M4 spec §2.3).
    scheduler = Scheduler(database_url, plugins=[plugin], load_entry_points=False)
    try:
        with scheduler.session(tenant_id=TENANT_ID, user=HOST_USER) as s:
            found: list[str] = []
            cursor: str | None = None
            while True:
                page = s.webhooks.list(limit=100, cursor=cursor)
                found += [s.webhooks.rotate_secret(w.id).secret for w in page.items if w.url == inbox_url]
                if (cursor := page.next_cursor) is None:
                    return found
    finally:
        scheduler.db.engine.dispose()


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="demo-host", description=f"Serve the Open Scheduler demo on http://{HOST} (demo login, not secure)."
    )
    parser.add_argument("--db", default="demo.db", help="SQLite file, created if missing (default: demo.db)")
    parser.add_argument("--port", type=int, default=8000, help="port (default: 8000)")
    parser.add_argument(
        "--stream-max-age",
        type=_seconds,
        default=DEFAULT_MAX_AGE.total_seconds(),
        metavar="SECONDS",
        help="how long a timeline's stream runs before the page loads the timeline again (default: 900)",
    )
    args = parser.parse_args(argv)
    if not (ELEMENTS_DIR / BUNDLE).is_file():
        print(
            f"The <os-timeline> bundle is missing ({ELEMENTS_DIR / BUNDLE}). Build it first: just build",
            file=sys.stderr,
        )
        return 1
    url = f"sqlite:///{Path(args.db).resolve()}"
    database = Database(url)
    migrate(database.engine, plugins=[plugin])
    database.engine.dispose()
    inbox_url = f"http://{HOST}:{args.port}{INBOX_PATH}"
    print(f"Open Scheduler demo: http://{HOST}:{args.port}/ (demo login, not secure)", flush=True)
    print(f"Webhook inbox: {inbox_url}", flush=True)
    host = create_host(
        url,
        elements_dir=ELEMENTS_DIR,
        stream_max_age=timedelta(seconds=args.stream_max_age),
        inbox_url=inbox_url,
        files=files_for(Path(args.db)),
    )
    uvicorn.run(host, host=HOST, port=args.port, timeout_graceful_shutdown=SHUTDOWN_SECONDS)
    return 0


def _seconds(value: str) -> float:
    seconds = float(value)
    if not (seconds > 0 and math.isfinite(seconds)):
        raise argparse.ArgumentTypeError(f"{value!r} is not a positive number of seconds")
    return seconds


if __name__ == "__main__":
    sys.exit(main())
