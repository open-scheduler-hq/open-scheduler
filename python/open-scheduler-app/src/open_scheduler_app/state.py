"""What the app is made of (part C plan, Task 7): its settings, its one database, the library's scheduler, the
throttle, the outbox and the clock, what its start found (decision 18), and how it reaches SMTP servers and identity
providers (part E). Routes, hooks, jobs and housekeeping read it."""

import ssl
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime
from typing import Final

from starlette.applications import Starlette
from starlette.requests import HTTPConnection

from open_scheduler.identity import default_fetch
from open_scheduler.plugins import Plugins
from open_scheduler.service import Scheduler
from open_scheduler.storage import Database

from .clock import Clock
from .mail.config import SavedSmtp
from .oidc.discovery import Discovered
from .oidc.fetch import Fetch
from .outbox import Outbox
from .secrets import SecretBox
from .settings import AppSettings
from .throttle import Throttle

__all__ = ["STATE_KEY", "AppState", "Started", "app_state", "state_of"]

STATE_KEY: Final = "open_scheduler_app"


class Started:
    """What the start found: the secret box once the database was ready and the key checked (`box`), and whether the
    app is being served (`serving`, set by its lifespan, so that a start finished later starts the worker)."""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.box: SecretBox | None = None
        self.serving = False
        self.cleaned_at: datetime | None = None  # the housekeeping's last clean-up
        self.refused: str | None = None  # why the last try to finish the start failed, logged once
        self.setup_code: str | None = None  # the setup code this process made and logs until setup is done


@dataclass(frozen=True)
class AppState:
    settings: AppSettings
    database: Database
    scheduler: Scheduler
    migrations: Plugins  # every plugin whose tables the app migrates (as the engine's `db upgrade`)
    throttle: Throttle
    outbox: Outbox
    clock: Clock
    started: Started = field(default_factory=Started)
    tls: Callable[[], ssl.SSLContext] = field(default=ssl.create_default_context)  # SMTP's TLS (decision 5)
    fetch: Fetch = field(default=default_fetch)  # how the app reaches identity providers (decision 13)
    saved_smtp: SavedSmtp = field(default_factory=SavedSmtp)  # the instance admin's, cached (decision 9)
    monotonic: Callable[[], float] = field(default=time.monotonic)  # how often providers are fetched (decision 12)
    discovered: Discovered = field(default_factory=Discovered)  # each provider's document and keys (decision 12)

    @property
    def ready(self) -> bool:
        """Whether the start finished: the database migrated, the key loaded and checked."""
        return self.started.box is not None

    @property
    def box(self) -> SecretBox:
        found = self.started.box
        if found is None:
            raise RuntimeError("the app hasn't started: its database needs `open-scheduler app migrate`")
        return found


def app_state(app: Starlette) -> AppState:
    """The state of an app `create_app` built (or of its own API, which it's mounted with)."""
    found: object = getattr(app.state, STATE_KEY, None)
    if not isinstance(found, AppState):
        raise TypeError("not an app open_scheduler_app.create_app built")
    return found


def state_of(connection: HTTPConnection) -> AppState:
    """The state of the app a request reached."""
    return app_state(connection.app)
