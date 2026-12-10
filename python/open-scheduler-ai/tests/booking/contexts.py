"""Booking contexts built directly, for tests of the draft that need no database."""

import uuid
from datetime import UTC, datetime
from typing import Any, Final

from open_scheduler.schemas import WorkspaceOut
from open_scheduler_ai.booking.context import BookableResource, BookableType, BookingContext

NOW: Final = datetime(2026, 12, 10, 9, 0, tzinfo=UTC)
DAY: Final = "t-day"
HALF: Final = "t-half"
TIMED: Final = "t-timed"
ANY: Final = "t-any"
OWN: Final = "r-own"
SCOPE: Final = "r-scope"
ROOM: Final = "r-room"
REFUSED: Final = "r-refused"


def context(
    zone: str = "Europe/Berlin", *, step: int = 30, own: bool = True, now: datetime = NOW, **kinds: Any
) -> BookingContext:
    workspace = WorkspaceOut(
        id=uuid.uuid4(),
        name="Lab",
        time_zone=zone,
        description=None,
        metadata={},
        external_id=None,
        created_at=NOW,
        updated_at=NOW,
    )
    types = (
        BookableType(DAY, "Project", "day", 30, True, 4.0),
        BookableType(HALF, "Vacation", "half_day", 30, False, None),
        BookableType(TIMED, "Booking", "minute", kinds.get("minute_step", step), False, None),
        BookableType(ANY, "Free", "any", 1, False, None),
    )
    resources = (
        *((BookableResource(OWN, "Anna", "Person", 8.0, "h/day", True, ()),) if own else ()),
        BookableResource(SCOPE, "Microscope", "Instrument", None, None, False, ()),
        BookableResource(ROOM, "Big room", "Room", None, None, False, ()),
        BookableResource(REFUSED, "Laser", "Instrument", None, None, False, (TIMED,)),
    )
    return BookingContext(
        workspace=workspace,
        now=now.astimezone(__import__("zoneinfo").ZoneInfo(zone)),
        types=types,
        resources=resources,
        own=OWN if own else None,
        shortened=0,
    )


def answer(**changes: Any) -> dict[str, Any]:
    """An answer with every key, nothing chosen, changed by `changes`."""
    return {
        "booking_type": None,
        "resources": [],
        "start": None,
        "end": None,
        "start_half": None,
        "end_half": None,
        "repeat": None,
        "tentative": False,
        "description": None,
        "question": None,
        "choices": [],
        **changes,
    }


def repeat(**changes: Any) -> dict[str, Any]:
    return {"freq": "weekly", "interval": 1, "by_day": [], "month_day": None, "until": None, "count": None, **changes}
