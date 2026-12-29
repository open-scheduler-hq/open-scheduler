"""What visitors ask for through a booking link (M10 spec §6.5): asking, confirming the address, the visitor's own page,
cancelling and forgetting; and who may read a visitor's name. The row of a visit is the only place their name, email and
note are kept.

**The session here is the plugin's own, so no permission stops it.** The booking's status is set in `_book` alone:
`requested`, unless neither the link nor the category asks for approval and the address was confirmed; no rule is ever
overridden. What the engine refuses comes back as the codes of `shown.plain_issue`."""

import logging
import re
import unicodedata
import uuid
from collections.abc import Generator, Iterable, Sequence
from contextlib import contextmanager
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Annotated, Final, Literal

import idna
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator
from pydantic_core import PydanticCustomError
from sqlalchemy import ColumnElement, Select, func, select

from open_scheduler.engine import ACTIVE_STATUSES
from open_scheduler.errors import (
    Conflict,
    Forbidden,
    InvalidState,
    NotFound,
    SchedulerError,
    TooManyRequests,
    ValidationFailed,
)
from open_scheduler.hooks import VisitorHost, guest_user_id
from open_scheduler.plugins import queue
from open_scheduler.schemas import AllocationIn, Amount, BookingIn, BookingOut, FreeIssueOut
from open_scheduler.secrets import SecretStore
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import database_busy
from open_scheduler.storage.models import Booking
from open_scheduler.storage.tenant import OSSession

from ...models import BookingLinkRow, VisitRow
from ..categories import EQUIPMENT
from .codes import LinkGone, Opened, VisitGone, address, give_code, opens, read_code, wipe
from .links import lock_links, waiting_of
from .shown import PLUGIN, TAKEN, Usable, VisitTime, check_times, places, plain_issue, problems, usable_link

__all__ = [
    "CONFIRM",
    "FORGOTTEN",
    "AskIn",
    "Asked",
    "Forgotten",
    "VisitShown",
    "VisitorOut",
    "ask",
    "booking_of",
    "cancel",
    "confirm",
    "emails_to_take_back",
    "forget",
    "forget_by_admin",
    "kept_until",
    "show_visit",
    "take_back_late",
    "visitors_of",
]

log = logging.getLogger(__name__)
CONFIRM: Final = "products.visit_confirm"  # the job that emails the address to confirm
FORGOTTEN: Final = "products.visit_forgotten"  # the job that takes back what still waits for whoever was forgotten
LINK_ASKS: Final = 30  # an hour, through one link
LINK_WAITING: Final = 20  # requests of one link that wait for an approver
CLIENT_ASKS: Final = 10  # an hour, from one client
ADDRESS_EMAILS: Final = 3  # an hour, to one address
ADDRESS_AHEAD: Final = 5  # bookings not over yet, for one address
KEY_LENGTH: Final = 320  # `osp_products_visit.email_key`
LABEL: Final = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")  # between a domain name's dots
HOUR: Final = timedelta(hours=1)
UNCONFIRMED: Final = timedelta(hours=24)
KEPT: Final = timedelta(days=30)  # after the booking ends
OUTAGE: Final = "products.equipment_outage"
CATALOGUE: Final = "products.equipment_catalogue"


# --- refusals ---------------------------------------------------------------------------------------------------------


class NotFree(SchedulerError):
    """Somebody was faster, or the time was never free: the one answer for whatever is in the way."""

    status = 409
    default_code = "products.visit_taken"

    def __init__(self) -> None:
        super().__init__("the item isn't free at that time")


class NotBookable(SchedulerError):
    """The rules refuse the time: `params.issues` has their codes, with their limits."""

    status = 409
    default_code = "products.visit_refused"

    def __init__(self, issues: Sequence[FreeIssueOut]) -> None:
        super().__init__(
            "the item can't be booked at that time",
            params={"issues": [issue.model_dump(mode="json") for issue in issues]},
        )


class TooManyAsks(TooManyRequests):
    """`params.of`: `link`, asked through too often within the hour; `waiting`, too many of its requests wait for an
    approver; or `client`, too many asks from there. An address's own limit is never told here."""

    default_code = "products.visit_too_many"

    def __init__(self, of: Literal["link", "waiting", "client"]) -> None:
        super().__init__("too many requests: try again later", params={"of": of})


class TooManyAhead(SchedulerError):
    """Told to somebody who has the code sent to the address, never to who only typed it."""

    status = 409
    default_code = "products.visit_ahead"

    def __init__(self) -> None:
        super().__init__("this address has as many bookings ahead as it may", params={"max": ADDRESS_AHEAD})


class StillOut(SchedulerError):
    """A loan that was handed out: it isn't cancelled before it's back."""

    status = 409
    default_code = "products.visit_out"

    def __init__(self) -> None:
        super().__init__("the item was handed out and isn't back yet")


class NothingAhead(SchedulerError):
    status = 409
    default_code = "products.visit_over"

    def __init__(self) -> None:
        super().__init__("the booking is over, or was cancelled or declined already")


@contextmanager
def _plainly() -> Generator[None]:
    """The engine's refusals in a visitor's words: nothing of the bookings, people or fields they name."""
    try:
        yield
    except Conflict:
        raise NotFree from None
    except ValidationFailed as refused:
        raise _refusal([plain_issue(issue.code, dict(issue.params)) for issue in refused.issues]) from None
    except (Forbidden, InvalidState):
        raise NotBookable([]) from None


def _refusal(issues: Sequence[FreeIssueOut]) -> SchedulerError:
    taken = NotFree.default_code
    others = [issue for issue in issues if issue.code != taken and issue.code not in TAKEN]
    return NotBookable(others) if others or not issues else NotFree()


# --- asking -----------------------------------------------------------------------------------------------------------


def _one_line(value: str) -> str:
    if not value.isprintable():
        raise PydanticCustomError("value.invalid", "text on one line only", {"reason": "control_character"})
    return value


def _domain(value: str) -> str | None:
    """A domain name as an email's envelope has it, in lower case: letters, digits and hyphens between its dots, one in
    other letters than ours as IDNA 2008 allows it (`xn--…`). So `müller.example` and its `xn--…` are one, and so are
    all the full stops IDNA knows (`。`). None for anything else, such as a name without a dot, or numbers: a domain's
    last part isn't one, and `127.0.0.1` is the server's own address."""
    found = value.lower()
    if not found.isascii():
        try:
            found = idna.encode(unicodedata.normalize("NFC", found), uts46=False).decode("ascii")
        except (idna.IDNAError, UnicodeError):
            return None
    labels = found.split(".")
    fits = len(found) <= 253 and len(labels) > 1 and all(LABEL.fullmatch(label) for label in labels)
    return found if fits and not labels[-1].isdigit() else None


def _mailbox(email: str) -> str:
    """Whose an address is: what stands before the @ letter for letter, apart from upper and lower case, at its domain,
    however that is written (`_domain`). Only the same person sees, cancels or deletes what was asked for with it."""
    local, _, domain = email.strip().rpartition("@")
    return f"{local.lower()}@{_domain(domain) or domain.lower()}"


def _key(email: str) -> str:
    """The address as the emails to it are counted: one in wide letters is `vera@…` too. **For counting alone**: that
    and `straße@…` may be other people's mailboxes than `vera@…` and `strasse@…` (`_mailbox`). `vera+1@…` counts as
    another, though both may reach one mailbox: who means it always finds one more, so what holds a person is the
    approver, not a count. One mailbox always has one key."""
    return unicodedata.normalize("NFKC", _mailbox(email)).casefold()


def _an_email(value: str) -> str:
    """An address as people write them: what stands before the @, not odd enough to add a second recipient or a header,
    and a domain name; and one that fits its column as it's counted, which can be longer. `?`, `&` and `%` may stand
    before the @: who makes a link of an address encodes it."""
    local, at, domain = value.rpartition("@")
    odd = any(c.isspace() or not c.isprintable() or c in '<>()[]\\,;:"@' for c in local)
    if not at or not local or len(local) > 64 or odd or _domain(domain) is None or len(_key(value)) > KEY_LENGTH:
        raise PydanticCustomError("value.invalid", "not an email address", {"reason": "not_an_email"})
    return value


class AskIn(BaseModel):
    """`amount`: how many of the item's units; null: the category's default. `locale`: the page's language, which the
    emails are in."""

    model_config = ConfigDict(extra="forbid")

    link: Annotated[str, Field(min_length=1, max_length=64)]
    item_id: uuid.UUID
    start: VisitTime
    end: VisitTime
    amount: Annotated[Decimal | None, Field(gt=0, max_digits=12, decimal_places=4)] = None
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
    email: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=254)]
    note: Annotated[str | None, StringConstraints(strip_whitespace=True, max_length=1000)] = None
    locale: Literal["en", "de"] = "en"

    _name = field_validator("name")(_one_line)
    _email = field_validator("email")(_an_email)

    @field_validator("note")
    @classmethod
    def _no_nul(cls, value: str | None) -> str | None:
        if value is not None and "\x00" in value:
            raise PydanticCustomError("value.invalid", "text can't contain NUL characters", {"reason": "nul_character"})
        return value or None


class Asked(BaseModel):
    """`next`: `email`, a link went to the address, or `visit`, the booking was asked for and `visit` is its page's
    address, below the host's: without email the only way back to it. The first says nothing of the address: not whether
    it's known, has bookings or was sent too many emails."""

    next: Literal["email", "visit"]
    visit: str | None = None


def _store(session: SchedulerSession) -> SecretStore:
    if session.secrets is None:  # no link can have been made without one
        raise LinkGone
    return session.secrets


def _count(s: OSSession, *where: ColumnElement[bool]) -> int:
    return s.scalar(select(func.count()).select_from(VisitRow).where(*where)) or 0


def _refuse_too_many(s: OSSession, link_id: uuid.UUID, client: str, now: datetime) -> None:
    recent = VisitRow.created_at > now - HOUR
    if _count(s, VisitRow.link_id == link_id, recent) >= LINK_ASKS:
        raise TooManyAsks("link")
    if waiting_of(s, [link_id]).get(link_id, 0) >= LINK_WAITING:
        raise TooManyAsks("waiting")
    if _count(s, VisitRow.client == client, recent) >= CLIENT_ASKS:
        raise TooManyAsks("client")


def ask(scheduler: Scheduler, opened: Opened, data: AskIn, *, client: str, by_email: bool) -> Asked:
    """Keep what the visitor asks for. With email (`by_email`) nothing is booked or held until they open the link sent
    to the address and confirm; without, it's requested at once, and always needs an approver."""
    with scheduler.plugin_session(opened.tenant_id, PLUGIN) as session:
        now = session.now()
        usable = usable_link(session, opened.row_id)
        check_times(usable, data.start, data.end, now)  # 422 at its field, unlike what the engine refuses
        with _plainly():
            return _keep(session, opened, usable, data, client=client, by_email=by_email, now=now)


def _keep(
    session: SchedulerSession,
    opened: Opened,
    usable: Usable,
    data: AskIn,
    *,
    client: str,
    by_email: bool,
    now: datetime,
) -> Asked:
    link_id = opened.row_id
    with session.read() as s:  # most refusals need no turn
        _refuse_too_many(s, link_id, client, now)
    _refuse(session, usable, data.item_id, data.start, data.end, data.amount)
    with session.write() as s:
        lock_links(s)
        if not opens(s, session.tenant_id, link_id, opened.code_hash):  # a new address since it was opened
            raise LinkGone
        _refuse_too_many(s, link_id, client, now)
        key = _key(data.email)
        sent = VisitRow.email_key == key, VisitRow.emailed.is_(True), VisitRow.created_at > now - HOUR
        visit = VisitRow(
            id=uuid.uuid4(),
            link_id=link_id,
            link_code=opened.code_hash,
            resource_id=data.item_id,
            start_at=data.start,
            end_at=data.end,
            amount=data.amount,
            locale=data.locale,
            name=data.name,
            email=data.email,
            email_key=key,
            note=data.note,
            emailed=by_email and _count(s, *sent) < ADDRESS_EMAILS,
            client=client,
            created_at=now,
        )
        code = give_code(s, _store(session), session.tenant_id, visit)
        s.add(visit)
        s.flush()
        if by_email:  # queued whether or not an email is due, so both take as long: the job looks at `emailed`
            queue(s, CONFIRM, {"visit_id": str(visit.id)})
            return Asked(next="email")
        _book(session, s, usable_link(session, link_id), visit)
        return Asked(next="visit", visit=address("visit", code))


def _refuse(
    session: SchedulerSession,
    usable: Usable,
    item_id: uuid.UUID,
    start: datetime,
    end: datetime,
    amount: Decimal | None,
) -> None:
    issues = problems(session, usable, item_id, start, end, amount)[1]
    if issues:
        raise _refusal(issues)


def _book(session: SchedulerSession, s: OSSession, usable: Usable, visit: VisitRow) -> None:
    """Book what was asked for, for the visit's guest. An address nobody confirmed is a guest of its own each time:
    whoever typed it, it isn't counted with, nor held against, the bookings of the one it belongs to."""
    confirmed = visit.confirmed_at is not None
    guest_id = (_guest_of(s, visit) if confirmed else None) or uuid.uuid4()
    if confirmed and _ahead(session, s, guest_id) >= ADDRESS_AHEAD:
        raise TooManyAhead
    made = session.bookings.create(
        BookingIn(
            booking_type_id=usable.booking_type.id,
            start=visit.start_at,
            end=visit.end_at,
            resources=[AllocationIn(resource_id=visit.resource_id, amount=visit.amount)],
            booked_for=guest_user_id(guest_id),
            status="requested" if usable.needs_approval or not confirmed else None,
        )
    )
    visit.guest_id, visit.booking_id = guest_id, made.id
    s.flush()


def _one_person(visit: VisitRow, other: VisitRow) -> bool:
    """Whether what is kept in `other` is the visit's visitor's too: everything with their address once they confirmed
    it, wherever somebody typed it. An address nobody confirmed may be anyone's, so then it's this visit alone."""
    if visit.id == other.id:
        return True
    if visit.confirmed_at is None or visit.email is None or other.email is None:
        return False
    return _mailbox(visit.email) == _mailbox(other.email)


def _guest_of(s: OSSession, visit: VisitRow) -> uuid.UUID | None:
    """Whom the address's earlier bookings were for."""
    alike = VisitRow.email_key == visit.email_key, VisitRow.confirmed_at.is_not(None), VisitRow.guest_id.is_not(None)
    found = select(VisitRow).where(*alike, VisitRow.id != visit.id).order_by(VisitRow.created_at.desc())
    return next((row.guest_id for row in s.scalars(found) if _one_person(visit, row)), None)


def _ahead(session: SchedulerSession, s: OSSession, guest_id: uuid.UUID) -> int:
    booked = s.scalars(
        select(VisitRow.booking_id).where(VisitRow.guest_id == guest_id, VisitRow.booking_id.is_not(None))
    )
    found = session.bookings.get_many([id for id in booked if id is not None])
    return sum(_is_ahead(booking, session.now()) for booking in found.values())


# --- the visitor's own page -------------------------------------------------------------------------------------------


State = Literal["unconfirmed", "requested", "confirmed", "declined", "cancelled"]


class Forgetting(BaseModel):
    """What deleting a visitor's data does now. It's about the person: all that was asked for with their address, once
    they confirmed it; else, since anyone may have typed it, about this one ask or booking. `now`: how many of them go
    at once; `cancels`: how many of those are bookings ahead, which are cancelled; `later`: loans that are out, whose
    data goes once they're back."""

    now: int
    cancels: int
    later: int


class Forgotten(BaseModel):
    """`stays`: this page is there until its loan is back. `later`: how many loans' data goes only then."""

    stays: bool
    later: int


class VisitShown(BaseModel):
    """The visitor's page, with all that is kept of them. While it's `unconfirmed`, `name`, `email` and `note` are null
    though they're kept: anyone may have typed them, and an email of ours led here. `can_confirm`: false once the link
    isn't in use any more. `state` `cancelled` also stands for a booking that was deleted or given to somebody else.
    `comment`: the approver's, or that of who cancelled it. `leaving`: the visitor had their data deleted, and this goes
    once the item is back. `book`: the address to ask again at, while it's the one they asked through and the link is in
    use: a new address is told to nobody."""

    organization: str
    state: State
    item: str
    place: list[str]
    start: datetime
    end: datetime
    amount: Amount | None
    time_zone: str
    comment: str | None
    handed_out: bool
    returned: bool
    overdue: bool
    can_confirm: bool
    can_cancel: bool
    forgetting: Forgetting
    leaving: bool
    name: str | None
    email: str | None
    email_confirmed: bool
    note: str | None
    asked_at: datetime
    kept_until: datetime
    book: str | None
    privacy_url: str | None


def _active(booking: BookingOut) -> bool:
    return booking.status in {status.value for status in ACTIVE_STATUSES}


def _is_out(booking: BookingOut) -> bool:
    return booking.checked_out_at is not None and booking.returned_at is None


def _is_ahead(booking: BookingOut, now: datetime) -> bool:
    """Whether there is something to cancel: a booking that isn't over, nor used and back before its end."""
    return _active(booking) and booking.end > now and booking.returned_at is None


def _bookings_of(session: SchedulerSession, visits: Iterable[VisitRow]) -> dict[uuid.UUID, BookingOut]:
    """By their visits' ids, the bookings that are the visitors' now: not one deleted, nor one a member made somebody
    else's since."""
    made = {v.booking_id: v for v in visits if v.booking_id is not None and v.guest_id is not None}
    return {
        made[id].id: booking
        for id, booking in session.bookings.get_many(made).items()
        if (guest := made[id].guest_id) is not None and booking.booked_for == guest_user_id(guest)
    }


def booking_of(session: SchedulerSession, visit: VisitRow) -> BookingOut | None:
    return _bookings_of(session, [visit]).get(visit.id)


def kept_until(visit: VisitRow, booking: BookingOut | None) -> datetime:
    """When the visitor's data goes: a day after asking unless they confirmed; else 30 days after the booking ends, or
    after it was called off when that came first; at once when they had it deleted and the item is back."""
    if visit.booking_id is None:
        return visit.created_at + UNCONFIRMED
    if visit.leaving and (booking is None or not _is_out(booking)):
        return visit.created_at
    if booking is None:
        return visit.end_at + KEPT
    return (booking.end if _active(booking) else min(booking.end, booking.updated_at)) + KEPT


def _visit(session: SchedulerSession, s: OSSession, visit_id: uuid.UUID, *, lock: bool = False) -> VisitRow:
    wanted = select(VisitRow).where(VisitRow.id == visit_id)
    row = s.scalars(wanted.with_for_update().execution_options(populate_existing=True) if lock else wanted).first()
    if row is None or row.name is None or row.email is None:
        raise VisitGone
    if row.booking_id is None and row.created_at + UNCONFIRMED <= session.now():
        raise VisitGone
    return row


def _shown(session: SchedulerSession, s: OSSession, opened: Opened, visit: VisitRow) -> VisitShown:
    booking = booking_of(session, visit)
    now = session.now()
    state: State = "unconfirmed"
    comment = None
    if visit.booking_id is not None:
        state = booking.status if booking is not None else "cancelled"
    if booking is not None:
        decided = [h for h in session.bookings.history(booking.id).items if h.handover is None and h.status == state]
        comment = decided[-1].comment if decided else None
    items = [a.resource_id for a in booking.resources] if booking is not None else [visit.resource_id]
    named = session.resources.get_many(items)
    workspace_id = session.products.workspace_ids().get(EQUIPMENT)
    if workspace_id is None:
        raise VisitGone
    link = s.scalars(select(BookingLinkRow).where(BookingLinkRow.id == visit.link_id)).first()
    usable = True
    try:
        if not opened.welcome:
            raise LinkGone
        usable_link(session, visit.link_id)
        same = opens(s, session.tenant_id, visit.link_id, visit.link_code)
        code = read_code(session.secrets, link) if link is not None and same else None
    except LinkGone:
        usable, code = False, None
    out = booking is not None and _is_out(booking)
    known = state != "unconfirmed"
    return VisitShown(
        organization=opened.organization,
        state=state,
        item=", ".join(named[id].name for id in items if id in named),
        place=places(session, workspace_id, items[0]) if items else [],
        start=booking.start if booking is not None else visit.start_at,
        end=booking.end if booking is not None else visit.end_at,
        amount=booking.resources[0].amount if booking is not None and booking.resources else visit.amount,
        time_zone=session.workspaces.get(workspace_id).time_zone,
        comment=comment,
        handed_out=booking is not None and booking.checked_out_at is not None,
        returned=booking is not None and booking.returned_at is not None,
        overdue=out and booking is not None and booking.end <= now,
        can_confirm=not known and usable,
        can_cancel=booking is not None and not out and _is_ahead(booking, now),
        forgetting=_forgetting(session, s, [visit])[visit.id],
        leaving=visit.leaving,
        name=visit.name if known else None,
        email=visit.email if known else None,
        email_confirmed=visit.confirmed_at is not None,
        note=visit.note if known else None,
        asked_at=visit.created_at,
        kept_until=kept_until(visit, booking),
        book=address("link", code) if code is not None else None,
        privacy_url=link.privacy_url if link is not None else None,
    )


def show_visit(scheduler: Scheduler, opened: Opened) -> VisitShown:
    with scheduler.plugin_session(opened.tenant_id, PLUGIN) as session, session.read() as s:
        return _shown(session, s, opened, _visit(session, s, opened.row_id))


def confirm(scheduler: Scheduler, opened: Opened) -> VisitShown:
    """Book what was asked for: whoever has the code reads the address's mail. The checks of asking run again, and the
    engine's, which hold the item: of two visitors after the last piece one gets it, the other `products.visit_taken`.
    Confirming again shows the same booking."""
    with scheduler.plugin_session(opened.tenant_id, PLUGIN) as session, _plainly():
        with session.write() as s:
            lock_links(s)
            visit = _visit(session, s, opened.row_id, lock=True)
            if visit.booking_id is None:
                now = session.now()
                if not opened.welcome:
                    raise VisitGone
                try:
                    usable = usable_link(session, visit.link_id)
                except LinkGone:
                    raise VisitGone from None
                check_times(usable, visit.start_at, visit.end_at, now)
                if waiting_of(s, [visit.link_id]).get(visit.link_id, 0) >= LINK_WAITING:
                    raise TooManyAsks("waiting")
                _refuse(session, usable, visit.resource_id, visit.start_at, visit.end_at, visit.amount)
                visit.confirmed_at = now
                _book(session, s, usable, visit)
        with session.read() as s:
            return _shown(session, s, opened, _visit(session, s, opened.row_id))


def cancel(scheduler: Scheduler, opened: Opened) -> VisitShown:
    with scheduler.plugin_session(opened.tenant_id, PLUGIN) as session:
        with session.write() as s:
            visit = _visit(session, s, opened.row_id, lock=True)
            booking = booking_of(session, visit)
            if booking is not None and _is_out(booking):
                raise StillOut
            if booking is None or not _is_ahead(booking, session.now()):
                raise NothingAhead
            _call_off(session, booking.id)
        with session.read() as s:
            return _shown(session, s, opened, _visit(session, s, opened.row_id))


def _call_off(session: SchedulerSession, booking_id: uuid.UUID) -> None:
    try:
        session.bookings.cancel(booking_id)
    except InvalidState as refused:  # handed out, or called off by somebody, since it was read
        raise (StillOut if refused.code == "booking.checked_out" else NothingAhead) from None


# --- "Delete my data" -------------------------------------------------------------------------------------------------


def _forgetting(session: SchedulerSession, s: OSSession, visits: Sequence[VisitRow]) -> dict[uuid.UUID, Forgetting]:
    """By their ids, what deleting the data of each one's visitor does now."""
    keys = {visit.email_key for visit in visits if visit.confirmed_at is not None and visit.email_key is not None}
    found = {visit.id: visit for visit in visits}
    if keys:
        same = select(VisitRow).where(VisitRow.email_key.in_(keys), VisitRow.name.is_not(None))
        found |= {row.id: row for row in s.scalars(same)}
    bookings, now = _bookings_of(session, found.values()), session.now()
    answer: dict[uuid.UUID, Forgetting] = {}
    for visit in visits:
        theirs = [row for row in found.values() if _one_person(visit, row)]
        out = sum((booking := bookings.get(row.id)) is not None and _is_out(booking) for row in theirs)
        ahead = sum(
            (booking := bookings.get(row.id)) is not None and not _is_out(booking) and _is_ahead(booking, now)
            for row in theirs
        )
        answer[visit.id] = Forgetting(now=len(theirs) - out, cancels=ahead, later=out)
    return answer


def forget(scheduler: Scheduler, opened: Opened) -> Forgotten:
    """Delete all that is kept of the visitor, and cancel their bookings ahead; a loan that is out keeps its person
    until it's back. The emails to them that still wait don't go."""
    with scheduler.plugin_session(opened.tenant_id, PLUGIN) as session:
        with session.read() as s:
            waiting = _emails_of(session, s, _visit(session, s, opened.row_id))
        opened.host.withdraw_visitor_emails(opened.tenant_id, waiting)
        with session.write() as s:
            done, gone = _forget(session, s, _visit(session, s, opened.row_id))
    take_back_late(opened.host, opened.tenant_id, gone)
    return done


def take_back_late(host: VisitorHost, tenant_id: str, gone: list[str]) -> None:
    """After the deleting write, for the visits it emptied: an email the host was handed since the others were taken
    back. Here and not only by the job `_forget` queues, because the host's own, which sends that email, is due first.
    The data is gone whatever comes of this, so nothing is raised: then the job does it."""
    if not gone:
        return
    try:
        host.withdraw_visitor_emails(tenant_id, gone)
    except Exception as error:
        log.warning("the emails to a forgotten visitor are taken back later", exc_info=not database_busy(error))


def _emails_of(session: SchedulerSession, s: OSSession, visit: VisitRow) -> list[str]:
    """What the emails are about that must not go once the visitor's data is deleted. **They are taken back first**: a
    host that can't, because its database is busy, says so while everything is still there, and the visitor can try
    again. Afterwards their page is gone, and nobody could."""
    rows = [row for row in s.scalars(_alike(visit)) if _one_person(visit, row)]
    bookings = _bookings_of(session, rows)
    return [str(row.id) for row in rows if (found := bookings.get(row.id)) is None or not _is_out(found)]


def _alike(visit: VisitRow) -> Select[VisitRow]:
    """The visits that may be the same person's (`_one_person`), those deleted left out."""
    alike = VisitRow.id == visit.id if visit.email_key is None else VisitRow.email_key == visit.email_key
    return select(VisitRow).where(alike, VisitRow.name.is_not(None)).order_by(VisitRow.id)


def _forget(session: SchedulerSession, s: OSSession, visit: VisitRow) -> tuple[Forgotten, list[str]]:
    """In the write that is running, with the ids of the visits it empties (for `take_back_late`). The rows are taken in
    one order, so that two of one person at once wait for each other; then all their bookings, before the first is
    called off. What staff does with one of them is over then, and this goes by what came of it."""
    held = list(s.scalars(_alike(visit).with_for_update().execution_options(populate_existing=True)))
    rows = [row for row in held if _one_person(visit, row)]
    if visit not in rows:
        raise VisitGone  # forgotten meanwhile
    theirs = [row.booking_id for row in rows if row.booking_id is not None]
    ordered = select(Booking).where(Booking.id.in_(theirs)).order_by(Booking.id)
    s.scalars(ordered.with_for_update(key_share=True).execution_options(populate_existing=True)).all()
    bookings, gone = _bookings_of(session, rows), list[VisitRow]()
    for row in rows:
        booking = bookings.get(row.id)
        if booking is not None and _is_out(booking):
            row.leaving = True
            continue
        if booking is not None and _is_ahead(booking, session.now()):
            _call_off(session, booking.id)
        gone.append(row)
    wipe(s, session.tenant_id, gone)
    ids = [str(row.id) for row in gone]
    if ids:  # for `take_back_late`, should the host be too busy then
        queue(s, FORGOTTEN, {"visit_ids": ids})
    return Forgotten(stays=visit not in gone, later=len(rows) - len(gone)), ids


# --- for the organization's people ------------------------------------------------------------------------------------


class VisitorOut(BaseModel):
    """Who a visitor's booking is for. `forgetting`: what deleting the visitor's data does now, for those who may
    (Equipment's admins), else null; `leaving`: it was deleted, and this goes once the item is back."""

    booking_id: uuid.UUID
    name: str
    email: str
    email_confirmed: bool
    note: str | None
    asked_at: datetime
    kept_until: datetime
    forgetting: Forgetting | None
    leaving: bool


def _may(session: SchedulerSession, action: str, target: object | None, workspace_id: uuid.UUID | None) -> bool:
    try:
        session.authorize(action, target, workspace_id=workspace_id)
    except Forbidden:
        return False
    return True


def visitors_of(session: SchedulerSession, booking_ids: Sequence[uuid.UUID]) -> list[VisitorOut]:
    """The visitors of those of the bookings the caller may view, when they may approve the booking, work at the desk or
    keep the catalogue. Everything else is left out, and none of it told apart."""
    workspace_id = session.products.workspace_ids().get(EQUIPMENT)
    if workspace_id is None:
        return []
    with session.read() as s:
        keeps = _may(session, CATALOGUE, None, None)
        reads = keeps or _may(session, OUTAGE, None, workspace_id)
        seen = session.bookings.get_many(booking_ids)
        kept = VisitRow.booking_id.in_(list(seen)), VisitRow.name.is_not(None)
        rows = list(s.scalars(select(VisitRow).where(*kept)))
        forgetting = _forgetting(session, s, rows) if keeps else {}
        found: list[VisitorOut] = []
        for row in rows:
            booking = booking_of(session, row)
            if booking is None or row.name is None or row.email is None:
                continue
            if not reads and not _may(session, "booking.approve", booking, booking.workspace_id):
                continue
            found.append(
                VisitorOut(
                    booking_id=booking.id,
                    name=row.name,
                    email=row.email,
                    email_confirmed=row.confirmed_at is not None,
                    note=row.note,
                    asked_at=row.created_at,
                    kept_until=kept_until(row, booking),
                    forgetting=forgetting.get(row.id),
                    leaving=row.leaving,
                )
            )
        return sorted(found, key=lambda v: str(v.booking_id))


class NotAVisit(NotFound):
    default_code = "products.not_a_visit"


def _visit_of(s: OSSession, booking_id: uuid.UUID) -> VisitRow:
    row = s.scalars(select(VisitRow).where(VisitRow.booking_id == booking_id)).first()
    if row is None or row.name is None:
        raise NotAVisit("no visitor's data is kept for this booking")
    return row


def emails_to_take_back(session: SchedulerSession, booking_id: uuid.UUID) -> list[str]:
    """What `VisitorHost.withdraw_visitor_emails` is to be asked for before `forget_by_admin` (`_emails_of`)."""
    with session.read() as s:
        return _emails_of(session, s, _visit_of(s, booking_id))


def forget_by_admin(session: SchedulerSession, booking_id: uuid.UUID) -> tuple[Forgotten, list[str]]:
    """What the visitor's own "Delete my data" does, in the write that is running, as the plugin, once the caller may
    keep the catalogue. `take_back_late` is for after it, with the ids given back."""
    with session.write() as s:
        return _forget(session, s, _visit_of(s, booking_id))
