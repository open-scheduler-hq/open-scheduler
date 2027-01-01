"""A Gantt plan's members (M12 spec §5.2): the accounts listed as its managers, editors and viewers, and whom a manager
may add: the people in People who have an account and may open the product.

A plan keeps at least one listed manager (the product's admins manage every plan, but aren't of any), and its owner is
one of them. Only managers see the list, and whom they could add."""

import uuid
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from typing import Literal

from pydantic import BaseModel, ConfigDict
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from open_scheduler.engine.fields import Issue
from open_scheduler.errors import NotFound, SchedulerError, ValidationFailed
from open_scheduler.service import SchedulerSession
from open_scheduler.service.holders import assigned
from open_scheduler.storage import name_key
from open_scheduler.storage.models import Resource
from open_scheduler.storage.tenant import OSSession

from ..models import DirectoryRow, GanttMemberRow, GanttPlanRow
from .access import GanttContext, Role, plan_check, plan_role
from .live import announce

__all__ = [
    "LastManager",
    "NotAMember",
    "OwnerStays",
    "PlanCandidateOut",
    "PlanCandidatesOut",
    "PlanMemberChangeOut",
    "PlanMemberIn",
    "PlanMemberOut",
    "PlanMembersOut",
    "candidates",
    "check_candidate",
    "list_members",
    "names_of",
    "put_member",
    "remove_member",
    "seat",
]


class NotAMember(NotFound):
    default_code = "products.not_a_gantt_member"


class LastManager(SchedulerError):
    """A plan without a listed manager could be managed by the product's admins alone."""

    status = 409
    default_code = "products.gantt_last_manager"


class OwnerStays(SchedulerError):
    """The owner is a manager: another owner comes first."""

    status = 409
    default_code = "products.gantt_owner_stays"


class PlanMemberIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    role: Literal["manager", "editor", "viewer"]


class PlanMemberOut(BaseModel):
    """`name`: the person's in People, else the account's; null for an account nobody knows any more."""

    user_id: str
    name: str | None
    role: Literal["manager", "editor", "viewer"]
    owner: bool


class PlanMembersOut(BaseModel):
    items: list[PlanMemberOut]


class PlanMemberChangeOut(BaseModel):
    """The member as they are now, null once removed; and `own_role`, the caller's own role after the change, null when
    they took away their own access: the plan isn't there for them any more."""

    member: PlanMemberOut | None
    own_role: Literal["manager", "editor", "viewer"] | None


class PlanCandidateOut(BaseModel):
    user_id: str
    name: str


class PlanCandidatesOut(BaseModel):
    """People who can be added, by name; `more`: there are others, which a search finds."""

    items: list[PlanCandidateOut]
    more: bool


@dataclass(frozen=True)
class _Account:
    user_id: str
    name: str
    opens: bool  # may open the product, as far as can be told here


def _accounts(s: OSSession, context: GanttContext, *, only: str | None = None) -> list[_Account]:
    """The people in People who have an account and haven't left. Who is in a group only the host knows: with the
    product given to any group, everyone may be in it."""
    query = (
        select(Resource.user_id, Resource.name)
        .join(DirectoryRow, DirectoryRow.person_type_id == Resource.resource_type_id)
        .where(
            Resource.user_id.is_not(None),
            or_(Resource.active_until.is_(None), Resource.active_until >= context.today),
        )
    )
    if only is not None:
        query = query.where(Resource.user_id == only)
    holders = assigned(s, context.workspace_id, ("workspace.view",))
    anyone = holders.everyone or bool(holders.groups)
    return [_Account(id, name, anyone or id in holders.users) for id, name in s.execute(query) if id]


def check_candidate(
    session: SchedulerSession, s: OSSession, context: GanttContext, user_id: str, *, known: bool, field: str
) -> None:
    """422 at `field` unless the account may get a place in a plan: `products.gantt_no_candidate` for one that isn't
    there (`known`, which the host was asked before this operation) and, in the same words, for one nobody in People
    has; `products.gantt_no_access` for a person who can't open the product. The caller, who manages the plan, may
    always take a place themselves."""
    if user_id == session.user.id:
        return
    found = _accounts(s, context, only=user_id) if known else []
    if not found:
        raise ValidationFailed(
            [Issue("products.gantt_no_candidate", (field,))], "nobody in People has this account, or they have left"
        )
    if not found[0].opens:
        raise ValidationFailed([Issue("products.gantt_no_access", (field,))], "this person can't open Gantt plans")


def names_of(session: SchedulerSession, ids: Iterable[str | None]) -> dict[str, str]:
    """Names for accounts the caller may see: the person's in People, else the account's, which the host is asked for.
    So call it outside `read()` and `write()`."""
    wanted = {id for id in ids if id is not None}
    if not wanted:
        return {}
    with session.read() as s:
        people = (
            select(Resource.user_id, Resource.name)
            .join(DirectoryRow, DirectoryRow.person_type_id == Resource.resource_type_id)
            .where(Resource.user_id.in_(wanted))
        )
        names = {id: name for id, name in s.execute(people) if id}
    missing = wanted - names.keys()
    return names | {u.id: u.display_name for u in session.names.users(missing) if u.display_name}


def _rows(s: Session, plan: GanttPlanRow) -> Sequence[GanttMemberRow]:
    return s.scalars(select(GanttMemberRow).where(GanttMemberRow.plan_id == plan.id)).all()


def seat(s: Session, plan: GanttPlanRow, user_id: str, role: Role) -> None:
    """Give the account this role in the plan, whose row the caller locked."""
    row = next((r for r in _rows(s, plan) if r.user_id == user_id), None)
    if row is None:
        s.add(GanttMemberRow(plan_id=plan.id, user_id=user_id, role=role))
    else:
        row.role = role
    s.flush()


def _keep_a_manager(s: Session, plan: GanttPlanRow, user_id: str) -> None:
    """Refuse to take the manager's role from the last one who has it, and from the owner."""
    roles = {r.user_id: r.role for r in _rows(s, plan)}
    if roles.get(user_id) != "manager":
        return
    if list(roles.values()).count("manager") == 1:
        raise LastManager("a plan keeps at least one manager")
    if user_id == plan.owner_id:
        raise OwnerStays("the plan's owner is one of its managers: choose another owner first")


def list_members(session: SchedulerSession, plan_id: uuid.UUID) -> PlanMembersOut:
    with session.read() as s:
        plan = plan_check(session, plan_id, "manager").plan
        owner = plan.owner_id
        rows = [(r.user_id, r.role) for r in _rows(s, plan)]
    names = names_of(session, [id for id, _ in rows])
    found = [
        PlanMemberOut.model_validate({"user_id": id, "name": names.get(id), "role": role, "owner": id == owner})
        for id, role in rows
    ]
    return PlanMembersOut(items=sorted(found, key=lambda m: (name_key(m.name or m.user_id), m.user_id)))


def put_member(session: SchedulerSession, plan_id: uuid.UUID, user_id: str, data: PlanMemberIn) -> PlanMemberChangeOut:
    """Add an account to the plan, or change its role there. One that is listed already may always be changed, also
    when it is switched off or its person has left."""
    with session.read():
        plan_check(session, plan_id, "manager")  # before the host is asked: nobody else learns who has an account
    known = session.known_user(user_id)
    with session.write() as s:
        found = plan_check(session, plan_id, "manager", lock=True)
        plan = found.plan
        if data.role != "manager":
            _keep_a_manager(s, plan, user_id)
        listed = {r.user_id: r.role for r in _rows(s, plan)}
        if user_id not in listed:
            check_candidate(session, s, found.context, user_id, known=known, field="user_id")
        seat(s, plan, user_id, data.role)
        if listed.get(user_id) != data.role:
            announce(session, plan)
        own, owner = plan_role(s, session, plan), plan.owner_id == user_id
    name = names_of(session, [user_id]).get(user_id)
    return PlanMemberChangeOut(
        member=PlanMemberOut(user_id=user_id, name=name, role=data.role, owner=owner), own_role=own
    )


def remove_member(session: SchedulerSession, plan_id: uuid.UUID, user_id: str) -> PlanMemberChangeOut:
    with session.write() as s:
        plan = plan_check(session, plan_id, "manager", lock=True).plan
        row = next((r for r in _rows(s, plan) if r.user_id == user_id), None)
        if row is None:
            raise NotAMember("this account isn't listed in the plan")
        _keep_a_manager(s, plan, user_id)
        s.delete(row)
        s.flush()
        announce(session, plan, lost=() if plan.access == "open" else (user_id,))
        return PlanMemberChangeOut(member=None, own_role=plan_role(s, session, plan))


def candidates(session: SchedulerSession, plan_id: uuid.UUID, *, q: str | None, limit: int) -> PlanCandidatesOut:
    """Whom a manager may add: people with an account who can open the product and aren't listed yet, by name. Names
    and accounts alone: whatever else People keeps private stays there. Accounts the host doesn't know now, such as
    those switched off, are left out, since `put_member` refuses them; the host is asked about no more than it takes
    to fill the page."""
    needle = name_key(" ".join(q.split())) if q else ""
    with session.read() as s:
        found = plan_check(session, plan_id, "manager")
        listed = {r.user_id for r in _rows(s, found.plan)}
        offered = [
            PlanCandidateOut(user_id=a.user_id, name=a.name)
            for a in _accounts(s, found.context)
            if a.opens and a.user_id not in listed and needle in name_key(a.name)
        ]
    offered.sort(key=lambda a: (name_key(a.name), a.user_id))
    items: list[PlanCandidateOut] = []
    size = limit + 1  # one more tells whether there are others
    for start in range(0, len(offered), size):
        part = offered[start : start + size]
        known = {user.id for user in session.names.users(a.user_id for a in part)}
        items += [a for a in part if a.user_id in known]
        if len(items) > limit:
            break
    return PlanCandidatesOut(items=items[:limit], more=len(items) > limit)
