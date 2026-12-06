"""The demo's plugin (M4 spec): comments on bookings (part A), a field type and a rule kind (part B), and a template
(part E), as a plugin of your own would add them.

- **A table** of its own, `osp_demo_comment`, in a migration history of its own (`plugin_migrations/`). Its key to
  the booking cascades, so the database deletes a booking's comments with the booking.
- **Routes** under `/v1/plugins/demo/`: `GET /bookings/{booking_id}/comments` for anyone who may see the booking, and
  `POST` there to add one, which asks the action `demo.comment`.
- **A permission**, `demo.comment`, in the member, planner, approver and admin presets (and owner, which has every
  permission). A tenant whose roles predate the plugin gets it with `POST /v1/roles/presets`.
- **An action**, `demo.comment`: the user holds the permission and may see the booking.
- **An event handler**, `demo.decisions`, run by the worker: it comments on a booking when someone approves or
  declines it. It hears each event at least once, so it keeps the event's id and comments once.
- **A field type**, `demo.ticket`: a ticket such as `ABC-123`. Each field's `pattern` setting says what a ticket looks
  like (`A+-9+`: capital letters, a dash, digits). An admin writes it, so it's no regular expression, which an admin
  could make slow or huge, but a pattern that one pass matches. Projects' Allocation type has a `ticket` field.
- **A rule kind**, `demo.weekdays`: bookings only on some weekdays (`days`), in the workspace's zone. Like the core's
  rules, it looks only at what a change moves. On-call's shifts lie on Saturdays and Sundays.
- **Texts** for its codes, in English and German, which `GET /v1/plugins?locale=` gives clients.
- **A template**, `demo.meeting_rooms` (`templates/meeting_rooms.json`): two rooms in office hours, a Meeting type in
  half hours of at most 4 hours, `member` for everyone, and two sample meetings in the next days. Its `seats` parameter
  is each room's capacity. `POST /v1/templates/apply` makes a workspace of it; `demo-seed` makes "Meeting rooms".

The demo host and `demo-seed` run it. A worker of its own, and the migrations, name it:

    uv run open-scheduler db upgrade --plugin demo_host.plugin:plugin
    uv run open-scheduler worker --plugin demo_host.plugin:plugin
"""

import uuid
from collections.abc import Callable
from dataclasses import replace
from datetime import datetime, timedelta
from pathlib import Path
from typing import Literal
from zoneinfo import ZoneInfo

from open_scheduler.errors import NotFound
from open_scheduler.hooks import AuthCheck
from open_scheduler.permissions import decide
from open_scheduler.plugins import (
    Action,
    CustomFieldType,
    EventHandler,
    Handling,
    Permission,
    PluginRoutes,
    RuleCheck,
    RuleKind,
    RuleViolation,
    Session,
    Template,
    hookimpl,
    router,
)
from open_scheduler.storage import Base, Record
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import ForeignKeyConstraint, Index, String, Text, UniqueConstraint, Uuid, select
from sqlalchemy.orm import Mapped, mapped_column

__all__ = [
    "MEETING_ROOMS",
    "MESSAGES",
    "TICKET",
    "WEEKDAYS",
    "Comment",
    "CommentIn",
    "CommentOut",
    "DemoPlugin",
    "TicketSettings",
    "WeekdayParams",
    "plugin",
]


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


# --- part B: a field type, a rule kind, and their texts ---------------------------------------------------------------

MAX_TICKET = 100  # characters

# What `A` and `9` stand for in a ticket's pattern; any other character stands for itself.
CLASSES: dict[str, Callable[[str], bool]] = {
    "A": lambda char: "A" <= char <= "Z",  # a capital letter
    "9": lambda char: "0" <= char <= "9",  # a digit
}


def _fits(token: str, char: str) -> bool:
    """Whether `char` is what one character of a pattern stands for."""
    test = CLASSES.get(token)
    return test(char) if test else char == token


class TicketSettings(BaseModel):
    """A ticket field's settings: `pattern`, what a whole ticket looks like. `A` stands for a capital letter, `9` for a
    digit, a `+` after either for one or more of them, and any other character for itself: `A+-9+` describes
    `ABC-123`. An admin writes it, so it isn't a regular expression, which some patterns make slow or huge to compile
    or to match. A run can't be followed by what it would take, so one pass matches every pattern."""

    model_config = ConfigDict(extra="forbid")

    pattern: str = Field(default="A+-9+", min_length=1, max_length=40)

    @field_validator("pattern")
    @classmethod
    def _one_pass(cls, value: str) -> str:
        for at, char in enumerate(value):
            if char == "+" and (at == 0 or value[at - 1] not in CLASSES):
                raise ValueError("a + follows A or 9 only")
            if at >= 2 and value[at - 1] == "+" and _fits(value[at - 2], char):
                raise ValueError(f"{value[at - 2]}+ would take the {char} after it")
        return value


def _matches(pattern: str, value: str) -> bool:
    """Whether `pattern` describes the whole `value`, in one pass: a run takes all it can, since what follows it can't
    take any of that."""
    at = i = 0
    while i < len(pattern):
        token, run = pattern[i], pattern[i + 1 : i + 2] == "+"
        if at == len(value) or not _fits(token, value[at]):
            return False
        at += 1
        while run and at < len(value) and _fits(token, value[at]):
            at += 1
        i += 2 if run else 1
    return at == len(value)


def check_ticket(value: object, settings: TicketSettings) -> tuple[str, dict[str, object]] | None:
    """A string of at most 100 characters that the pattern describes as a whole."""
    if isinstance(value, str) and len(value) <= MAX_TICKET and _matches(settings.pattern, value):
        return None
    return "demo.ticket.invalid", {"pattern": settings.pattern}


TICKET = CustomFieldType("demo.ticket", check_ticket, TicketSettings)

Day = Literal["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
DAYS: tuple[Day, ...] = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")


class WeekdayParams(BaseModel):
    """A weekdays rule's params: `days`, the weekdays its bookings may touch, kept in week order."""

    model_config = ConfigDict(extra="forbid")

    days: list[Day] = Field(min_length=1, max_length=7)

    @field_validator("days")
    @classmethod
    def _in_week_order(cls, value: list[Day]) -> list[Day]:
        return sorted(set(value), key=DAYS.index)


def check_weekdays(rule: RuleCheck) -> list[RuleViolation]:
    """Every day the booking touches, in the workspace's zone, is one of `days`. Like the core's rules, it looks only
    at what the change moves: an update that keeps the type and the times passes, so a booking made before the rule,
    or saved with `override_rules`, can still get a new description."""
    check = rule.booking
    candidate, stored = check.candidate, check.stored
    if (
        stored is not None
        and stored.booking_type_id == candidate.booking_type_id
        and (stored.start, stored.end) == (candidate.start, candidate.end)
    ):
        return []
    params: WeekdayParams = rule.params
    zone = ZoneInfo(check.time_zone)
    day = candidate.start.astimezone(zone).date()
    last = (candidate.end - timedelta(microseconds=1)).astimezone(zone).date()
    allowed = {DAYS.index(name) for name in params.days}
    for _ in range(7):  # a week touches every weekday
        if day.weekday() not in allowed:
            return [RuleViolation("demo.weekdays.outside", {"days": list(params.days)}, ("start",))]
        if day >= last:
            break
        day += timedelta(days=1)
    return []


WEEKDAYS = RuleKind("demo.weekdays", WeekdayParams, check_weekdays)

_DAY_NAMES = {
    "en": ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"),
    "de": ("Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag"),
}


def _days(locale: str) -> dict[str, str]:
    """A text per weekday code: the UI reads each item of a list param as `<code>.<param>.<item>` (M4 spec §9.3), so
    `{"days": ["sat", "sun"]}` reads "Saturday and Sunday"."""
    return {f"demo.weekdays.outside.days.{day}": name for day, name in zip(DAYS, _DAY_NAMES[locale], strict=True)}


# Every code the plugin answers with, in English (which every locale falls back to) and German.
MESSAGES: dict[str, dict[str, str]] = {
    "en": {
        "demo.ticket.invalid": "A ticket looks like ABC-123",
        "demo.weekdays.outside": "On-call shifts only on {days}",
        **_days("en"),
    },
    "de": {
        "demo.ticket.invalid": "Ein Ticket sieht so aus: ABC-123",
        "demo.weekdays.outside": "Bereitschaft nur am {days}",
        **_days("de"),
    },
}


MEETING_ROOMS = "demo.meeting_rooms"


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

    @hookimpl
    def field_types(self) -> list[CustomFieldType]:
        return [TICKET]

    @hookimpl
    def rule_kinds(self) -> list[RuleKind]:
        return [WEEKDAYS]

    @hookimpl
    def messages(self) -> dict[str, dict[str, str]]:
        return MESSAGES

    @hookimpl
    def templates(self) -> list[Template]:
        return [Template(MEETING_ROOMS, Path(__file__).parent / "templates" / "meeting_rooms.json")]

    @hookimpl
    def ui_module(self) -> Path:
        """The browser half (ui.js), which the API serves at /v1/plugins/demo/ui.js (M7 spec §3.1)."""
        return Path(__file__).parent / "ui.js"


plugin = DemoPlugin()
