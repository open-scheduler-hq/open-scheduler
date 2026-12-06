"""A host and an office for notice tests (M7 spec §2): `decide()` as the rule, users the host knows, a directory and
preferences when a test wants them, and a plugin whose notice kind and channel a test sets."""

import uuid
from collections.abc import Collection, Generator, Iterable, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field

from sqlalchemy import select
from starlette.requests import Request

from open_scheduler.hooks import AuthCheck, User
from open_scheduler.permissions import decide
from open_scheduler.plugins import Delivery, NoticeContext, NoticeDraft, NoticeKind, NotificationChannel, hookimpl
from open_scheduler.schemas import (
    BookingIn,
    BookingTypeOut,
    BookingWrite,
    Principal,
    ResourceOut,
    RoleAssignmentIn,
    RoleIn,
    WorkspaceOut,
)
from open_scheduler.service import Scheduler, SchedulerSession, jobs
from open_scheduler.storage import Database
from open_scheduler.storage.models import Job, Notice, NoticeRecipient

from .build import alloc, at, booking_type, place, resource, resource_type, workspace

TENANT = "acme"
USERS = ("alice", "bob", "chris", "dana", "eve", "frank", "gina", "sam")


class Host:
    """`decide()` as the rule; `get_user` knows `known` (all of `USERS` to start with)."""

    def __init__(self) -> None:
        self.known: dict[str, User] = {u: User(id=u, display_name=u.title()) for u in USERS}
        self.lookups: list[str] = []
        self.fail_lookups = 0

    def get_tenant_id(self, request: Request) -> str:
        return TENANT

    def get_current_user(self, request: Request) -> User | None:
        return None

    def authorize(self, check: AuthCheck) -> bool:
        return decide(check)

    def get_user(self, tenant_id: str, user_id: str) -> User | None:
        self.lookups.append(user_id)
        if self.fail_lookups:
            self.fail_lookups -= 1
            raise RuntimeError("the directory is down")
        return self.known.get(user_id)


class DirectoryHost(Host):
    def __init__(self) -> None:
        super().__init__()
        self.groups: dict[str, list[str]] = {}
        self.everyone: list[str] = []

    def group_members(self, tenant_id: str, group: str) -> Iterable[str]:
        return self.groups.get(group, [])

    def all_users(self, tenant_id: str) -> Iterable[str]:
        return self.everyone


class PreferringHost(Host):
    def __init__(self) -> None:
        super().__init__()
        self.wants: dict[str, Collection[str] | None] = {}

    def notice_channels(self, tenant_id: str, user_id: str, kind: str) -> Collection[str] | None:
        return self.wants.get(user_id)


class NoGetUser:
    """Hooks without `get_user`."""

    def get_tenant_id(self, request: Request) -> str:
        return TENANT

    def get_current_user(self, request: Request) -> User | None:
        return None

    def authorize(self, check: AuthCheck) -> bool:
        return decide(check)


@dataclass
class Pings:
    """A plugin with the notice kind `pings.booked` (on `booking.created`, for `audiences`) and the channel
    `pings.sms`, which records what it gets."""

    audiences: tuple[str, ...] = ("people",)
    drafts: int = 1
    delivered: list[Delivery] = field(default_factory=lambda: [])
    made: list[NoticeContext] = field(default_factory=lambda: [])
    events: tuple[str, ...] = ("booking.created",)

    OPEN_SCHEDULER_NAME = "pings"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    def _make(self, context: NoticeContext) -> Sequence[NoticeDraft]:
        self.made.append(context)
        event = context.event
        draft = NoticeDraft("booking", event.subject_id, self.audiences, comment=event.comment, values={"extra": "x"})
        return [draft] * self.drafts

    @hookimpl
    def notice_kinds(self) -> list[NoticeKind]:
        return [NoticeKind("pings.booked", self.events, self._make, values=("extra",))]

    @hookimpl
    def notification_channels(self) -> list[NotificationChannel]:
        return [NotificationChannel("pings.sms", self.delivered.append)]

    @hookimpl
    def messages(self) -> dict[str, dict[str, str]]:
        return {
            "en": {
                "pings.booked.title": "{actor} pinged you",
                "pings.booked.line.1": "Extra: {extra}",
                "pings.booked.line.2": "What: {type}",
                "pings.booked.line.3": "Comment: {comment}",
            },
            "de": {"pings.booked.title": "{actor} hat Sie angepingt"},
        }


@dataclass
class Office:
    ws: WorkspaceOut
    bob: ResourceOut  # the user bob
    sam: ResourceOut  # the user sam
    rooms: list[ResourceOut]
    meeting: BookingTypeOut
    leave: BookingTypeOut  # needs approval
    sick: BookingTypeOut  # needs approval, private


def make_office(db: Database) -> Office:
    """Alice owns the tenant; in the workspace Bob is a member, Chris an approver, Dana a planner, Eve a viewer, Frank
    an admin, and Sam may approve only what he's part of. Gina has no role."""
    with Scheduler(db, load_entry_points=False).session(TENANT, User(id="setup")) as s:
        presets = {str(r.preset): s.roles.get(r.id) for r in s.roles.presets()}
        ws = workspace(s, "Team")
        person = resource_type(s, "Person")
        bob = resource(s, "Bob", type_=person, user_id="bob")
        sam = resource(s, "Sam", type_=person, user_id="sam")
        rooms = [resource(s, f"Room {n}") for n in range(3)]
        for row in (bob, sam, *rooms):
            place(s, ws, row)
        meeting = booking_type(s, ws, "Meeting")
        leave = booking_type(s, ws, "Leave", approval="required")
        sick = booking_type(s, ws, "Sick", approval="required", privacy="private")
        give(s, presets["owner"].id, "user", "alice", None)
        for user, preset in (("bob", "member"), ("chris", "approver"), ("dana", "planner"), ("eve", "viewer")):
            give(s, presets[preset].id, "user", user, ws)
        give(s, presets["admin"].id, "user", "frank", ws)
        own = s.roles.create(
            RoleIn(name="Self", permissions=["workspace.view", "booking.book_own", "booking.self_approve"])
        )
        give(s, own.id, "user", "sam", ws)
        return Office(ws, bob, sam, rooms, meeting, leave, sick)


def give(s: SchedulerSession, role_id: uuid.UUID, kind: str, id: str | None, ws: WorkspaceOut | None) -> None:
    principal = Principal(kind=kind, id=id)  # pyright: ignore[reportArgumentType]
    s.role_assignments.create(
        RoleAssignmentIn(role_id=role_id, principal=principal, workspace_id=ws.id if ws else None)
    )


@contextmanager
def as_user(scheduler: Scheduler, user: str) -> Generator[SchedulerSession]:
    with scheduler.session(TENANT, User(id=user, display_name=user.title())) as s:
        yield s


def book(s: SchedulerSession, type_: BookingTypeOut, *items: ResourceOut, day: int = 0, **kw: object) -> BookingWrite:
    resources = [alloc(item) for item in items]
    return s.bookings.create(
        BookingIn(booking_type_id=type_.id, start=at(9, day=day), end=at(10, day=day), resources=resources, **kw)  # pyright: ignore[reportArgumentType]
    )


def make_notices(scheduler: Scheduler) -> int:
    """Run the due `notices.make` jobs only (not deliveries); how many ran."""
    ran = 0
    kinds = {"notices.make": scheduler.kinds["notices.make"]}
    while claimed := jobs.claim(scheduler.db, scheduler.clock(), limit=1, kinds=kinds):
        jobs.run(scheduler, claimed[0])
        ran += 1
    return ran


def deliver(scheduler: Scheduler) -> list[jobs.Outcome]:
    """Run the due delivery jobs (`notices.<channel>`), one at a time; what each came to."""
    kinds = {
        name: kind for name, kind in scheduler.kinds.items() if name.startswith("notices.") and name != "notices.make"
    }
    ran: list[jobs.Outcome] = []
    while claimed := jobs.claim(scheduler.db, scheduler.clock(), limit=1, kinds=kinds):
        ran.append(jobs.run(scheduler, claimed[0]))
    return ran


def notices(db: Database) -> list[Notice]:
    with db.session(TENANT) as s:
        return list(s.scalars(select(Notice).order_by(Notice.event_seq, Notice.kind)))


def recipients(db: Database, notice: Notice | None = None) -> dict[str, bool]:
    """Each recipient of the notice (or of every notice), with whether it's in their inbox."""
    with db.session(TENANT) as s:
        query = select(NoticeRecipient)
        if notice is not None:
            query = query.where(NoticeRecipient.notice_id == notice.id)
        return {r.user_id: r.inbox for r in s.scalars(query)}


def notice_jobs(db: Database, kind: str | None = None) -> list[Job]:
    with db.system_session() as s:
        query = select(Job).where(Job.kind.like("notices.%"))
        if kind is not None:
            query = select(Job).where(Job.kind == kind)
        return list(s.scalars(query.order_by(Job.created_at, Job.id)))
