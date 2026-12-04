"""The notes plugin's routes (M4 spec §3): notes on a booking for signed-in users, and a public link to a shared
note."""

import secrets
import uuid
from typing import Annotated

from fastapi import Path
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from open_scheduler.errors import NotFound
from open_scheduler.plugins import Public, Session, public_router, router

from .models import Note, Share

__all__ = ["public", "signed_in"]

signed_in = router()
public = public_router()

Token = Annotated[str, Path(pattern=r"^[A-Za-z0-9_-]{1,64}$")]


class NoteIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str = Field(min_length=1, max_length=2000)


class NoteOut(BaseModel):
    id: uuid.UUID
    booking_id: uuid.UUID
    author: str
    text: str


class ShareOut(BaseModel):
    token: str


class SharedOut(BaseModel):
    text: str


def _out(note: Note) -> NoteOut:
    return NoteOut(id=note.id, booking_id=note.booking_id, author=note.author, text=note.text)


@signed_in.get("/bookings/{booking_id}/notes")
def list_notes(session: Session, booking_id: uuid.UUID) -> list[NoteOut]:
    """The booking's notes: 404 for a booking that doesn't exist, 403 for one the user may not see."""
    session.bookings.get(booking_id)
    with session.read() as s:
        return [_out(note) for note in s.scalars(select(Note).where(Note.booking_id == booking_id).order_by(Note.id))]


@signed_in.post("/bookings/{booking_id}/notes", status_code=201)
def add_note(session: Session, booking_id: uuid.UUID, body: NoteIn) -> NoteOut:
    """Asks `notes.add` about the booking: 403 unless the user holds the permission and may see the booking."""
    booking = session.bookings.get(booking_id)
    session.authorize("notes.add", booking)
    with session.write() as s:
        note = Note(booking_id=booking.id, author=session.user.id, text=body.text)
        s.add(note)
        s.flush()
        return _out(note)


@signed_in.post("/notes/{note_id}/share", status_code=201)
def share_note(session: Session, note_id: uuid.UUID) -> ShareOut:
    """A link anyone can read the note at, without signing in."""
    with session.read() as s:
        note = s.get(Note, note_id)
        if note is None:
            raise NotFound(f"note {note_id} not found")
        booking_id, text = note.booking_id, note.text
    session.bookings.get(booking_id)  # 403 for a note on a booking the user may not see
    with session.write() as s:
        share = Share(token=secrets.token_urlsafe(24), text=text)
        s.add(share)
        return ShareOut(token=share.token)


@public.get("/shared/{token}")
def read_shared(scheduler: Public, token: Token) -> SharedOut:
    with scheduler.system_read() as s:
        text = s.scalars(select(Share.text).where(Share.token == token)).first()
    if text is None:
        raise NotFound("no note is shared at this link")
    return SharedOut(text=text)
