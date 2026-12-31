"""The built-in plugin `notices` (M7 spec §2.2): the kinds of notices the core's events make, as a host would declare
them. A host switches them off with `disabled_plugins=["notices"]`, for example to declare its own.

Each kind is decided from its event and the other events of the same write:

- **No floods.** A booking event makes no notice when its series' event in the same write makes one: a series acted on
  as a whole is one notice. Cancelling or deleting one occurrence alone also updates its series (its `excluded`), which
  makes no notice, so the occurrence's own notice stands.
- **A schedule change** to a series ends it (updated or deleted) and starts a new one in the same write: that is one
  `series.changed`, about the new series, and nothing about the old one or the occurrences either touches.
- **A series that becomes a request again,** when a change to it (not one occurrence alone) makes its occurrences
  requests, or its type's new stages move its requests to another stage, is one `series.requested` to the approvers,
  as a single booking's is.
- **Approval in stages** (M8 spec §3.4): a request goes to its current stage's approvers (the core resolves the
  audience `approvers` per stage), and again when it moves to another stage while requested; a stage approval is a
  `<subject>.requested` to the next stage's approvers, whom it now waits for, and a `<subject>.stage_approved` to the
  people, which names that stage (`{stage}`).
- The core leaves out the actor, so "by someone else" needs no rule here.
- **Whose:** every kind offers `{resource}`, the names of the booking's (series') resources, so a text can say whose
  leave or which room it is (M10 spec §5.4): the actor may be someone else, such as the approver of an earlier stage.
  A value shows only to who may view the booking (`NoticeDraft`), so no one who sees just busy/free reads it.
"""

import uuid
from collections.abc import Callable, Sequence
from typing import Final

from ..errors import NotFound
from ..plugins.declarations import NoticeContext, NoticeDraft, NoticeKind
from ..plugins.spec import hookimpl
from ..schemas import EventOut
from ..storage import name_key

__all__ = ["NoticesPlugin"]

BOOKING_CHANGES: Final = frozenset({"start", "end", "resources", "booking_type_id", "status"})
"""What a `booking.changed` is about: moving, resizing, its resources, its type, its status."""

SERIES_CHANGES: Final = frozenset({"start", "end", "rule", "time_zone", "resources", "booking_type_id"})
"""What a `series.changed` is about: its schedule, its resources, its type; not `excluded` alone."""

PEOPLE: Final[tuple[str, ...]] = ("people",)
APPROVERS: Final[tuple[str, ...]] = ("approvers",)
HANDLERS: Final[tuple[str, ...]] = ("handlers",)


def _status(event: EventOut) -> object:
    return event.data.get("status")


def _was(event: EventOut, key: str) -> object:
    return (event.changes or {}).get(key)


def _changed(event: EventOut, keys: frozenset[str]) -> bool:
    return bool(keys & set(event.changes or {}))


def _occurrences(write: Sequence[EventOut], series_id: uuid.UUID, type_: str) -> list[EventOut]:
    return [e for e in write if e.type == type_ and e.data.get("series_id") == str(series_id)]


def _requests(write: Sequence[EventOut], series_id: uuid.UUID) -> bool:
    """Whether the write made any of the series' occurrences a request: created as one, changed back into one, or
    moved to another stage while one (its type's stages changed)."""
    return any(
        _status(e) == "requested"
        and (e.type == "booking.created" or {"status", "approval_stage"} & set(e.changes or {}))
        for e in write
        if e.type in ("booking.created", "booking.updated") and e.data.get("series_id") == str(series_id)
    )


def _successions(write: Sequence[EventOut]) -> dict[uuid.UUID, uuid.UUID]:
    """In a schedule change, each ended series' successor: a write that ends one series (updated or deleted) and then
    creates another (M2 spec §7.4)."""
    ended = [e.subject_id for e in write if e.type in ("series.updated", "series.deleted")]
    created = [e.subject_id for e in write if e.type == "series.created"]
    return {old: new for old, new in zip(ended, created, strict=False) if old != new}


def series_audiences(event: EventOut, write: Sequence[EventOut]) -> dict[str, tuple[str, ...]]:
    """The kinds of notice the series event makes, each with its audiences."""
    successions = _successions(write)
    if event.subject_id in successions:
        return {}  # the successor's series.changed covers it
    made: dict[str, tuple[str, ...]] = {}
    if event.type == "series.created":
        if event.subject_id in successions.values():
            made["series.changed"] = PEOPLE
        else:
            made["series.booked_for_you"] = PEOPLE
        if _requests(write, event.subject_id):
            made["series.requested"] = APPROVERS
        return made
    if event.type == "series.updated":
        if _changed(event, SERIES_CHANGES):
            made["series.changed"] = PEOPLE
        if set(event.changes or {}) - {"excluded"} and _requests(write, event.subject_id):
            made["series.requested"] = APPROVERS  # a template change that makes its occurrences requests again
        return made
    if event.type == "series.deleted":
        return {"series.deleted": PEOPLE}
    if event.type in ("series.approved", "series.declined"):
        return {event.type: PEOPLE}
    if event.type == "series.stage_approved":  # it now waits for the next stage's approvers: a request to them
        return {event.type: PEOPLE, "series.requested": APPROVERS}
    if event.type == "series.cancelled":
        cancelled = _occurrences(write, event.subject_id, "booking.cancelled")
        requested = any(_was(e, "status") == "requested" for e in cancelled)
        return {event.type: (*PEOPLE, *APPROVERS) if requested else PEOPLE}
    return {}


def _covered(write: Sequence[EventOut]) -> set[str]:
    """The series (as id strings) whose events in the write make a notice, or are covered by a successor's."""
    covered = {str(old) for old in _successions(write)}
    for event in write:
        if event.subject_kind == "series" and series_audiences(event, write):
            covered.add(str(event.subject_id))
    return covered


def booking_audiences(event: EventOut, write: Sequence[EventOut]) -> dict[str, tuple[str, ...]]:
    """The kinds of notice the booking event makes, each with its audiences."""
    series_id = event.data.get("series_id")
    if series_id is not None and str(series_id) in _covered(write):
        return {}
    made: dict[str, tuple[str, ...]] = {}
    if event.type == "booking.created":
        made["booking.booked_for_you"] = PEOPLE
        if _status(event) == "requested":
            made["booking.requested"] = APPROVERS
    elif event.type == "booking.updated":
        restaged = {"status", "approval_stage"} & set(event.changes or {})  # a request again, or at another stage
        if restaged and _status(event) == "requested":
            made["booking.requested"] = APPROVERS
        if _changed(event, BOOKING_CHANGES):
            made["booking.changed"] = PEOPLE
    elif event.type in ("booking.approved", "booking.declined", "booking.deleted"):
        made[event.type] = PEOPLE
    elif event.type == "booking.stage_approved":  # it now waits for the next stage's approvers: a request to them
        made[event.type] = PEOPLE
        made["booking.requested"] = APPROVERS
    elif event.type == "booking.cancelled":
        made[event.type] = (*PEOPLE, *APPROVERS) if _was(event, "status") == "requested" else PEOPLE
    return made


ACTED_FOR: Final[tuple[str, ...]] = ("on_behalf_of",)
"""The value of the kinds a substitute's action makes: whom they acted for, as the core adds it (decision 30)."""

WHOSE: Final[tuple[str, ...]] = ("resource",)
"""The value every kind offers: the names of its subject's resources (M10 spec §5.4)."""


def _whose(context: NoticeContext) -> dict[str, str]:
    """`resource`: the names of the event's booking's (or series') resources, in name order, joined by ", "; one
    deleted since the write is left out (the notices are made after it), and with none left there's no value."""
    ids = {uuid.UUID(str(item["resource_id"])) for item in context.event.data.get("resources", [])}
    names = sorted((found.name for found in context.session.resources.get_many(ids).values()), key=name_key)
    return {"resource": ", ".join(names)} if names else {}


WAITS: Final[tuple[str, ...]] = ("stage",)
"""The value of the stage approvals: the name of the stage the request waits at now."""


def _waits(context: NoticeContext) -> dict[str, str]:
    """`stage`: the label of the stage a stage approval moved its booking (a series' dates) to. A type or a stage
    deleted since the write gives no value."""
    event = context.event
    moved = (
        [event]
        if event.subject_kind == "booking"
        else _occurrences(context.write, event.subject_id, "booking.stage_approved")
    )
    if not moved:
        return {}
    try:
        booking_type = context.session.booking_types.get(uuid.UUID(str(moved[0].data["booking_type_id"])))
    except NotFound:
        return {}
    key = moved[0].data.get("approval_stage")
    labels = [stage.label for stage in booking_type.approval_stages if stage.key == key]
    return {"stage": labels[0]} if labels else {}


def _kind(name: str, events: tuple[str, ...], *, email: bool) -> NoticeKind:
    subject = "series" if name.startswith("series.") else "booking"
    decide: Callable[[EventOut, Sequence[EventOut]], dict[str, tuple[str, ...]]] = (
        series_audiences if subject == "series" else booking_audiences
    )

    def make(context: NoticeContext) -> Sequence[NoticeDraft]:
        audiences = decide(context.event, context.write).get(name)
        if audiences is None:
            return []
        event = context.event
        values = _whose(context) | (_waits(context) if what == "stage_approved" else {})
        return [NoticeDraft(subject, event.subject_id, audiences, comment=event.comment, values=values)]  # pyright: ignore[reportArgumentType]

    what = name.rsplit(".", 1)[1]
    values = (*ACTED_FOR, *WHOSE) if what in ("approved", "declined", "stage_approved") else WHOSE
    return NoticeKind(
        name, events, make, email_default=email, values=(*values, *WAITS) if what == "stage_approved" else values
    )


def _overdue() -> NoticeKind:
    """A loan out past its end (M8 spec §5.1): to its people and its handlers, naming its resources."""

    def make(context: NoticeContext) -> Sequence[NoticeDraft]:
        event = context.event
        if event.type != "booking.overdue":
            return []
        return [NoticeDraft("booking", event.subject_id, (*PEOPLE, *HANDLERS), values=_whose(context))]

    return NoticeKind("booking.overdue", ("booking.overdue",), make, email_default=True, values=WHOSE)


def _kinds() -> list[NoticeKind]:
    booking, series = ("booking.*",), ("series.*",)
    return [
        _overdue(),
        *[
            _kind(f"{subject}.{what}", booking if subject == "booking" else series, email=email)
            for subject in ("booking", "series")
            for what, email in (
                ("requested", True),
                ("stage_approved", True),
                ("approved", True),
                ("declined", True),
                ("cancelled", True),
                ("booked_for_you", True),
                ("changed", False),
                ("deleted", False),
            )
        ],
    ]


class NoticesPlugin:
    """The built-in notice kinds: requests to the approvers (after a stage approval, to the next stage's), and stage
    approvals, approvals, declines, cancellations, bookings made for someone, changes and deletions to the booking's
    people (M7 spec §2.2, M8 spec §3.4); loans out past their end to their people and handlers (§5.1). Checking out
    and returning tell no one: they're the handler's own acts."""

    OPEN_SCHEDULER_NAME = "notices"
    OPEN_SCHEDULER_REQUIRES = ">=0.2.0.dev0,<0.3"  # it ships with the core: a new minor version updates both

    @hookimpl
    def notice_kinds(self) -> list[NoticeKind]:
        return _kinds()

    @hookimpl
    def messages(self) -> dict[str, dict[str, str]]:
        from .texts import MESSAGES  # the texts of its kinds, for channels and UIs alike

        return {locale: dict(words) for locale, words in MESSAGES.items()}
