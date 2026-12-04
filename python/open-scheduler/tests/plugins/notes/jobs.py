"""The notes plugin's job kind and event handler (M4 spec §4): `notes.remind` adds the note "reminder" to the booking in
its payload, in a lane per booking; `notes.audit` notes who approved or declined a booking, and their comment."""

import uuid
from datetime import timedelta
from typing import Any

from open_scheduler.plugins import EventHandler, Handling, JobKind, Running

from .models import Note

__all__ = ["AUDIT", "REMIND"]


def _remind(running: Running) -> None:
    session = running.session
    with session.write() as s:
        s.add(Note(booking_id=uuid.UUID(running.job.payload["booking_id"]), author=session.user.id, text="reminder"))


def _booking(payload: dict[str, Any]) -> str:
    return payload["booking_id"]


REMIND = JobKind("notes.remind", _remind, retries=(timedelta(minutes=1),), lane=_booking)


def _audit(handling: Handling) -> None:
    event, session = handling.event, handling.session
    verb = "approved" if event.type == "booking.approved" else "declined"
    text = f"{event.actor} {verb} this booking" + (f": {event.comment}" if event.comment else "")
    with session.write() as s:
        s.add(Note(booking_id=event.subject_id, author=session.user.id, text=text))


AUDIT = EventHandler("notes.audit", _audit, events=("booking.approved", "booking.declined"))
