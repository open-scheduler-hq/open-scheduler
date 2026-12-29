"""A lab for the tests of quotas per group (M8 spec §14.9): a host that knows its people's groups, and can be down."""

from collections.abc import Collection, Generator, Mapping, Sequence
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any

from open_scheduler.hooks import AllowAll, AuthCheck, FoundPrincipal, User
from open_scheduler.permissions import decide
from open_scheduler.schemas import BookingTypeOut, QuotaIn, QuotaOut, ResourceOut, WorkspaceOut
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database

from .build import booking_type, place, resource, workspace
from .privacy_build import Users

NAMES = {"lab-a": "Lab A", "lab-b": "Lab B", "staff": "Staff"}


@dataclass
class GroupHost(AllowAll):
    """Everything is allowed. `asked`: whom `get_user` was asked about, in order; `down`: it raises."""

    people: dict[str, tuple[str, ...]] = field(
        default_factory=lambda: {
            "ann": ("lab-a",),
            "ben": ("lab-a", "lab-b"),
            "cem": ("lab-b", "staff"),
            "dee": (),
            "alice": ("lab-a", "lab-b"),
        }
    )
    down: bool = False
    answer: object = None  # instead of the user, when it's set
    asked: list[str] = field(default_factory=list[str])

    def get_user(self, tenant_id: str, user_id: str) -> User | None:  # pyright: ignore[reportIncompatibleMethodOverride]
        self.asked.append(user_id)
        if self.down:
            raise ConnectionError("the directory is down")
        if self.answer is not None:
            return self.answer  # pyright: ignore[reportReturnType]
        groups = self.people.get(user_id)
        return None if groups is None else User(id=user_id, groups=groups)

    def search_principals(
        self, tenant_id: str, query: str, kinds: Collection[str], limit: int
    ) -> Sequence[FoundPrincipal]:
        return []

    def get_groups(self, tenant_id: str, ids: Collection[str]) -> Mapping[str, str]:
        return {id: NAMES[id] for id in ids if id in NAMES}

    def user(self, name: str) -> User:
        return User(id=name, groups=self.people.get(name, ()))


class DecidingGroupHost(GroupHost):
    """The same host, whose checks the ready-made model answers."""

    def authorize(self, check: AuthCheck) -> bool:
        return decide(check)


@contextmanager
def signed_in(db: Database, host: GroupHost) -> Generator[Users]:
    """Sessions of named users, with the groups the host puts them in."""
    scheduler = Scheduler(db, host, load_entry_points=False)
    with ExitStack() as stack:
        yield lambda name: stack.enter_context(scheduler.session("acme", host.user(name)))


@dataclass
class Bench:
    ws: WorkspaceOut
    scope: ResourceOut
    laser: ResourceOut
    use: BookingTypeOut
    other: BookingTypeOut


def make_bench(s: SchedulerSession) -> Bench:
    """Two instruments, open all day, and two booking types."""
    ws = workspace(s, "Lab")
    scope, laser = resource(s, "Scope", capacity=20), resource(s, "Laser", capacity=20)
    place(s, ws, scope)
    place(s, ws, laser)
    return Bench(ws, scope, laser, booking_type(s, ws, "Use"), booking_type(s, ws, "Other"))


def group_quota(s: SchedulerSession, bench: Bench, *groups: str, **kw: Any) -> QuotaOut:
    """Ten hours a week for each of `groups`, unless `kw` says otherwise."""
    data: dict[str, Any] = {
        "workspace_id": bench.ws.id,
        "name": "Instrument hours",
        "booking_type_ids": [bench.use.id],
        "unit": "hours",
        "per": "group",
        "group_ids": list(groups),
        "period": "week",
        "allowance": Decimal(10),
    }
    return s.quotas.create(QuotaIn(**(data | kw)))
