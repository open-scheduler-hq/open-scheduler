"""The ASGI site (M6 spec §5; part C plan, decision 2): a small dispatcher in front of three apps.

- `/scheduler` and below: Open Scheduler's API. Its `root_path` grows by `/scheduler` and the path stays whole, as
  Starlette's `Mount` does, so the URLs the API makes (a calendar feed's, for one) hold the mount.
- `/elements/`: the elements' bundle (`js/elements/dist/standalone`, made by `just build`).
- everything else: Django, with its static files (the admin's CSS) served from Django's finders. In production,
  `collectstatic` and the proxy in front serve those instead.

The lifespan is the dispatcher's own (Django's handler refuses it): it starts Open Scheduler's worker, and at the end
closes the live streams and lets running jobs finish.
"""

import asyncio
import os
from pathlib import Path
from typing import Final, cast

from fastapi import FastAPI
from open_scheduler.api import create_app, scheduler_of
from open_scheduler.service import Scheduler
from starlette.applications import Starlette
from starlette.routing import Mount
from starlette.staticfiles import StaticFiles
from starlette.types import ASGIApp, Receive, Scope, Send

import scheduler_site
from scheduler_site.hooks import DjangoHooks

__all__ = ["BUNDLE", "ELEMENTS_DIR", "PREFIX", "SchedulerSite", "build_site"]

PREFIX: Final = "/scheduler"
ELEMENTS_DIR: Final = scheduler_site.EXAMPLE_DIR.parents[1] / "js" / "elements" / "dist" / "standalone"
BUNDLE: Final = "os-elements.js"
JOBS_GRACE_SECONDS: Final = 30.0  # at the end, how long running jobs get to finish


class SchedulerSite:
    """The ASGI app: `api` is Open Scheduler's, `scheduler` its `Scheduler`."""

    def __init__(self, api: FastAPI, *, django: ASGIApp, elements: ASGIApp, run_jobs: bool) -> None:
        self.api = api
        self.scheduler: Scheduler = scheduler_of(api)
        self.django = django
        self.elements = elements
        self.run_jobs = run_jobs

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "lifespan":
            await self._lifespan(receive, send)
            return
        root: str = scope.get("root_path", "")
        path: str = scope["path"]
        route = path[len(root) :] if root and path.startswith(root) else path
        if route == PREFIX or route.startswith(f"{PREFIX}/"):
            await self.api({**scope, "root_path": root + PREFIX}, receive, send)
        elif route.startswith("/elements/"):
            await self.elements(scope, receive, send)
        else:
            await self.django(scope, receive, send)

    async def _lifespan(self, receive: Receive, send: Send) -> None:
        while True:
            message = await receive()
            if message["type"] == "lifespan.startup":
                try:
                    if self.run_jobs:
                        self.scheduler.start_worker()  # so jobs run without waiting for the API's first request
                except Exception as error:
                    await send({"type": "lifespan.startup.failed", "message": str(error)})
                    return
                await send({"type": "lifespan.startup.complete"})
            elif message["type"] == "lifespan.shutdown":
                self.scheduler.hub.close()  # open streams end with `restart`
                await asyncio.to_thread(self.scheduler.stop_worker, JOBS_GRACE_SECONDS)
                await send({"type": "lifespan.shutdown.complete"})
                return


def build_site(
    database_url: str | None = None, *, elements_dir: Path = ELEMENTS_DIR, run_jobs: bool = True
) -> SchedulerSite:
    """The site on `database_url` (default: the example's SQLite file, `EXAMPLE_DB`). `run_jobs`: start Open
    Scheduler's worker in the lifespan."""
    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "scheduler_site.settings")
    from django.contrib.staticfiles.handlers import ASGIStaticFilesHandler
    from django.core.asgi import get_asgi_application  # sets Django up

    django = cast(ASGIApp, ASGIStaticFilesHandler(get_asgi_application()))
    api = create_app(database_url or scheduler_site.database_url(), DjangoHooks(), run_jobs=False)
    elements = Starlette(routes=[Mount("/elements", app=StaticFiles(directory=elements_dir, check_dir=False))])
    return SchedulerSite(api, django=django, elements=elements, run_jobs=run_jobs)
