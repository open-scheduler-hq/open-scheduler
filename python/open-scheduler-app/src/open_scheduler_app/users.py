"""An instance admin's work on accounts (M7 spec §6.5; part D plan, decision 21): listing them, their flags, the second
factor's removal, deletion. The installation keeps an active instance admin: changes that could leave none lock the
instance admins' rows (`FOR UPDATE` on PostgreSQL, in id order; SQLite has one writer) and count them again."""

import logging
import uuid
from typing import TYPE_CHECKING, Final

from sqlalchemy import delete, or_, select
from sqlalchemy.orm import Session

from open_scheduler.data_out import IcsPlugin
from open_scheduler.errors import SchedulerError
from open_scheduler.plugins import Plugins
from open_scheduler.storage import lowercase

from .admins import admin_people, admin_principals, lock_organization
from .clock import Clock
from .errors import AppError
from .second_factor import disable
from .sessions import end_sessions
from .storage import MembershipRow, OrganizationRow, UserRow, reading, writing
from .tokens import revoke_all

if TYPE_CHECKING:
    from .state import AppState

__all__ = [
    "delete_user",
    "end_feed_addresses",
    "find_user",
    "lock_instance_admins",
    "remove_second_factor",
    "set_flags",
    "user_organizations",
    "users_page",
]

_log: Final = logging.getLogger("open_scheduler_app")
MAX_PAGE: Final = 200


def find_user(s: Session, user_id: uuid.UUID) -> UserRow:
    """The account; 404 `user.not_found`."""
    user = s.get(UserRow, user_id)
    if user is None:
        raise AppError(404, "user.not_found")
    return user


def lock_instance_admins(s: Session) -> list[UserRow]:
    """The active instance admins (not disabled), their rows locked until the write ends, in id order."""
    return list(
        s.scalars(
            select(UserRow)
            .where(UserRow.instance_admin.is_(True), UserRow.disabled_at.is_(None))
            .order_by(UserRow.id)
            .with_for_update(key_share=True)  # FOR NO KEY UPDATE: rows whose keys name a user can still be added
        )
    )


def _keeps_an_instance_admin(s: Session, user: UserRow) -> None:
    """409 `instance.last_admin` when `user` is the only active instance admin; locks them all first."""
    admins = lock_instance_admins(s)
    if [admin.id for admin in admins] == [user.id]:
        raise AppError(409, "instance.last_admin")


def set_flags(
    s: Session,
    user_id: uuid.UUID,
    *,
    disabled: bool | None = None,
    instance_admin: bool | None = None,
    email_verified: bool | None = None,
    clock: Clock,
) -> UserRow:
    """Change an account's flags; one left None stays. Disabling ends its sessions, pending sign-ins and email
    changes (decision 10) and revokes its tokens, for good; the last active instance admin can't be demoted or
    disabled (409 `instance.last_admin`). An organization's last admin may be disabled: a compromised account must be
    stoppable. Setting `email_verified` keeps the time it was first set; it joins nothing (auto-join is a sign-up's)."""
    if disabled is True or instance_admin is False:
        lock_instance_admins(s)  # before the user's row, in the order every such change locks them
    user = find_user(s, user_id)
    if (disabled is True and user.disabled_at is None) or (instance_admin is False and user.instance_admin):
        _keeps_an_instance_admin(s, user)
    now = clock.now()
    if disabled is True and user.disabled_at is None:
        user.disabled_at = now
        end_sessions(s, user.id, clock=clock)
        revoke_all(s, user.id)  # enabling it again brings none back (review M7)
    elif disabled is False:
        user.disabled_at = None
    if instance_admin is not None:
        user.instance_admin = instance_admin
    if email_verified is True and user.email_verified_at is None:
        user.email_verified_at = now
    elif email_verified is False:
        user.email_verified_at = None
    s.flush()
    return user


def end_feed_addresses(plugins: Plugins, s: Session, user_id: uuid.UUID) -> None:
    """The person's calendar feed addresses end in the write `s`, as their API tokens do on a reset or a disabling: a
    feed's address is a standing credential too (the whole-project review, A1). The feeds stay, so their owner gets new
    addresses by rotating them. Nothing without the `ics` plugin."""
    for active in plugins.active:
        if isinstance(active.plugin, IcsPlugin):
            active.plugin.revoke_addresses(s, str(user_id))


def remove_second_factor(s: Session, user_id: uuid.UUID, *, clock: Clock) -> bool:
    """Switch the account's second factor off for its owner, who lost it (spec §5.3): the secret and the recovery
    codes go, and every session ends. True when one was on."""
    find_user(s, user_id)
    was_on = disable(s, user_id)
    end_sessions(s, user_id, clock=clock)
    return was_on


def users_page(s: Session, *, q: str | None, cursor: str | None, limit: int) -> tuple[list[UserRow], str | None]:
    """A page of the installation's accounts by id, those whose name or email contains `q` (any case); the cursor
    of the next page (None at the end); 422 `cursor.invalid`."""
    statement = select(UserRow)
    if q:
        pattern = "%" + q.lower().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
        lower = lowercase(s)  # any case on both databases (the whole-project review, I6)
        statement = statement.where(
            or_(
                lower(UserRow.display_name).like(pattern, escape="\\"),
                lower(UserRow.email).like(pattern, escape="\\"),
            )
        )
    if cursor is not None:
        try:
            statement = statement.where(UserRow.id > uuid.UUID(cursor))
        except ValueError:
            raise AppError(422, "cursor.invalid") from None
    size = max(1, min(limit, MAX_PAGE))
    rows = list(s.scalars(statement.order_by(UserRow.id).limit(size + 1)))
    return rows[:size], str(rows[size - 1].id) if len(rows) > size else None


def user_organizations(s: Session, user_ids: list[uuid.UUID]) -> dict[uuid.UUID, list[OrganizationRow]]:
    """Each user's organizations, oldest membership first."""
    found: dict[uuid.UUID, list[OrganizationRow]] = {user_id: [] for user_id in user_ids}
    if not user_ids:
        return found
    rows = s.execute(
        select(MembershipRow.user_id, OrganizationRow)
        .join(OrganizationRow, OrganizationRow.id == MembershipRow.organization_id)
        .where(MembershipRow.user_id.in_(user_ids))
        .order_by(MembershipRow.joined_at, OrganizationRow.id)
    )
    for user_id, organization in rows:
        found[user_id].append(organization)
    return found


def delete_user(state: "AppState", user_id: uuid.UUID) -> None:
    """Delete an account (GDPR, spec decision 16), in decision 21's order: refused for the last active instance
    admin (409 `instance.last_admin`) and an organization's last admin (409 `member.last_admin`, `params` naming the
    organization), checked in a read and again in the write, which locks the instance admins' rows and the user's
    organizations in id order and deletes the user's row: its foreign keys take its memberships, group memberships,
    sessions, tokens, recovery codes and codes with it. After the commit, the library forgets their roles in each of
    their organizations; their bookings keep the id."""
    with reading(state.database) as s:
        user = find_user(s, user_id)
        organizations = sorted(s.scalars(select(MembershipRow.organization_id).where(MembershipRow.user_id == user_id)))
        if user.instance_admin and user.disabled_at is None:
            active = select(UserRow.id).where(UserRow.instance_admin.is_(True), UserRow.disabled_at.is_(None))
            if list(s.scalars(active)) == [user_id]:
                raise AppError(409, "instance.last_admin")
    # The principals are the library's: read with no app transaction open.
    principals = {organization: admin_principals(state.scheduler, organization) for organization in organizations}
    with reading(state.database) as s:
        for organization in organizations:
            if admin_people(s, organization, principals[organization]) == {user_id}:
                raise AppError(409, "member.last_admin", params={"organization_id": str(organization)})
    with writing(state.database) as s:
        admins = lock_instance_admins(s)
        if [admin.id for admin in admins] == [user_id]:
            raise AppError(409, "instance.last_admin")
        for organization in organizations:
            lock_organization(s, organization)
            if admin_people(s, organization, principals[organization]) == {user_id}:
                raise AppError(409, "member.last_admin", params={"organization_id": str(organization)})
        find_user(s, user_id)
        s.execute(delete(UserRow).where(UserRow.id == user_id).execution_options(synchronize_session=False))
    for organization in organizations:
        try:
            state.scheduler.purge_user(str(organization), str(user_id))
        except SchedulerError:  # a deleted account is nobody: what it's left with grants nothing
            _log.warning("the library kept a deleted account's roles in an organization", exc_info=True)
