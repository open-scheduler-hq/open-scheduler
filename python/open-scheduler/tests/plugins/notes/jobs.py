"""The notes plugin's job kind (M4 spec §4.1): `notes.remind` adds the note "reminder" to the booking in its payload,
in a lane per booking."""

import uuid
from datetime import timedelta
from typing import Any

from open_scheduler.plugins import JobKind, Running

from .models import Note

__all__ = ["REMIND"]


def _remind(running: Running) -> None:
    session = running.session
    with session.write() as s:
        s.add(Note(booking_id=uuid.UUID(running.job.payload["booking_id"]), author=session.user.id, text="reminder"))


def _booking(payload: dict[str, Any]) -> str:
    return payload["booking_id"]


REMIND = JobKind("notes.remind", _remind, retries=(timedelta(minutes=1),), lane=_booking)
