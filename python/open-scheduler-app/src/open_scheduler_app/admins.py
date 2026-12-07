"""An organization's admins, by people (M7 spec §6.4; part D plan, decision 17). The library counts assignments (its
`LastAdmin`); the app counts the active members those assignments make admins, so a change that leaves an
organization without one is refused, also when two admins act at once: the organization's row is locked inside the
app's write, the change flushed, and the people counted again."""

import uuid

from sqlalchemy import select
from sqlalchemy.orm import Session

from open_scheduler.service import Principals, Scheduler
from open_scheduler.storage import Database

from .errors import AppError
from .storage import GroupMemberRow, GroupRow, MembershipRow, OrganizationRow, UserRow, reading

__all__ = ["admin_people", "admin_principals", "is_admin", "keep_an_admin", "lock_organization"]


def _uuids(values: frozenset[str]) -> set[uuid.UUID]:
    found: set[uuid.UUID] = set()
    for value in values:
        try:
            found.add(uuid.UUID(value))
        except ValueError:
            continue
    return found


def admin_principals(scheduler: Scheduler, organization_id: uuid.UUID) -> Principals:
    """Whom the organization's tenant-wide assignments give `tenant.admin`. Read with no app transaction open."""
    return scheduler.principals(str(organization_id), "tenant.admin")


def admin_people(s: Session, organization_id: uuid.UUID, principals: Principals) -> set[uuid.UUID]:
    """The organization's active members (not disabled) whom `principals` name: as users, as members of the
    organization's groups they name, or all of them for everyone."""
    active = (
        select(MembershipRow.user_id)
        .join(UserRow, UserRow.id == MembershipRow.user_id)
        .where(MembershipRow.organization_id == organization_id, UserRow.disabled_at.is_(None))
    )
    if principals.everyone:
        return set(s.scalars(active))
    found: set[uuid.UUID] = set()
    users = _uuids(principals.users)
    if users:
        found |= set(s.scalars(active.where(MembershipRow.user_id.in_(users))))
    groups = _uuids(principals.groups)
    if groups:
        found |= set(
            s.scalars(
                active.join(GroupMemberRow, GroupMemberRow.user_id == MembershipRow.user_id)
                .join(GroupRow, GroupRow.id == GroupMemberRow.group_id)
                .where(GroupRow.organization_id == organization_id, GroupRow.id.in_(groups))
            )
        )
    return found


def lock_organization(s: Session, organization_id: uuid.UUID) -> OrganizationRow:
    """The organization's row, locked until the write ends (`FOR UPDATE` on PostgreSQL; SQLite has one writer):
    changes to who its admins are go one at a time. 404 `organization.not_found`."""
    # FOR NO KEY UPDATE (review I3): it serializes the admins' writes, yet lets rows whose keys name the organization
    # (a token, a membership) be added meanwhile, so neither waits on the other's row.
    row = s.scalar(select(OrganizationRow).where(OrganizationRow.id == organization_id).with_for_update(key_share=True))
    if row is None:
        raise AppError(404, "organization.not_found")
    return row


def keep_an_admin(s: Session, organization_id: uuid.UUID, principals: Principals, before: set[uuid.UUID]) -> None:
    """After a change in a write that locked the organization: flush it and count the admins again; 409
    `member.last_admin` (the write rolls back) when there was one before and nobody is left."""
    s.flush()
    if before and not admin_people(s, organization_id, principals):
        raise AppError(409, "member.last_admin")


def is_admin(scheduler: Scheduler, database: Database, organization_id: uuid.UUID, user_id: uuid.UUID) -> bool:
    """Whether the user is one of the organization's admins now."""
    principals = admin_principals(scheduler, organization_id)
    with reading(database) as s:
        return user_id in admin_people(s, organization_id, principals)
