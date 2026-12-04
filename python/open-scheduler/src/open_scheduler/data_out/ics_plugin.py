"""The built-in `ics` plugin (M4 spec §12): calendar feeds, which calendar apps subscribe to by URL and which are read
as their owner. The feeds' settings, tables and routes are in `ics_feeds`, the format in `ics_format`."""

from collections.abc import Mapping
from pathlib import Path

from fastapi import APIRouter

from ..errors import NotFound
from ..hooks import Hooks, UserLookup
from ..plugins import PluginRoutes, hookimpl, public_router
from .ics_feeds import FEED_ROUTE, IcsSettings, feed_routes

__all__ = ["MESSAGES", "IcsPlugin"]

MESSAGES: Mapping[str, Mapping[str, str]] = {
    "en": {
        "ics.busy": "Busy",
        "ics.private": "Private",
        "ics.private_not_allowed": "This server doesn't let calendar feeds include private bookings.",
        "ics.too_many_feeds": "You have {max, number} calendar feeds, the most there may be. Delete one to make "
        "another.",
    },
    "de": {
        "ics.busy": "Belegt",
        "ics.private": "Privat",
        "ics.private_not_allowed": "Dieser Server lässt keine privaten Buchungen in Kalender-Feeds zu.",
        "ics.too_many_feeds": "Sie haben {max, number} Kalender-Feeds, mehr sind nicht möglich. Löschen Sie einen, "
        "um einen neuen anzulegen.",
    },
}


def _public_routes() -> APIRouter:
    public = public_router()

    @public.get("/f/{secret}.ics", name=FEED_ROUTE, operation_id=FEED_ROUTE)
    def fetch(secret: str) -> None:
        """A feed, by the secret in its address (§12.4)."""
        raise NotFound("Feed not found")

    return public


class IcsPlugin:
    """Calendar feeds (M4 spec §12), with the settings of §12.7 (`IcsSettings`): `ValueError` for a window of more
    than 400 days, and for limits below 1. Without the host's `get_user`, it leaves itself out."""

    OPEN_SCHEDULER_NAME = "ics"
    OPEN_SCHEDULER_REQUIRES = ">=0.1.0.dev0,<0.2"  # it ships with the core: a new minor version updates both

    def __init__(
        self,
        past_days: int = 30,
        future_days: int = 365,
        max_events: int = 5_000,
        max_feeds_per_user: int = 50,
        allow_private: bool = False,
    ) -> None:
        self.settings = IcsSettings(past_days, future_days, max_events, max_feeds_per_user, allow_private)

    @hookimpl
    def unavailable(self, hooks: Hooks) -> str | None:
        if isinstance(hooks, UserLookup):
            return None
        return "the host's hooks have no get_user method, and a feed is read as its owner (M4 spec §12.6)"

    @hookimpl
    def migrations(self) -> Path:
        return Path(__file__).with_name("ics_migrations")

    @hookimpl
    def api_routes(self) -> PluginRoutes:
        return PluginRoutes(router=feed_routes(self.settings), public=_public_routes())

    @hookimpl
    def messages(self) -> dict[str, dict[str, str]]:
        return {locale: dict(words) for locale, words in MESSAGES.items()}
