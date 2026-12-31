"""Organizations, memberships and groups (M7 spec §4.3, §6.4). An organization is a tenant: its id, as text, is the
tenant id the hooks give the library. Every query here names the organization, since the library's tenant filter
doesn't cover the app's tables. The admin's changes (part D) go through `api.routes_organization`, which checks them
with the library first and counts the admins (`admins`)."""

import logging
import uuid
from base64 import urlsafe_b64encode
from collections.abc import Callable, Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any, Final, cast

from sqlalchemy import CursorResult, delete, func, or_, select, update
from sqlalchemy.dialects import postgresql, sqlite
from sqlalchemy.orm import Session

from open_scheduler.errors import LastAdmin
from open_scheduler.storage import lowercase

from .accounts import check_name
from .clock import Clock
from .domains import ascii_domain, email_domain
from .errors import AppError
from .org_settings import organization_settings
from .paging import MAX_PAGE, page_by_name
from .second_factor import has_second_factor
from .storage import (
    GroupMemberRow,
    GroupRow,
    MembershipRow,
    OidcProviderRow,
    OrganizationRow,
    SessionRow,
    SettingRow,
    UserRow,
    reading,
    writing,
)

if TYPE_CHECKING:
    from .state import AppState

__all__ = [
    "ACCOUNTS_TO_FORGET",
    "MANUAL",
    "MAX_DOMAINS",
    "PENDING_DELETES",
    "TENANT_KEPT",
    "Member",
    "Person",
    "active_members",
    "add_member",
    "add_owner",
    "at",
    "auto_join",
    "check_domains",
    "check_group_ids",
    "check_group_name",
    "claimed_by",
    "claiming",
    "create_organization",
    "delete_organization",
    "delete_pending_tenants",
    "email_domain",
    "find_group",
    "forget_account",
    "forget_leftovers",
    "forget_pending_accounts",
    "group_ids",
    "group_member_ids",
    "join_organization",
    "member",
    "member_by_email",
    "member_count",
    "member_groups",
    "members",
    "memberships",
    "note_to_forget",
    "organizations_page",
    "people",
    "remove_membership",
    "still_owner",
]

MANUAL: Final = "manual"
PENDING_DELETES: Final = "tenants_to_delete"
"""The setting that lists the deleted organizations whose library tenant housekeeping deletes (again): each entry
`{tenant_id, deleted_at, done_at}`, `done_at` None until a delete of the tenant has succeeded."""
ACCOUNTS_TO_FORGET: Final = "forget_account:"
"""How the settings begin that say who left an organization, or was deleted, while the library still keeps something of
them there: one each, `{tenant_id, user_id}`, from the write that removed them until the library has forgotten them or
they are back. One each, as a purge holds its own until it ends, which may take long."""
TENANT_KEPT: Final = timedelta(hours=24)
"""How long an entry stays after its tenant's delete succeeded: rows a request still running then committed go too."""
MAX_DOMAINS: Final = 50

_log: Final = logging.getLogger("open_scheduler_app")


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
    """The membership, made if it's missing. What the library was still to forget of them there is theirs again: a
    repeat now would take what they are given from here on (`forget_leftovers` came before)."""
    found = member(s, organization_id, user_id)
    if found is not None:
        return found
    membership = MembershipRow(organization_id=organization_id, user_id=user_id, joined_at=clock.now())
    s.add(membership)
    s.flush()
    _take_note(s, organization_id, user_id)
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


def member_by_email(s: Session, organization_id: uuid.UUID, key: str) -> Person | None:
    """The organization's enabled member whose email has this key (`accounts.email_key`), or None."""
    row = s.execute(
        select(UserRow.id, UserRow.display_name)
        .join(MembershipRow, MembershipRow.user_id == UserRow.id)
        .where(
            MembershipRow.organization_id == organization_id,
            UserRow.email_key == key,
            UserRow.disabled_at.is_(None),
        )
    ).first()
    return Person(id=row.id, display_name=row.display_name) if row is not None else None


def _escaped(text: str) -> str:
    return text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def people(
    s: Session, organization_id: uuid.UUID, *, q: str | None, cursor: str | None, limit: int
) -> tuple[list[Person], str | None]:
    """A page of the organization's active members by name (disabled ones aren't anyone's to pick, part C's M10), their
    names containing `q` (any case), and the cursor of the next page (None at the end); 422 `cursor.invalid` for a
    cursor this didn't give."""
    statement = (
        select(UserRow.id, UserRow.display_name)
        .join(MembershipRow, MembershipRow.user_id == UserRow.id)
        .where(MembershipRow.organization_id == organization_id, UserRow.disabled_at.is_(None))
    )
    if q:
        pattern = f"%{_escaped(q.lower())}%"
        statement = statement.where(lowercase(s)(UserRow.display_name).like(pattern, escape="\\"))
    rows, following = page_by_name(s, statement, cursor=cursor, limit=limit)
    return [Person(id=row.id, display_name=row.display_name) for row in rows], following


def _after(cursor: str | None) -> uuid.UUID | None:
    if cursor is None:
        return None
    try:
        return uuid.UUID(cursor)
    except ValueError:
        raise AppError(422, "cursor.invalid") from None


# --- members, as an admin sees them -----------------------------------------------------------------------------------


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
    """A page of the organization's members by name, disabled ones too, those whose name or email contains `q` (any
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
        lower = lowercase(s)
        statement = statement.where(
            or_(
                lower(UserRow.display_name).like(pattern, escape="\\"),
                lower(UserRow.email).like(pattern, escape="\\"),
            )
        )
    rows, following = page_by_name(s, statement, cursor=cursor, limit=limit)
    groups = member_groups(s, organization_id, [row[0].id for row in rows])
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
        for user, joined_at, *_ in rows
    ]
    return page, following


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
    and their places in its groups go, and their sessions there act in none of its. What the library keeps of them there
    is noted, for `forget_account` after the commit."""
    note_to_forget(s, [organization_id], user_id)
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
        GroupRow.organization_id == organization_id, lowercase(s)(GroupRow.name) == trimmed.lower()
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


# --- the instance admin's: organizations, owners, auto-join -----------------------------------------------------------


def organizations_page(
    s: Session, *, q: str | None, cursor: str | None, limit: int
) -> tuple[list[tuple[OrganizationRow, int]], str | None]:
    """A page of the installation's organizations by id, with their member counts, those whose name contains `q`
    (any case); the cursor of the next page (None at the end); 422 `cursor.invalid`."""
    counts = (
        select(MembershipRow.organization_id, func.count().label("members"))
        .group_by(MembershipRow.organization_id)
        .subquery()
    )
    statement = select(OrganizationRow, func.coalesce(counts.c.members, 0)).outerjoin(
        counts, counts.c.organization_id == OrganizationRow.id
    )
    if q:
        pattern = f"%{_escaped(q.lower())}%"
        statement = statement.where(lowercase(s)(OrganizationRow.name).like(pattern, escape="\\"))
    after = _after(cursor)
    if after is not None:
        statement = statement.where(OrganizationRow.id > after)
    size = max(1, min(limit, MAX_PAGE))
    rows = [(row, int(members)) for row, members in s.execute(statement.order_by(OrganizationRow.id).limit(size + 1))]
    return rows[:size], str(rows[size - 1][0].id) if len(rows) > size else None


def member_count(s: Session, organization_id: uuid.UUID) -> int:
    return (
        s.scalar(
            select(func.count()).select_from(MembershipRow).where(MembershipRow.organization_id == organization_id)
        )
        or 0
    )


def check_domains(domains: Sequence[str], field: str = "auto_join_domains") -> list[str]:
    """Domains as stored (an organization's auto-join domains): each one's form for comparing (`ascii_domain`, IDNA
    2008), each once, in the order given; 422 `domain.invalid` at the first that isn't a domain name (a URL, an
    address, a single label, a wildcard)."""
    found: list[str] = []
    for position, value in enumerate(domains):
        domain = ascii_domain(value)
        if domain is None:
            raise AppError(422, "domain.invalid", errors=at("domain.invalid", field, position))
        if domain not in found:
            found.append(domain)
    return found


def forget_leftovers(state: "AppState", organization_id: uuid.UUID, user_id: uuid.UUID) -> None:
    """A user who isn't a member of the organization loses whatever the library still assigns them there (decision
    17: a removal that stopped half way), so joining can't bring it back. The last admin's assignment stays: it
    grants nothing to one who isn't a member, and only an owner invitation or an instance admin can then make them
    one. Then nothing is left to forget later (`ACCOUNTS_TO_FORGET`): what they are given next, such as an owner's
    role before the membership, is theirs to keep. Asks the library: call it with no write open."""
    with reading(state.database) as s:
        if member(s, organization_id, user_id) is not None:
            return
    try:
        state.scheduler.purge_user(str(organization_id), str(user_id))
    except LastAdmin:
        _log.warning("a former member about to rejoin an organization kept its last admin's role")
    with writing(state.database) as s:  # waits for a repeat that is running, which holds the note
        _take_note(s, organization_id, user_id)


def add_owner(state: "AppState", organization_id: uuid.UUID, user_id: uuid.UUID) -> None:
    """Make an account an owner of the organization (an instance admin's): its leftovers there go, then the library
    makes it the tenant's owner, then the app makes it a member (as setup does: the library's role first), and an owner
    once more if need be (`still_owner`)."""
    forget_leftovers(state, organization_id, user_id)
    state.scheduler.bootstrap_owner(str(organization_id), str(user_id))
    with writing(state.database) as s:
        add_member(s, organization_id, user_id, clock=state.clock)
    still_owner(state, organization_id, user_id)


def still_owner(state: "AppState", organization_id: uuid.UUID, user_id: uuid.UUID) -> None:
    """After the write that made an owner a member: the purge of a removal at that very moment may have come between the
    library's role and the membership, and taken the role. None comes any more now."""
    if str(user_id) not in state.scheduler.owner_ids(str(organization_id)):
        state.scheduler.bootstrap_owner(str(organization_id), str(user_id))


def claimed_by(s: Session, email: str) -> list[uuid.UUID]:
    """The organizations whose auto-join domains hold the domain of `email`, exactly, in id order."""
    domain = email_domain(email)
    if domain is None:
        return []
    rows = s.execute(select(OrganizationRow.id, OrganizationRow.auto_join_domains).order_by(OrganizationRow.id))
    return [organization for organization, domains in rows if isinstance(domains, list) and domain in domains]


def claiming(s: Session, user: UserRow) -> list[uuid.UUID]:
    """The organizations whose auto-join domains hold the domain of the user's address, exactly, that they aren't a
    member of, in id order."""
    return [organization for organization in claimed_by(s, user.email) if member(s, organization, user.id) is None]


def _join_groups(s: Session, organization_id: uuid.UUID, user_id: uuid.UUID, groups: Sequence[uuid.UUID]) -> None:
    """The user joins those of `groups` that are the organization's manual groups."""
    for group_id in groups:
        group = s.get(GroupRow, group_id)
        usable = group is not None and group.organization_id == organization_id and group.source == MANUAL
        if usable and s.get(GroupMemberRow, (group_id, user_id)) is None:
            s.add(GroupMemberRow(group_id=group_id, user_id=user_id))


def join_organization(
    s: Session, organization_id: uuid.UUID, user_id: uuid.UUID, groups: Sequence[uuid.UUID], *, clock: Clock
) -> bool:
    """A new account joins the organization (a provider's), with `groups`, else the
    organization's default groups, those that are its manual groups. False, with nothing changed, when the
    organization is gone or the account is a member already."""
    organization = s.get(OrganizationRow, organization_id)
    if organization is None or member(s, organization_id, user_id) is not None:
        return False
    add_member(s, organization_id, user_id, clock=clock)
    _join_groups(s, organization_id, user_id, groups or organization_settings(organization).default_groups)
    s.flush()
    return True


def auto_join(state: "AppState", user_id: uuid.UUID, *, only: uuid.UUID | None = None) -> list[uuid.UUID]:
    """The organizations an account joins once its sign-up address is verified the first time, by the account's
    holder (decision 22): those `claiming` it (`only` that one, when given: a provider bound to it vouched for the
    address), each with its default groups that are left, after what a half-finished removal left of the account
    there is gone (`forget_leftovers`); an organization where that fails is left out, for its admin to invite them: the
    address stays verified, so an error would say the wrong thing. The organizations it joined. Call it after the
    verifying write committed."""
    with reading(state.database) as s:
        user = s.get(UserRow, user_id)
        if user is None or user.disabled_at is not None or user.email_verified_at is None:
            return []
        found = [organization for organization in claiming(s, user) if only is None or organization == only]
    joined: list[uuid.UUID] = []
    if not found:
        return joined
    clean: list[uuid.UUID] = []
    for organization_id in found:
        try:
            forget_leftovers(state, organization_id, user_id)
        except Exception as error:
            said = "account %s doesn't join organization %s by its address: what it had there couldn't be removed (%s)"
            _log.warning(said, user_id, organization_id, type(error).__name__)
        else:
            clean.append(organization_id)
    with writing(state.database) as s:
        for organization_id in clean:
            organization = s.get(OrganizationRow, organization_id)
            if organization is None or member(s, organization_id, user_id) is not None:
                continue
            add_member(s, organization_id, user_id, clock=state.clock)
            _join_groups(s, organization_id, user_id, organization_settings(organization).default_groups)
            joined.append(organization_id)
        s.flush()
    return joined


# --- what is left to do in the library --------------------------------------------------------------------------------


def _insert(s: Session) -> postgresql.Insert | sqlite.Insert:
    return (postgresql if s.get_bind().dialect.name == "postgresql" else sqlite).insert(SettingRow)


def _pending(s: Session) -> tuple[SettingRow, list[dict[str, Any]]]:
    """The pending tenants' row, locked (created empty if missing, also by two writes at once), and its entries."""
    s.execute(_insert(s).values(key=PENDING_DELETES, value=[]).on_conflict_do_nothing())
    locked = select(SettingRow).where(SettingRow.key == PENDING_DELETES).with_for_update()
    row = s.scalars(locked.execution_options(populate_existing=True)).one()
    return row, _entries(row.value)


def _entries(stored: object) -> list[dict[str, Any]]:
    """The pending list's entries, as stored (anything else in it left out)."""
    if not isinstance(stored, list):
        return []
    return [dict(cast("dict[str, Any]", entry)) for entry in cast("list[object]", stored) if isinstance(entry, dict)]


def _note_key(organization_id: uuid.UUID, user_id: uuid.UUID) -> str:
    """60 characters: the column takes 64, too few for the two ids as they are written."""
    ids = (urlsafe_b64encode(id.bytes).decode().rstrip("=") for id in (organization_id, user_id))
    return ACCOUNTS_TO_FORGET + ":".join(ids)


def note_to_forget(s: Session, organization_ids: Iterable[uuid.UUID], user_id: uuid.UUID) -> None:
    """In the write that removes the user from the organizations, so it's known whatever happens after its commit."""
    for id in organization_ids:
        value = {"tenant_id": str(id), "user_id": str(user_id)}
        s.execute(_insert(s).values(key=_note_key(id, user_id), value=value).on_conflict_do_nothing())


def _take_note(s: Session, organization_id: uuid.UUID, user_id: uuid.UUID) -> bool:
    """Delete the entry, which stays locked until the write ends; False when it isn't there (any more)."""
    mine = delete(SettingRow).where(SettingRow.key == _note_key(organization_id, user_id))
    return cast("CursorResult[Any]", s.execute(mine.execution_options(synchronize_session=False))).rowcount == 1


def _still_noted(organization_id: uuid.UUID, user_id: uuid.UUID) -> Callable[[Session], bool]:
    """`purge_user`'s `only_if`: the entry goes in the purge's own write, so it stays when the purge fails; and
    whoever comes back at that moment (`forget_leftovers`, `add_member`) waits for the purge, or has taken it."""

    def asked(purging: Session) -> bool:
        with Session(bind=purging.connection(), expire_on_commit=False) as s:
            return _take_note(s, organization_id, user_id)

    return asked


def forget_account(state: "AppState", organization_id: uuid.UUID, user_id: uuid.UUID) -> bool:
    """The library forgets a user noted by `note_to_forget`; False, logged, when it fails: the entry stays, and
    housekeeping tries again. Never an error, as the user is gone from the app by then. The log names the kind of
    error only: its words may hold more than ids."""
    try:
        state.scheduler.purge_user(str(organization_id), str(user_id), only_if=_still_noted(organization_id, user_id))
    except LastAdmin:
        _log.info("the library keeps account %s in organization %s, its last admin, for now", user_id, organization_id)
        return False
    except Exception as error:
        said = "the library still keeps account %s in organization %s (%s); housekeeping tries again"
        _log.warning(said, user_id, organization_id, type(error).__name__)
        return False
    return True


def forget_pending_accounts(state: "AppState") -> int:
    """Housekeeping's part: `forget_account` for everyone still noted. How many the library has forgotten."""
    noted = select(SettingRow.value).where(SettingRow.key.startswith(ACCOUNTS_TO_FORGET, autoescape=True))
    with reading(state.database) as s:
        entries = _entries(list(s.scalars(noted.order_by(SettingRow.key))))
    return sum(forget_account(state, uuid.UUID(entry["tenant_id"]), uuid.UUID(entry["user_id"])) for entry in entries)


# --- deleting an organization (M10 spec §3.14) ------------------------------------------------------------------------


def delete_organization(
    state: "AppState", user_id: uuid.UUID, instance_admin: bool, organization_id: uuid.UUID, name: str
) -> None:
    """Delete an organization and its library tenant (M10 spec §3.14). Checks, in order: it exists (404
    `organization.not_found`), the caller may (an instance admin, or a member the tenant's `owner` role is given to
    directly and tenant-wide; 403 `organization.delete_refused`), `name` is its name after trimming (422
    `organization.name_mismatch`), and it isn't the installation's only organization (409 `organization.only`).

    The app's row goes first, with every row that hangs on it and the sign-in providers bound to it, in one write
    that locks the organizations (two deletes can't leave none) and lists the tenant in `PENDING_DELETES`. Then the
    library's tenant goes; if that fails, the organization is gone for the app all the same, and housekeeping deletes
    the tenant (`delete_pending_tenants`)."""
    from .oidc.registry import delete_provider  # the registry imports this module (`MANUAL`)
    from .samples import clear_sample  # it imports this module (`create_organization`)

    with reading(state.database) as s:
        row = s.get(OrganizationRow, organization_id)
        if row is None:
            raise AppError(404, "organization.not_found")
        is_member = member(s, organization_id, user_id) is not None
    tenant_id = str(organization_id)
    if not instance_admin and not (is_member and str(user_id) in state.scheduler.owner_ids(tenant_id)):
        raise AppError(403, "organization.delete_refused")
    if name.strip() != row.name.strip():
        raise AppError(422, "organization.name_mismatch")
    with writing(state.database) as s:
        # Every one, in id order so two deletes can't deadlock: the count holds until this write ends.
        organizations = s.scalars(select(OrganizationRow).order_by(OrganizationRow.id).with_for_update()).all()
        found = next((o for o in organizations if o.id == organization_id), None)
        if found is None:
            raise AppError(404, "organization.not_found")
        if len(organizations) == 1:
            raise AppError(409, "organization.only")
        for provider in s.scalars(select(OidcProviderRow.id).where(OidcProviderRow.organization_id == organization_id)):
            delete_provider(s, state, str(provider))
        setting, entries = _pending(s)
        entries.append({"tenant_id": tenant_id, "deleted_at": state.clock.now().isoformat(), "done_at": None})
        setting.value = entries
        clear_sample(s, organization_id)
        s.delete(found)
    _log.info("organization %s deleted; deleting its tenant", organization_id)
    _delete_tenant(state, tenant_id)


def _delete_tenant(state: "AppState", tenant_id: str) -> bool:
    """Delete the library's tenant, then note it done in the pending list; False, logged, when the delete fails."""
    try:
        report = state.scheduler.delete_tenant(tenant_id)
    except Exception:
        _log.exception("deleting the tenant of organization %s failed; housekeeping tries again", tenant_id)
        return False
    if report.skipped:
        _log.warning("plugins %s are switched off: what they keep of organization %s stays", report.skipped, tenant_id)
    if report.files_failed:
        _log.warning("%d files of organization %s are left to the file store's retries", report.files_failed, tenant_id)
    with writing(state.database) as s:
        setting, entries = _pending(s)
        for entry in entries:
            if entry.get("tenant_id") == tenant_id and entry.get("done_at") is None:
                entry["done_at"] = state.clock.now().isoformat()
        setting.value = entries
    return True


def _finished(entry: Mapping[str, Any], now: datetime) -> bool:
    """Whether an entry can go: its tenant was deleted over `TENANT_KEPT` ago, or it can't be read (no tenant id, or a
    time that isn't one), which this round's delete has tried once more."""
    if not isinstance(entry.get("tenant_id"), str):
        return True
    done = entry.get("done_at")
    if done is None:
        return False
    try:
        return now - datetime.fromisoformat(str(done)) > TENANT_KEPT
    except (TypeError, ValueError):
        return True


def delete_pending_tenants(state: "AppState") -> int:
    """Housekeeping's part (M10 spec §3.14): delete again the tenant of every deleted organization in the pending
    list, and drop the entries whose tenant was deleted more than `TENANT_KEPT` ago. How many tenants it deleted."""
    with reading(state.database) as s:
        row = s.get(SettingRow, PENDING_DELETES)
        stored: object = row.value if row is not None else None
    entries = _entries(stored)
    now = state.clock.now()
    done = 0
    for entry in entries:
        tenant_id = entry.get("tenant_id")
        if isinstance(tenant_id, str) and _delete_tenant(state, tenant_id):
            done += 1
    with writing(state.database) as s:
        setting, current = _pending(s)
        kept = [entry for entry in current if not _finished(entry, now)]
        if kept != current or setting.value != kept:
            setting.value = kept
    return done
