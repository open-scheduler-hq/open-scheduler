"""What the plugin's daily reminders share: counting working days, telling the plugin's own reminders from another's,
and which tenants have a product."""

import uuid
from datetime import date, timedelta
from typing import Final

from sqlalchemy import select
from sqlalchemy.engine import Engine

from open_scheduler.plugins import NoticeContext
from open_scheduler.schemas import EventOut
from open_scheduler.storage.models import Workspace

__all__ = ["MOST", "own_reminder", "resource_names", "tenants_with", "working_days_between"]

MOST: Final = 500  # reminders a run; the rest the next day
PLUGIN_ACTOR: Final = "plugin:products"


def working_days_between(start: date, end: date) -> int:
    """The Mondays to Fridays after `start`, up to and including `end` (public holidays count as working days)."""
    if end <= start:
        return 0
    days = (end - start).days
    weeks, rest = divmod(days, 7)
    count = weeks * 5
    for offset in range(1, rest + 1):
        if (start + timedelta(days=offset + weeks * 7)).weekday() < 5:
            count += 1
    return count


def own_reminder(event: EventOut) -> bool:
    """Whether this plugin made the event: a notice kind answers only for its own reminders."""
    return event.actor == PLUGIN_ACTOR or event.via == "products"


def resource_names(context: NoticeContext) -> str:
    """The names of the resources of the booking the event is about."""
    ids = {uuid.UUID(str(r["resource_id"])) for r in context.event.data.get("resources", []) if r.get("resource_id")}
    return ", ".join(sorted(r.name for r in context.session.resources.get_many(ids).values()))


def tenants_with(engine: Engine, product: str) -> list[str]:
    with engine.connect() as connection:
        found = select(Workspace.tenant_id).where(Workspace.product == product).distinct()
        return sorted(connection.scalars(found))
