"""Invitations (M7 spec §6.3 to §6.5). The code's
data holds the invitation's id, and whether it was handed to an admin (`/link`) rather than emailed; the invitation
holds its current code's hash. An invitation gives groups of the organization and roles of the library, checked as
the admin who gives them when it's made or renewed, and again as its inviter when it's accepted; an owner invitation
(an instance admin's) makes its acceptor the organization's owner.

Accepting runs in decision 17's order: `grants` and `check_grants` (no write), `forget_leftovers` and, for an owner
invitation, the library's `bootstrap_owner`; then `accept`, the app's one write; then `assign`, the roles, as the
inviter, after the commit."""

import logging
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import timedelta
from typing import TYPE_CHECKING, Any, Final, cast

from sqlalchemy import CursorResult, select, update
from sqlalchemy.orm import Session

from open_scheduler.errors import AssignmentExists, NotFound, SchedulerError, ValidationFailed
from open_scheduler.hooks import User
from open_scheduler.schemas import Principal, RoleAssignmentIn

from . import codes
from .accounts import check_email, email_key
from .clock import Clock
from .errors import AppError
from .giving import RoleGrant, check_groups, check_roles
from .organizations import MANUAL, add_member, forget_account, forget_leftovers, group_ids, member, note_to_forget
from .people import can_invite, people_active
from .storage import GroupMemberRow, GroupRow, InvitationRow, MembershipRow, OneTimeCodeRow, UserRow, reading, writing

if TYPE_CHECKING:
    from open_scheduler.service import OwnerBootstrap

    from .state import AppState

__all__ = [
    "Grants",
    "accept",
    "accept_by_email",
    "assign",
    "check_grants",
    "create",
    "find_admins",
    "forget_leftovers",
    "forget_owner",
    "grants",
    "grants_of",
    "inspect",
    "listed",
    "pending",
    "pending_invitations",
    "renew",
    "stored_groups",
    "stored_roles",
    "take_back_owner",
    "withdraw",
]

_log: Final = logging.getLogger("open_scheduler_app")


@dataclass(frozen=True)
class Grants:
    """What accepting an invitation gives, and who gave it."""

    invitation_id: uuid.UUID
    organization_id: uuid.UUID
    invited_by: uuid.UUID | None
    groups: tuple[uuid.UUID, ...]
    roles: tuple[RoleGrant, ...]
    owner: bool
    handed: bool  # the code was given to an admin: accepting it verifies nothing
    from_people: bool = False  # sent from People: the products' default roles, while its inviter may invite people
    person_id: uuid.UUID | None = None  # whom it was sent to in People, who must still be there
    email_key: str = ""  # the address it went to, which must still be that person's


def stored_groups(invitation: InvitationRow) -> tuple[uuid.UUID, ...]:
    return tuple(uuid.UUID(str(group)) for group in invitation.groups)


def stored_roles(invitation: InvitationRow) -> tuple[RoleGrant, ...]:
    found: list[RoleGrant] = []
    for given in invitation.roles:
        item = cast("dict[str, str | None]", given)
        workspace = item.get("workspace_id")
        found.append(RoleGrant(uuid.UUID(str(item["role_id"])), uuid.UUID(workspace) if workspace else None))
    return tuple(found)


def _person(invitation: InvitationRow) -> uuid.UUID | None:
    return uuid.UUID(invitation.person_id) if invitation.person_id is not None else None


def _issue(s: Session, invitation: InvitationRow, *, handed: bool, lifetime: timedelta, clock: Clock) -> str:
    data: dict[str, object] = {"invitation": str(invitation.id)}
    if handed:
        data["handed"] = True
    code = codes.issue(
        s,
        "invitation",
        email=invitation.email,
        organization_id=invitation.organization_id,
        data=data,
        lifetime=lifetime,
        clock=clock,
    )
    invitation.code_hash = codes.digest(code)  # the code before stops
    invitation.ends_at = clock.now() + lifetime
    s.flush()
    return code


def pending(s: Session, organization_id: uuid.UUID, address: str, *, clock: Clock) -> InvitationRow | None:
    """The organization's unaccepted, unended invitation to this address (any case), if any."""
    return s.scalar(
        select(InvitationRow)
        .where(
            InvitationRow.organization_id == organization_id,
            InvitationRow.email_key == email_key(address),
            InvitationRow.accepted_at.is_(None),
            InvitationRow.ends_at > clock.now(),
        )
        .limit(1)
    )


def create(
    s: Session,
    *,
    organization_id: uuid.UUID,
    email: str,
    invited_by: uuid.UUID | None,
    groups: Sequence[uuid.UUID] = (),
    roles: Sequence[RoleGrant] = (),
    owner: bool = False,
    handed: bool = False,
    from_people: bool = False,
    person_id: uuid.UUID | None = None,
    lifetime: timedelta = codes.INVITATION_LIFETIME,
    clock: Clock,
) -> tuple[InvitationRow, str]:
    """An invitation and its code; 409 `invitation.pending` while the address has one here (renew it instead), 409
    `member.exists` for a member's address. Its groups and roles were checked by the caller; one `from_people` has
    none (M10 spec §4.2), and remembers its person (`person_id`)."""
    address = check_email(email)
    if pending(s, organization_id, address, clock=clock) is not None:
        raise AppError(409, "invitation.pending")
    existing = s.scalar(select(UserRow.id).where(UserRow.email_key == email_key(address)))
    if existing is not None and member(s, organization_id, existing) is not None:
        raise AppError(409, "member.exists")
    now = clock.now()
    invitation = InvitationRow(
        id=uuid.uuid4(),
        organization_id=organization_id,
        email=address,
        email_key=email_key(address),
        invited_by=invited_by,
        groups=[str(group) for group in groups],
        roles=[
            {"role_id": str(role.role_id), "workspace_id": str(role.workspace_id) if role.workspace_id else None}
            for role in roles
        ],
        owner=owner,
        from_people=from_people,
        person_id=str(person_id) if person_id is not None else None,
        created_at=now,
        ends_at=now + lifetime,
    )
    s.add(invitation)
    s.flush()
    return invitation, _issue(s, invitation, handed=handed, lifetime=lifetime, clock=clock)


def renew(
    s: Session,
    invitation_id: uuid.UUID,
    organization_id: uuid.UUID,
    *,
    inviter: uuid.UUID,
    lifetime: timedelta,
    clock: Clock,
) -> tuple[InvitationRow, str]:
    """A new code for the organization's invitation, handed to `inviter`, who becomes its inviter; the old code
    stops and the end is renewed. 404 `invitation.not_found` for an owner invitation or an accepted one."""
    invitation = find_admins(s, invitation_id, organization_id)
    invitation.invited_by = inviter
    return invitation, _issue(s, invitation, handed=True, lifetime=lifetime, clock=clock)


def withdraw(s: Session, invitation_id: uuid.UUID, organization_id: uuid.UUID) -> None:
    """Delete the organization's invitation; its code stops with it."""
    s.delete(find_admins(s, invitation_id, organization_id))
    s.flush()


def find_admins(s: Session, invitation_id: uuid.UUID, organization_id: uuid.UUID) -> InvitationRow:
    """The organization's invitation as its admins see it: not accepted, not an owner invitation (an instance
    admin's); 404 `invitation.not_found` otherwise, as for another organization's."""
    invitation = s.get(InvitationRow, invitation_id)
    if (
        invitation is None
        or invitation.organization_id != organization_id
        or invitation.owner
        or invitation.accepted_at is not None
    ):
        raise AppError(404, "invitation.not_found")
    return invitation


def listed(s: Session, organization_id: uuid.UUID) -> list[InvitationRow]:
    """The organization's invitations its admins see, ended ones too, oldest first."""
    return list(
        s.scalars(
            select(InvitationRow)
            .where(
                InvitationRow.organization_id == organization_id,
                InvitationRow.accepted_at.is_(None),
                InvitationRow.owner.is_(False),
            )
            .order_by(InvitationRow.created_at, InvitationRow.id)
        )
    )


def _invitation(s: Session, found: OneTimeCodeRow | None, code: str, clock: Clock) -> InvitationRow | None:
    data: object = found.data if found is not None else None
    if not isinstance(data, dict):
        return None
    try:
        invitation_id = uuid.UUID(str(cast("dict[str, object]", data).get("invitation")))
    except ValueError:
        return None
    invitation = s.get(InvitationRow, invitation_id)
    if (
        invitation is None
        or invitation.code_hash != codes.digest(code)
        or invitation.accepted_at is not None
        or invitation.ends_at <= clock.now()
    ):
        return None
    return invitation


def inspect(s: Session, code: str, *, clock: Clock) -> InvitationRow | None:
    """The invitation a code stands for, without using the code; None for one that isn't valid."""
    return _invitation(s, codes.find(s, "invitation", code, clock=clock), code, clock)


def _refused(s: Session, code: str) -> AppError:
    used = s.scalar(
        select(OneTimeCodeRow.used_at).where(
            OneTimeCodeRow.code_hash == codes.digest(code), OneTimeCodeRow.kind == "invitation"
        )
    )
    return AppError(409, "invitation.used") if used is not None else AppError(400, "invitation.invalid")


def grants(s: Session, code: str, email: str, *, clock: Clock) -> Grants:
    """What accepting the code gives, the code unused: 400 `invitation.invalid` for one that isn't valid, 409
    `invitation.used` the second time, 403 `invitation.email_mismatch` for another address."""
    row = codes.find(s, "invitation", code, clock=clock)
    invitation = _invitation(s, row, code, clock)
    if row is None or invitation is None:
        raise _refused(s, code)
    if invitation.email_key != email_key(email):
        raise AppError(403, "invitation.email_mismatch")
    return Grants(
        invitation_id=invitation.id,
        organization_id=invitation.organization_id,
        invited_by=invitation.invited_by,
        groups=stored_groups(invitation),
        roles=stored_roles(invitation),
        owner=invitation.owner,
        handed=cast("dict[str, object]", row.data).get("handed") is True,
        from_people=invitation.from_people,
        person_id=_person(invitation),
        email_key=invitation.email_key,
    )


def _inviter(state: "AppState", grants: Grants) -> User:
    """The inviter as the library's user in the organization; 403 `invitation.not_allowed` when they're gone,
    disabled, or (for an owner invitation) no longer an instance admin, or (otherwise) no longer a member."""
    not_allowed = AppError(403, "invitation.not_allowed")
    if grants.invited_by is None:
        raise not_allowed
    with reading(state.database) as s:
        inviter = s.get(UserRow, grants.invited_by)
        if inviter is None or inviter.disabled_at is not None:
            raise not_allowed
        if grants.owner:
            if not inviter.instance_admin:
                raise not_allowed
            return User(id=str(inviter.id), display_name=inviter.display_name)
        if s.get(MembershipRow, (grants.organization_id, inviter.id)) is None:
            raise not_allowed
        groups = group_ids(s, grants.organization_id, inviter.id)
    return User(id=str(inviter.id), display_name=inviter.display_name, groups=groups)


def check_grants(state: "AppState", grants: Grants) -> None:
    """The inviter may still give what the invitation gives: as `_inviter`; and, but for an owner invitation, they
    hold `tenant.admin` (giving the membership), and can give its groups and roles, those deleted meanwhile left out;
    for one sent from People, they may still invite people (`products.people_invite`), with People on this server, and
    its person is still in People, hasn't left, and has the Email it went to: whoever removed them or corrected the
    Email may not see the invitation, which outlives both. 403 `invitation.not_allowed` otherwise. Asks the library:
    call it with no write open."""
    user = _inviter(state, grants)
    if grants.owner:
        return
    if grants.from_people and not people_active(state.scheduler):
        raise AppError(403, "invitation.not_allowed")
    try:
        if grants.from_people:  # no groups or roles of its own
            person = grants.person_id
            if person is None or not can_invite(
                state.scheduler, grants.organization_id, user, person, grants.email_key
            ):
                raise AppError(403, "invitation.not_allowed")
            return
        with state.scheduler.session(str(grants.organization_id), user) as ss:
            ss.authorize("tenant.admin")
            check_groups(ss, grants.groups)
            for role in grants.roles:
                try:
                    check_roles(ss, [role], placeholder=f"invitation-{grants.invitation_id}")
                except ValidationFailed:  # the role or its workspace went: it's left out when the roles are assigned
                    continue
    except SchedulerError as error:
        if error.status != 403:
            raise
        raise AppError(403, "invitation.not_allowed") from None


def forget_owner(state: "AppState", organization_id: uuid.UUID, user_id: uuid.UUID) -> None:
    """Take back the owner role the library gave an account the app then didn't make. The library keeps
    the last admin's: an organization whose only owner is nobody gets one through the instance admin's `/owner`, and
    housekeeping takes the role back after that. Or that of an account that was made, whose owner invitation was
    withdrawn meanwhile: when it's a member all the same, through its provider, this is tried now only, as a repeat
    would take what they are given from here on. Never an error: the caller goes on, or has one of its own to tell."""
    try:
        with writing(state.database) as s:
            joined = member(s, organization_id, user_id) is not None
            if not joined:
                note_to_forget(s, [organization_id], user_id)
        if joined:
            state.scheduler.purge_user(str(organization_id), str(user_id))
    except Exception as error:
        said = "account %s keeps an owner role in organization %s that its invitation no longer gives (%s)"
        _log.warning(said, user_id, organization_id, type(error).__name__)
        return
    if not joined:
        forget_account(state, organization_id, user_id)


def accept(s: Session, code: str, user: UserRow, *, clock: Clock) -> MembershipRow:
    """Join the organization the code invites to, as `user`, whose email must be the invited one (403
    `invitation.email_mismatch`); 409 `invitation.used` the second time, 400 `invitation.invalid` for a code that
    isn't valid. The user joins the invitation's manual groups that are left; an emailed code verifies their email,
    a handed one doesn't. The roles come after the commit (`assign`)."""
    row = codes.find(s, "invitation", code, clock=clock)
    invitation = _invitation(s, row, code, clock)
    if row is None or invitation is None:
        raise _refused(s, code)
    if invitation.email_key != user.email_key:
        raise AppError(403, "invitation.email_mismatch")
    handed = cast("dict[str, object]", row.data).get("handed") is True
    if codes.consume(s, "invitation", code, clock=clock) is None:
        raise AppError(409, "invitation.used")
    return _join(s, invitation, user, verifies=not handed, clock=clock)


def _join(s: Session, invitation: InvitationRow, user: UserRow, *, verifies: bool, clock: Clock) -> MembershipRow:
    now = clock.now()
    invitation.accepted_at = now
    membership = add_member(s, invitation.organization_id, user.id, clock=clock)
    for group_id in stored_groups(invitation):
        group = s.get(GroupRow, group_id)
        if group is None or group.organization_id != invitation.organization_id or group.source != MANUAL:
            continue
        if s.get(GroupMemberRow, (group_id, user.id)) is None:
            s.add(GroupMemberRow(group_id=group_id, user_id=user.id))
    stored = s.get(UserRow, user.id)
    if stored is not None and stored.email_verified_at is None and verifies:
        stored.email_verified_at = now
    s.flush()
    return membership


# --- accepted through a provider's verified email ---------------------------------------------------------------------


def _code_row(s: Session, invitation: InvitationRow, clock: Clock) -> OneTimeCodeRow | None:
    """The invitation's current code, while it's usable."""
    if invitation.code_hash is None:
        return None
    return s.scalar(
        select(OneTimeCodeRow).where(
            OneTimeCodeRow.kind == "invitation",
            OneTimeCodeRow.code_hash == invitation.code_hash,
            OneTimeCodeRow.used_at.is_(None),
            OneTimeCodeRow.ends_at > clock.now(),
        )
    )


def _open(s: Session, invitation: InvitationRow | None, clock: Clock) -> OneTimeCodeRow | None:
    if invitation is None or invitation.accepted_at is not None or invitation.ends_at <= clock.now():
        return None
    return _code_row(s, invitation, clock)


def pending_invitations(s: Session, key: str, *, clock: Clock) -> list[InvitationRow]:
    """The invitations for the email whose key is `key` that can still be accepted, oldest first."""
    rows = s.scalars(
        select(InvitationRow)
        .where(InvitationRow.email_key == key, InvitationRow.accepted_at.is_(None))
        .order_by(InvitationRow.created_at, InvitationRow.id)
    )
    return [row for row in rows if _open(s, row, clock) is not None]


def grants_of(s: Session, invitation_id: uuid.UUID, *, clock: Clock) -> Grants | None:
    """What accepting the invitation gives, as `grants`, without its code; None when it can't be accepted."""
    invitation = s.get(InvitationRow, invitation_id)
    row = _open(s, invitation, clock)
    if invitation is None or row is None:
        return None
    return Grants(
        invitation_id=invitation.id,
        organization_id=invitation.organization_id,
        invited_by=invitation.invited_by,
        groups=stored_groups(invitation),
        roles=stored_roles(invitation),
        owner=invitation.owner,
        handed=cast("dict[str, object]", row.data).get("handed") is True,
        from_people=invitation.from_people,
        person_id=_person(invitation),
        email_key=invitation.email_key,
    )


def accept_by_email(
    s: Session, invitation_id: uuid.UUID, user: UserRow, *, verifies: bool, clock: Clock
) -> MembershipRow | None:
    """Accept the invitation for `user`, whose verified email (a provider's) is the invited one, without its code:
    the code is used up by one conditional update (a racing acceptance loses), then as `accept`; the email counts as
    verified when `verifies` (the provider vouches for its address). None, with nothing changed, when it can't be
    accepted (used, withdrawn, ended, another email)."""
    invitation = s.get(InvitationRow, invitation_id)
    if invitation is None or invitation.email_key != user.email_key or _open(s, invitation, clock) is None:
        return None
    now = clock.now()
    result = cast(
        "CursorResult[Any]",
        s.execute(
            update(OneTimeCodeRow)
            .where(
                OneTimeCodeRow.kind == "invitation",
                OneTimeCodeRow.code_hash == invitation.code_hash,
                OneTimeCodeRow.used_at.is_(None),
                OneTimeCodeRow.ends_at > now,
            )
            .values(used_at=now)
            .execution_options(synchronize_session=False)
        ),
    )
    if result.rowcount != 1:
        return None
    return _join(s, invitation, user, verifies=verifies, clock=clock)


def take_back_owner(state: "AppState", grants: Grants, user_id: uuid.UUID, given: "OwnerBootstrap") -> None:
    """The write that uses an owner invitation's code refused, after the library made its account an owner (`given`):
    take that role back, unless they had it before, or the invitation was accepted all the same, by another request of
    theirs. A member keeps every other role; who isn't one is forgotten there, as in `forget_owner`. Never an error."""
    if not given.assigned:
        return
    with reading(state.database) as s:
        invitation = s.get(InvitationRow, grants.invitation_id)
        if invitation is not None and invitation.accepted_at is not None:
            return
        joined = member(s, grants.organization_id, user_id) is not None
    if not joined:
        forget_owner(state, grants.organization_id, user_id)
        return
    try:
        with state.scheduler.session(str(grants.organization_id), User(id=str(user_id))) as ss:
            ss.role_assignments.delete(given.assignment.id)
    except NotFound:
        return  # taken meanwhile, by their removal
    except Exception as error:
        said = "account %s keeps an owner role in organization %s that its invitation no longer gives (%s)"
        _log.warning(said, user_id, grants.organization_id, type(error).__name__)


def assign(state: "AppState", grants: Grants, user_id: uuid.UUID) -> None:
    """The invitation's roles, assigned to the new member as the inviter, after the app's write committed: one held
    already is fine, one deleted meanwhile is left out; one the library refuses now is left out with a warning. One
    sent from People gives the products' default roles for an invited employee instead (M10 spec §4.2), which
    `check_grants` let its inviter give."""
    if grants.from_people and not grants.owner:
        _give_default_roles(state, grants, user_id)
        return
    if grants.owner or not grants.roles:
        return
    try:
        user = _inviter(state, grants)
    except AppError:
        _log.warning("an accepted invitation's inviter can't assign its roles any more")
        return
    with state.scheduler.session(str(grants.organization_id), user) as ss:
        for role in grants.roles:
            given = RoleAssignmentIn(
                role_id=role.role_id,
                principal=Principal(kind="user", id=str(user_id)),
                workspace_id=role.workspace_id,
            )
            try:
                ss.role_assignments.create(given)
            except (AssignmentExists, NotFound, ValidationFailed):
                continue
            except SchedulerError:
                _log.warning("an accepted invitation's role wasn't assigned", exc_info=True)


def _give_default_roles(state: "AppState", grants: Grants, user_id: uuid.UUID) -> None:
    if grants.invited_by is None:  # its inviter's account went since `check_grants`
        _log.warning("an accepted invitation from People has no inviter left to give its default roles")
        return
    actor = str(grants.invited_by)
    try:
        state.scheduler.give_default_roles(str(grants.organization_id), str(user_id), "invited", actor=actor)
    except SchedulerError:
        _log.warning("an accepted invitation from People didn't give its default roles", exc_info=True)
