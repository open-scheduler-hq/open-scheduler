"""Organizations, memberships and groups (M7 spec §4.3, §6.4). An organization is a tenant: its id, as text, is the
tenant id the hooks give the library. Every query here names the organization, since the library's tenant filter
doesn't cover the app's tables. The admin's changes (part D) go through `api.routes_organization`, which checks them
with the library first and counts the admins (`admins`)."""

import uuid
from collections.abc import Collection
from dataclasses import dataclass
from datetime import datetime
from typing import Final

from sqlalchemy import delete, func, or_, select, update
from sqlalchemy.orm import Session

from .accounts import check_name
from .clock import Clock
from .errors import AppError
from .second_factor import has_second_factor
from .storage import GroupMemberRow, GroupRow, MembershipRow, OrganizationRow, SessionRow, UserRow

__all__ = [
    "MANUAL",
    "Member",
    "Person",
    "active_members",
    "add_member",
    "at",
    "check_group_ids",
    "check_group_name",
    "create_organization",
    "find_group",
    "group_ids",
    "group_member_ids",
    "member",
    "member_groups",
    "members",
    "memberships",
    "people",
    "remove_membership",
]

MANUAL: Final = "manual"

MAX_PAGE: Final = 200


@dataclass(frozen=True)
class Person:
    """A member as other members see them: no email (spec §6.2)."""

    id: uuid.UUID
    display_name: str


def create_organization(
    s: Session, *, organization_id: uuid.UUID, name: str, owner: UserRow, clock: Clock
) -> OrganizationRow:
    """The organization with `owner` as its first member. The caller gave `owner` the library's owner role in the
    tenant first (`bootstrap_owner`, decision 15)."""
    try:
        checked = check_name(name)
    except AppError:
        raise AppError(
            422, "name.invalid", errors=[{"code": "name.invalid", "path": ["body", "name"], "params": {}}]
        ) from None
    organization = OrganizationRow(id=organization_id, name=checked, created_at=clock.now())
    s.add(organization)
    s.flush()
    add_member(s, organization_id, owner.id, clock=clock)
    return organization


def add_member(s: Session, organization_id: uuid.UUID, user_id: uuid.UUID, *, clock: Clock) -> MembershipRow:
    """The membership, made if it's missing."""
    found = member(s, organization_id, user_id)
    if found is not None:
        return found
    membership = MembershipRow(organization_id=organization_id, user_id=user_id, joined_at=clock.now())
    s.add(membership)
    s.flush()
    return membership


def member(s: Session, organization_id: uuid.UUID, user_id: uuid.UUID) -> MembershipRow | None:
    return s.get(MembershipRow, (organization_id, user_id))


def memberships(s: Session, user_id: uuid.UUID) -> list[OrganizationRow]:
    """The user's organizations, oldest membership first."""
    return list(
        s.scalars(
            select(OrganizationRow)
            .join(MembershipRow, MembershipRow.organization_id == OrganizationRow.id)
            .where(MembershipRow.user_id == user_id)
            .order_by(MembershipRow.joined_at, OrganizationRow.id)
        )
    )


def group_ids(s: Session, organization_id: uuid.UUID, user_id: uuid.UUID) -> tuple[str, ...]:
    """The ids of the user's groups in that organization, as the library's `User.groups` holds them."""
    found = s.scalars(
        select(GroupRow.id)
        .join(GroupMemberRow, GroupMemberRow.group_id == GroupRow.id)
        .where(GroupRow.organization_id == organization_id, GroupMemberRow.user_id == user_id)
        .order_by(GroupRow.id)
    )
    return tuple(str(group_id) for group_id in found)


def _escaped(text: str) -> str:
    return text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def people(
    s: Session, organization_id: uuid.UUID, *, q: str | None, cursor: str | None, limit: int
) -> tuple[list[Person], str | None]:
    """A page of the organization's active members by id (disabled ones aren't anyone's to pick, part C's M10), their
    names containing `q` (any case), and the cursor of the next page (None at the end); 422 `cursor.invalid` for a
    cursor this didn't give."""
    statement = (
        select(UserRow.id, UserRow.display_name)
        .join(MembershipRow, MembershipRow.user_id == UserRow.id)
        .where(MembershipRow.organization_id == organization_id, UserRow.disabled_at.is_(None))
    )
    if q:
        pattern = f"%{_escaped(q.lower())}%"
        statement = statement.where(func.lower(UserRow.display_name).like(pattern, escape="\\"))
    if cursor is not None:
        try:
            after = uuid.UUID(cursor)
        except ValueError:
            raise AppError(422, "cursor.invalid") from None
        statement = statement.where(UserRow.id > after)
    size = max(1, min(limit, MAX_PAGE))
    rows = s.execute(statement.order_by(UserRow.id).limit(size + 1)).all()
    page = [Person(id=row.id, display_name=row.display_name) for row in rows[:size]]
    return page, str(page[-1].id) if len(rows) > size else None


def _after(cursor: str | None) -> uuid.UUID | None:
    if cursor is None:
        return None
    try:
        return uuid.UUID(cursor)
    except ValueError:
        raise AppError(422, "cursor.invalid") from None


# --- members, as an admin sees them (part D plan, decision 18) --------------------------------------------------------


@dataclass(frozen=True)
class Member:
    id: uuid.UUID
    email: str
    display_name: str
    groups: tuple[uuid.UUID, ...]
    totp: bool
    disabled: bool
    last_sign_in_at: datetime | None
    last_sign_in_how: str | None
    joined_at: datetime


def member_groups(
    s: Session, organization_id: uuid.UUID, user_ids: Collection[uuid.UUID]
) -> dict[uuid.UUID, list[uuid.UUID]]:
    """The groups of the organization each user is in, by user."""
    found: dict[uuid.UUID, list[uuid.UUID]] = {user_id: [] for user_id in user_ids}
    if not user_ids:
        return found
    rows = s.execute(
        select(GroupMemberRow.user_id, GroupMemberRow.group_id)
        .join(GroupRow, GroupRow.id == GroupMemberRow.group_id)
        .where(GroupRow.organization_id == organization_id, GroupMemberRow.user_id.in_(list(user_ids)))
        .order_by(GroupMemberRow.group_id)
    )
    for user_id, group_id in rows:
        found[user_id].append(group_id)
    return found


def members(
    s: Session,
    organization_id: uuid.UUID,
    *,
    q: str | None = None,
    cursor: str | None = None,
    limit: int = 50,
    user_id: uuid.UUID | None = None,
) -> tuple[list[Member], str | None]:
    """A page of the organization's members by id, disabled ones too, those whose name or email contains `q` (any
    case); or only `user_id`. The cursor of the next page (None at the end); 422 `cursor.invalid`."""
    statement = (
        select(UserRow, MembershipRow.joined_at)
        .join(MembershipRow, MembershipRow.user_id == UserRow.id)
        .where(MembershipRow.organization_id == organization_id)
    )
    if user_id is not None:
        statement = statement.where(UserRow.id == user_id)
    if q:
        pattern = f"%{_escaped(q.lower())}%"
        statement = statement.where(
            or_(
                func.lower(UserRow.display_name).like(pattern, escape="\\"),
                func.lower(UserRow.email).like(pattern, escape="\\"),
            )
        )
    after = _after(cursor)
    if after is not None:
        statement = statement.where(UserRow.id > after)
    size = max(1, min(limit, MAX_PAGE))
    rows = s.execute(statement.order_by(UserRow.id).limit(size + 1)).all()
    groups = member_groups(s, organization_id, [row[0].id for row in rows[:size]])
    page = [
        Member(
            id=user.id,
            email=user.email,
            display_name=user.display_name,
            groups=tuple(groups[user.id]),
            totp=has_second_factor(user),
            disabled=user.disabled_at is not None,
            last_sign_in_at=user.last_sign_in_at,
            last_sign_in_how=user.last_sign_in_how,
            joined_at=joined_at,
        )
        for user, joined_at in rows[:size]
    ]
    return page, str(page[-1].id) if len(rows) > size else None


def active_members(s: Session, organization_id: uuid.UUID, user_ids: Collection[uuid.UUID]) -> set[uuid.UUID]:
    """Those of `user_ids` who are members of the organization and not disabled."""
    if not user_ids:
        return set()
    return set(
        s.scalars(
            select(MembershipRow.user_id)
            .join(UserRow, UserRow.id == MembershipRow.user_id)
            .where(
                MembershipRow.organization_id == organization_id,
                MembershipRow.user_id.in_(list(user_ids)),
                UserRow.disabled_at.is_(None),
            )
        )
    )


def remove_membership(s: Session, organization_id: uuid.UUID, user_id: uuid.UUID) -> None:
    """The user leaves the organization: their membership (and with it, by its foreign key, their API tokens there)
    and their places in its groups go, and their sessions there act in none of its."""
    groups = select(GroupRow.id).where(GroupRow.organization_id == organization_id)
    s.execute(
        delete(GroupMemberRow)
        .where(GroupMemberRow.user_id == user_id, GroupMemberRow.group_id.in_(groups))
        .execution_options(synchronize_session=False)
    )
    s.execute(
        update(SessionRow)
        .where(SessionRow.user_id == user_id, SessionRow.organization_id == organization_id)
        .values(organization_id=None)
        .execution_options(synchronize_session=False)
    )
    s.execute(
        delete(MembershipRow)
        .where(MembershipRow.organization_id == organization_id, MembershipRow.user_id == user_id)
        .execution_options(synchronize_session=False)
    )


# --- groups -----------------------------------------------------------------------------------------------------------


def find_group(s: Session, organization_id: uuid.UUID, group_id: uuid.UUID) -> GroupRow:
    """The organization's group; 404 `group.not_found` for one of another organization's, as for an unknown one."""
    found = s.get(GroupRow, group_id)
    if found is None or found.organization_id != organization_id:
        raise AppError(404, "group.not_found")
    return found


def group_member_ids(s: Session, group_id: uuid.UUID) -> list[uuid.UUID]:
    return list(
        s.scalars(
            select(GroupMemberRow.user_id).where(GroupMemberRow.group_id == group_id).order_by(GroupMemberRow.user_id)
        )
    )


def check_group_name(s: Session, organization_id: uuid.UUID, name: str, *, other_than: uuid.UUID | None = None) -> str:
    """A group's name, trimmed (as a display name, 422 `name.invalid`), not another group's of the organization in
    any case (409 `group.name_taken`). Call it in a write that locked the organization."""
    trimmed = check_name(name)
    taken = select(GroupRow.id).where(
        GroupRow.organization_id == organization_id, func.lower(GroupRow.name) == trimmed.lower()
    )
    if other_than is not None:
        taken = taken.where(GroupRow.id != other_than)
    if s.scalar(taken.limit(1)) is not None:
        raise AppError(409, "group.name_taken")
    return trimmed


def check_group_ids(s: Session, organization_id: uuid.UUID, given: list[uuid.UUID], field: str) -> list[GroupRow]:
    """The organization's groups `given` names, each once: 422 `group.not_found` or `value.duplicate` at its place."""
    found: list[GroupRow] = []
    seen: set[uuid.UUID] = set()
    for position, group_id in enumerate(given):
        if group_id in seen:
            raise AppError(422, "value.duplicate", errors=at("value.duplicate", field, position))
        seen.add(group_id)
        group = s.get(GroupRow, group_id)
        if group is None or group.organization_id != organization_id:
            raise AppError(422, "group.not_found", errors=at("group.not_found", field, position))
        found.append(group)
    return found


def at(code: str, field: str, position: int) -> list[dict[str, object]]:
    """A 422's item about the entry at `position` of the body's list `field`."""
    return [{"code": code, "path": ["body", field, position], "params": {}}]
