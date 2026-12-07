"""Organizations, memberships and groups (M7 spec §4.3). An organization is a tenant: its id, as text, is the tenant
id the hooks give the library. Every query here names the organization, since the library's tenant filter doesn't
cover the app's tables."""

import uuid
from dataclasses import dataclass
from typing import Final

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .accounts import check_name
from .clock import Clock
from .errors import AppError
from .storage import GroupMemberRow, GroupRow, MembershipRow, OrganizationRow, UserRow

__all__ = ["Person", "add_member", "create_organization", "group_ids", "member", "memberships", "people"]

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
    """A page of the organization's members by id, their names containing `q` (any case), and the cursor of the
    next page (None at the end); 422 `cursor.invalid` for a cursor this didn't give."""
    statement = (
        select(UserRow.id, UserRow.display_name)
        .join(MembershipRow, MembershipRow.user_id == UserRow.id)
        .where(MembershipRow.organization_id == organization_id)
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
