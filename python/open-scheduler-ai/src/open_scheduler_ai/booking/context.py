"""What the model is given for a booking (M9 spec §4.2, §2.8): the workspace, the
types and resources the person may book, their own resource, and the time in the workspace's zone. Read as the person,
in one read, and never with a transaction open across the provider call."""

import re
import uuid
from collections.abc import Collection
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Final
from zoneinfo import ZoneInfo

from open_scheduler.errors import Forbidden
from open_scheduler.schemas import BookingTypeOut, ResourceOut, WorkspaceOut
from open_scheduler.service import SchedulerSession

__all__ = ["MAX_RESOURCES", "BookableResource", "BookableType", "BookingContext", "booking_context"]

MAX_RESOURCES: Final = 200
_TOKEN: Final = re.compile(r"\d+|[^\W\d_]{3,}")


@dataclass(frozen=True)
class BookableType:
    id: str
    name: str
    granularity: str
    minute_step: int
    tentative: bool
    default_amount: float | None


@dataclass(frozen=True)
class BookableResource:
    id: str
    name: str
    type_name: str
    capacity: float | None  # only where an amount can be chosen (decision 10)
    unit: str | None
    yours: bool
    not_for: tuple[str, ...]  # the types an `allowed_users` or a plugin's rule refuses it for


@dataclass(frozen=True)
class BookingContext:
    workspace: WorkspaceOut
    now: datetime  # in the workspace's zone
    types: tuple[BookableType, ...]
    resources: tuple[BookableResource, ...]
    own: str | None  # the person's own resource, when it's bookable here
    shortened: int  # how many bookable resources the list leaves out

    def type(self, type_id: str) -> BookableType | None:
        return next((t for t in self.types if t.id == type_id), None)

    def resource(self, resource_id: str) -> BookableResource | None:
        return next((r for r in self.resources if r.id == resource_id), None)


def _tokens(text: str) -> set[str]:
    return set(_TOKEN.findall(text.casefold()))


def _amount_shown(capacity: float, types: list[BookingTypeOut]) -> bool:
    """The form's `amountShown`: not for a resource of capacity 1 with no type defaulting to an amount but 1."""
    return capacity != 1 or any(t.default_amount not in (None, 1) for t in types)


def _ranked(resources: list[BookableResource], text: str) -> list[BookableResource]:
    """The list as decision 3 orders it past 200: the own resource, then by shared tokens, then the tree's order."""
    wanted = _tokens(text)
    order = {r.id: index for index, r in enumerate(resources)}
    return sorted(resources, key=lambda r: (not r.yours, -len(wanted & _tokens(r.name)), order[r.id]))


def booking_context(
    session: SchedulerSession,
    workspace_id: uuid.UUID,
    text: str,
    *,
    private_types: bool,
    now: datetime,
    keep: Collection[str] = (),
    locale: str = "en",
) -> BookingContext:
    """What the person may book in the workspace, as decision 2 reads it. `Forbidden` without `workspace.book`;
    `NotFound` for a workspace the tenant hasn't. Past 200 resources, those in `keep` stay first (part D: a tool
    names its resources). Capacity units are in the language of `locale`, the person's."""
    with session.read():
        workspace = session.workspaces.get(workspace_id)
        session.authorize("workspace.book", workspace)
        try:
            session.authorize("workspace.book_others", workspace)
            others = True
        except Forbidden:
            others = False
        read = session.timeline(workspace_id, start=now, end=now + timedelta(minutes=1))
        open_types = [
            t
            for t in read.booking_types
            if not t.archived and not t.prototype and (private_types or t.privacy != "private")
        ]
        refused: dict[str, set[str]] = {}
        for kind in open_types:
            if not any(rule.kind in ("allowed_users", "plugin") for rule in kind.rules):  # M10 spec §3.8
                continue
            answer = session.principal_directory.allowed_resources(workspace_id, kind.id)
            for item in answer.refused:
                if item.reject:
                    refused.setdefault(str(item.resource_id), set()).add(str(kind.id))
    kinds = {k.id: k for k in read.resource_types}
    placed = {n.resource_id for n in read.nodes if n.resource_id is not None}
    me = session.user.id
    people = {k.id for k in read.resource_types if k.people}  # M3 spec §2.3
    people |= {r.resource_type_id for r in read.resources if r.user_id is not None}
    every = {str(t.id) for t in open_types}
    bookable: list[BookableResource] = []
    for resource in read.resources:
        if resource.id not in placed or not _yours_or_allowed(resource, me, others, people):
            continue
        not_for = refused.get(str(resource.id), set())
        if every and not_for >= every:
            continue
        kind = kinds.get(resource.resource_type_id)
        shown = _amount_shown(float(resource.capacity), open_types)
        bookable.append(
            BookableResource(
                id=str(resource.id),
                name=resource.name,
                type_name=kind.name if kind else "",
                capacity=float(resource.capacity) if shown else None,
                unit=kind.unit_label(locale) if shown and kind else None,
                yours=resource.user_id == me,
                not_for=tuple(sorted(not_for)),
            )
        )
    shortened = max(0, len(bookable) - MAX_RESOURCES)
    if shortened:
        kept = [r for r in bookable if r.id in keep]
        rest = [r for r in _ranked(bookable, text) if r.id not in keep]
        bookable = (kept + rest)[: max(MAX_RESOURCES, len(kept))]
    own = next((r.id for r in bookable if r.yours), None)
    zone = ZoneInfo(read.workspace.time_zone)
    return BookingContext(
        workspace=read.workspace,
        now=now.astimezone(zone),
        types=tuple(
            BookableType(
                id=str(t.id),
                name=t.name,
                granularity=t.granularity,
                minute_step=t.minute_step,
                tentative=t.tentative,
                default_amount=None if t.default_amount is None else float(t.default_amount),
            )
            for t in open_types
        ),
        resources=tuple(bookable),
        own=own,
        shortened=shortened,
    )


def _yours_or_allowed(resource: ResourceOut, me: str, others: bool, people: Collection[uuid.UUID]) -> bool:
    """Whether the person may book with it, and its name may go to the model: anything with `workspace.book_others`;
    else their own row and items, never another person's row (M3 spec §2.2: one's own booking has no other user among
    its resources). A row no one is linked to is a person's when its type is one of `people`: a type whose rows are
    people, or one with a row linked to someone in the workspace. A colleague not linked yet is a person all the
    same."""
    if others or resource.user_id == me:
        return True
    return resource.user_id is None and resource.resource_type_id not in people
