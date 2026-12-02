"""The demo host (spec §7): Open Scheduler's API under /scheduler, a demo login and one page with <os-timeline>.

    demo-host --db demo.db --port 8000

NOT SECURE: anyone who can open the page can sign in as any demo user. So the server listens on 127.0.0.1 only, and
the cookie's secret is new at every start, which signs everyone out.
"""

import argparse
import secrets
import sys
from collections.abc import Sequence
from pathlib import Path

import uvicorn
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse
from open_scheduler.api import create_app
from open_scheduler.hooks import User
from open_scheduler.storage import Database, migrate
from pydantic import BaseModel
from starlette.middleware.sessions import SessionMiddleware
from starlette.staticfiles import StaticFiles

from .hooks import SESSION_KEY, USERS, DemoHooks

__all__ = ["ELEMENTS_DIR", "HOST", "SESSION_COOKIE", "create_host", "main"]

HOST = "127.0.0.1"
SESSION_COOKIE = "os_demo_session"
PROJECT_DIR = Path(__file__).resolve().parents[2]
STATIC_DIR = PROJECT_DIR / "static"
# The standalone <os-timeline> bundle, built by `just build` (Bryntum and @open-scheduler/core included).
ELEMENTS_DIR = PROJECT_DIR.parents[1] / "js" / "elements" / "dist" / "standalone"
BUNDLE = "os-elements.js"


class Login(BaseModel):
    user: str


class SessionOut(BaseModel):
    user: User | None
    users: list[User]


def create_host(database_url: str, *, elements_dir: Path) -> FastAPI:
    """The demo app. Run the migrations first (`main` does)."""
    hooks = DemoHooks()
    host = FastAPI(title="Open Scheduler demo host", openapi_url=None, docs_url=None, redoc_url=None)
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

    host.mount("/scheduler", create_app(database_url, hooks))
    host.mount("/elements", StaticFiles(directory=elements_dir, check_dir=False), name="elements")
    return host


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="demo-host", description=f"Serve the Open Scheduler demo on http://{HOST} (demo login, not secure)."
    )
    parser.add_argument("--db", default="demo.db", help="SQLite file, created if missing (default: demo.db)")
    parser.add_argument("--port", type=int, default=8000, help="port (default: 8000)")
    args = parser.parse_args(argv)
    if not (ELEMENTS_DIR / BUNDLE).is_file():
        print(
            f"The <os-timeline> bundle is missing ({ELEMENTS_DIR / BUNDLE}). Build it first: just build",
            file=sys.stderr,
        )
        return 1
    url = f"sqlite:///{Path(args.db).resolve()}"
    database = Database(url)
    migrate(database.engine)
    database.engine.dispose()
    print(f"Open Scheduler demo: http://{HOST}:{args.port}/ (demo login, not secure)", flush=True)
    uvicorn.run(create_host(url, elements_dir=ELEMENTS_DIR), host=HOST, port=args.port)
    return 0


if __name__ == "__main__":
    sys.exit(main())
