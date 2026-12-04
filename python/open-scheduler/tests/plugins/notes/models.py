"""The notes plugin's tables (M4 spec §6)."""

import uuid
from datetime import datetime

from sqlalchemy import ForeignKeyConstraint, Index, String, Text, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from open_scheduler.ids import uuid7
from open_scheduler.storage import Base, Record, SystemTable
from open_scheduler.storage.base import utcnow
from open_scheduler.storage.types import UTCDateTime


class Note(Record, Base):
    """A note on a booking: the tenant filter covers it, and the database deletes it with its booking."""

    __tablename__ = "osp_notes_note"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id", "booking_id"], ["os_booking.tenant_id", "os_booking.id"], ondelete="CASCADE"
        ),
        Index("ix_osp_notes_note_booking", "tenant_id", "booking_id"),
    )

    booking_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    author: Mapped[str] = mapped_column(String(255))
    text: Mapped[str] = mapped_column(Text)


class Share(SystemTable, Base):
    """A note shared by link, read without a tenant: outside the tenant filter."""

    __tablename__ = "osp_notes_share"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid7)
    token: Mapped[str] = mapped_column(String(64), unique=True)
    text: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
