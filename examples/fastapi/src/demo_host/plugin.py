"""The demo's plugin (M4 spec, part A): comments on bookings, as a plugin of your own would add them.

- **A table** of its own, `osp_demo_comment`, in a migration history of its own (`plugin_migrations/`). Its key to
  the booking cascades, so the database deletes a booking's comments with the booking.
- **Routes** under `/v1/plugins/demo/`: `GET /bookings/{booking_id}/comments` for anyone who may see the booking, and
  `POST` there to add one, which asks the action `demo.comment`.
- **A permission**, `demo.comment`, in the member, planner, approver and admin presets (and owner, which has every
  permission). A tenant whose roles predate the plugin gets it with `POST /v1/roles/presets`.
- **An action**, `demo.comment`: the user holds the permission and may see the booking.
- **An event handler**, `demo.decisions`, run by the worker: it comments on a booking when someone approves or
  declines it. It hears each event at least once, so it keeps the event's id and comments once.

The demo host and `demo-seed` run it. A worker of its own, and the migrations, name it:

    uv run open-scheduler db upgrade --plugin demo_host.plugin:plugin
    uv run open-scheduler worker --plugin demo_host.plugin:plugin
"""

import uuid
from dataclasses import replace
from datetime import datetime
from pathlib import Path

from open_scheduler.errors import NotFound
from open_scheduler.hooks import AuthCheck
from open_scheduler.permissions import decide
from open_scheduler.plugins import Action, EventHandler, Handling, Permission, PluginRoutes, Session, hookimpl, router
from open_scheduler.storage import Base, Record
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import ForeignKeyConstraint, Index, String, Text, UniqueConstraint, Uuid, select
from sqlalchemy.orm import Mapped, mapped_column

__all__ = ["Comment", "CommentIn", "CommentOut", "DemoPlugin", "plugin"]


class Comment(Record, Base):
    """A comment on a booking. The tenant filter covers it, and the database deletes it with its booking."""

    __tablename__ = "osp_demo_comment"
    __table_args__ = (
        ForeignKeyConstraint(
            ["tenant_id", "booking_id"], ["os_booking.tenant_id", "os_booking.id"], ondelete="CASCADE"
        ),
        Index("ix_osp_demo_comment_booking", "tenant_id", "booking_id"),
        UniqueConstraint("tenant_id", "event_id"),  # the handler's: one comment per event
    )

    booking_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    author: Mapped[str] = mapped_column(String(255))  # a user's id, or `plugin:demo` for the handler's
    text: Mapped[str] = mapped_column(Text)
    event_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, nullable=True)  # the event the handler commented on


class CommentIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str = Field(min_length=1, max_length=2000)


class CommentOut(BaseModel):
    id: uuid.UUID
    booking_id: uuid.UUID
    author: str
    text: str
    created_at: datetime


routes = router()


def _out(comment: Comment) -> CommentOut:
    return CommentOut(
        id=comment.id,
        booking_id=comment.booking_id,
        author=comment.author,
        text=comment.text,
        created_at=comment.created_at,
    )


@routes.get("/bookings/{booking_id}/comments")
def list_comments(session: Session, booking_id: uuid.UUID) -> list[CommentOut]:
    """The booking's comments, oldest first: 404 for a booking that doesn't exist, 403 for one the user may not see."""
    session.bookings.get(booking_id)
    with session.read() as s:
        found = s.scalars(select(Comment).where(Comment.booking_id == booking_id).order_by(Comment.id))
        return [_out(comment) for comment in found]


@routes.post("/bookings/{booking_id}/comments", status_code=201)
def add_comment(session: Session, booking_id: uuid.UUID, body: CommentIn) -> CommentOut:
    """Asks `demo.comment` about the booking: 403 unless the user holds the permission and may see the booking."""
    booking = session.bookings.get(booking_id)
    session.authorize("demo.comment", booking)
    with session.write() as s:
        comment = Comment(booking_id=booking.id, author=session.user.id, text=body.text)
        s.add(comment)
        s.flush()
        return _out(comment)


COMMENT = Permission("demo.comment", presets=("member", "planner", "approver", "admin"))


def may_comment(check: AuthCheck) -> bool:
    """The rule of `demo.comment`, which `decide()` applies: the user holds the permission, and `decide()` lets them
    see the booking (`booking.view`, a core action, on the same check)."""
    return "demo.comment" in check.permissions and decide(replace(check, action="booking.view"))


COMMENTING = Action("demo.comment", may_comment)


def _comment_on_decision(handling: Handling) -> None:
    """`<user> approved this booking`, or declined. Once per event, though a handler may hear one twice; nothing for a
    booking deleted since. Not the decision's comment: everyone who may see the booking reads these comments, and the
    core shows that one only to those involved and to approvers (M3 spec), in the booking's history."""
    event, session = handling.event, handling.session
    try:
        session.bookings.get(event.subject_id)
    except NotFound:
        return
    verb = "approved" if event.type == "booking.approved" else "declined"
    text = f"{event.actor} {verb} this booking"
    with session.write() as s:
        if s.scalar(select(Comment.id).where(Comment.event_id == event.id)) is None:
            s.add(Comment(booking_id=event.subject_id, author=session.user.id, text=text, event_id=event.id))


DECISIONS = EventHandler("demo.decisions", _comment_on_decision, events=("booking.approved", "booking.declined"))


class DemoPlugin:
    OPEN_SCHEDULER_NAME = "demo"
    OPEN_SCHEDULER_REQUIRES = ">=0.1.0.dev0,<0.2"  # the core versions it works with
    OPEN_SCHEDULER_VERSION = "0.1.0"  # its own; an installed plugin's defaults to its distribution's

    @hookimpl
    def migrations(self) -> Path:
        return Path(__file__).parent / "plugin_migrations"

    @hookimpl
    def api_routes(self) -> PluginRoutes:
        return PluginRoutes(router=routes)

    @hookimpl
    def permissions(self) -> list[Permission]:
        return [COMMENT]

    @hookimpl
    def actions(self) -> list[Action]:
        return [COMMENTING]

    @hookimpl
    def event_handlers(self) -> list[EventHandler]:
        return [DECISIONS]


plugin = DemoPlugin()
