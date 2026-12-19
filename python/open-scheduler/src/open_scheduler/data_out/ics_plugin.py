"""The built-in `ics` plugin (M4 spec §12): calendar feeds, which calendar apps subscribe to by URL and which are read
as their owner. The feeds' settings, tables and signed-in routes are in `ics_feeds`, the public route that reads a
feed in `ics_fetch`, the format in `ics_format`, the texts in `ics_texts`."""

from pathlib import Path
from typing import Any, cast

from sqlalchemy import CursorResult, delete, func, select
from sqlalchemy.orm import Session

from ..hooks import Hooks, UserLookup
from ..plugins import PluginRoutes, PurgeContext, hookimpl
from .ics_feeds import IcsFeed, IcsSecret, IcsSettings, feed_routes
from .ics_fetch import fetch_routes
from .ics_texts import MESSAGES

__all__ = ["MESSAGES", "IcsPlugin"]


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
        return PluginRoutes(router=feed_routes(self.settings), public=fetch_routes(self.settings))

    @hookimpl
    def purge_user(self, context: PurgeContext, user_id: str) -> int:
        """The user's feeds go, with their secrets: their addresses are 404 at once (M7 spec §3.6)."""
        s = context.session
        owned = IcsFeed.tenant_id == context.tenant_id, IcsFeed.owner == user_id
        count = s.scalar(select(func.count()).select_from(IcsFeed).where(*owned)) or 0
        s.execute(delete(IcsSecret).where(IcsSecret.tenant_id == context.tenant_id, IcsSecret.owner == user_id))
        s.execute(delete(IcsFeed).where(*owned).execution_options(synchronize_session=False))
        return count

    @hookimpl
    def purge_tenant(self, context: PurgeContext, tenant_id: str) -> int:
        """The tenant's feeds go, with their secrets (M10 spec §3.14)."""
        s = context.session
        secrets = cast(CursorResult[Any], s.execute(delete(IcsSecret).where(IcsSecret.tenant_id == tenant_id)))
        feeds = cast(
            CursorResult[Any],
            s.execute(
                delete(IcsFeed).where(IcsFeed.tenant_id == tenant_id).execution_options(synchronize_session=False)
            ),
        )
        return secrets.rowcount + feeds.rowcount

    def revoke_addresses(self, s: Session, user_id: str, tenant_id: str | None = None) -> int:
        """Ends the addresses of every feed `user_id` owns, in the host's own write transaction `s` on the library's
        database; the feeds stay, and their owner gets new addresses by rotating them. In every tenant, or in
        `tenant_id` alone: a host whose user ids are unique only within a tenant names it, or it would end another
        person's. A host calls it where it ends a person's other standing credentials, such as their API tokens on a
        password reset or when their account is disabled. The number of addresses
        ended."""
        owned = [IcsSecret.owner == user_id]
        if tenant_id is not None:
            owned.append(IcsSecret.tenant_id == tenant_id)
        done = s.execute(delete(IcsSecret).where(*owned).execution_options(synchronize_session=False))
        return cast(CursorResult[Any], done).rowcount

    @hookimpl
    def messages(self) -> dict[str, dict[str, str]]:
        return {locale: dict(words) for locale, words in MESSAGES.items()}
