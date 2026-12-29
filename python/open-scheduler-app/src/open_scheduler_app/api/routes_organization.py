"""The organization admin's routes (M7 spec §6.4): the organization's settings, its
members, its groups and its invitations, for the people the library allows `tenant.admin` in it. A cookie write names
the organization in its header (`Identify`). Every change that gives or takes a group's roles is checked as the admin
gives them (`giving`); every change that could leave the organization without an admin runs in decision 17's order:
the library's check without effect, then the app's write, which locks the organization and counts its admins again,
then the library's effect after the commit."""

import dataclasses
import logging
import uuid
from collections.abc import Collection, Generator, Sequence
from contextlib import contextmanager
from datetime import datetime, timedelta
from typing import Annotated, Final

from fastapi import APIRouter, Query
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from open_scheduler.errors import LastAdmin, SchedulerError, ValidationFailed
from open_scheduler.schemas import RoleAssignmentOut
from open_scheduler.service import SchedulerSession
from open_scheduler.storage import name_key
from open_scheduler_products.invites import InviteTarget, invitation_targets

from .. import invitations
from ..accounts import check_email, check_name, email_key
from ..admins import admin_people, admin_principals, keep_an_admin, lock_organization
from ..basics import check_country, check_region, check_zone, known_region
from ..codes import link
from ..errors import AppError
from ..giving import RoleGrant, check_groups, check_roles, group_assignments, library_user
from ..oidc.registry import provider_slugs, synced
from ..org_settings import OrganizationSettings, organization_settings, store_settings
from ..organizations import (
    MANUAL,
    Member,
    active_members,
    at,
    check_group_ids,
    check_group_name,
    find_group,
    group_member_ids,
    member,
    member_groups,
    members,
    remove_membership,
)
from ..outbox import OutgoingEmail, outgoing
from ..people import PLUGIN, may_invite_people, people_active, set_up_people
from ..state import AppState
from ..storage import GroupMemberRow, GroupRow, InvitationRow, OrganizationRow, UserRow, reading, writing
from ..web import Caller
from .deps import OrgAdmin, OrgMember, State
from .schemas import (
    CursorText,
    GroupIn,
    GroupMembersIn,
    GroupOut,
    GroupPatchIn,
    GroupsOut,
    InvitationAdminOut,
    InvitationIn,
    InvitationsOut,
    InvitedPerson,
    LinkOut,
    MemberOut,
    MemberPatchIn,
    MembersOut,
    OrganizationAdminOut,
    OrganizationPatchIn,
    PeopleInvitationOut,
    PeopleInvitationPage,
    PeopleInvitationsIn,
    PeopleInvitationsOut,
    QueryText,
    RoleGrantIn,
    RoleGrantOut,
    SkippedPerson,
    SkipReason,
)

__all__ = ["organization_routes"]

_log: Final = logging.getLogger("open_scheduler_app")

organization_routes = APIRouter(prefix="/v1", tags=["organization"])


def _organization(caller: Caller) -> uuid.UUID:
    assert caller.organization_id is not None  # OrgAdmin
    return caller.organization_id


@contextmanager
def _library(state: AppState, caller: Caller) -> Generator[SchedulerSession]:
    """The library, as the caller in their organization."""
    with state.scheduler.session(str(_organization(caller)), library_user(caller)) as ss:
        yield ss


# --- settings ---------------------------------------------------------------------------------------------------------


def _settings_out(row: OrganizationRow) -> OrganizationAdminOut:
    settings = organization_settings(row)
    return OrganizationAdminOut(
        id=row.id,
        name=row.name,
        require_2fa=settings.require_2fa,
        default_groups=list(settings.default_groups),
        invitation_days=settings.invitation_days,
        token_max_days=settings.token_max_days,
        language=settings.language,
        country=settings.country,
        region=settings.region,
        time_zone=settings.time_zone,
    )


@organization_routes.get("/organization")
def get_organization(state: State, caller: OrgAdmin) -> OrganizationAdminOut:
    """The organization's name and settings."""
    with reading(state.database) as s:
        row = s.get(OrganizationRow, _organization(caller))
        if row is None:
            raise AppError(404, "organization.not_found")
        return _settings_out(row)


@organization_routes.patch("/organization")
def patch_organization(body: OrganizationPatchIn, state: State, caller: OrgAdmin) -> OrganizationAdminOut:
    """Change the organization's name or settings; a field left out stays. `default_groups` are manual groups of the
    organization (422 `group.not_found`, `group.synced`), and the admin can give those they add (the library's 403):
    people who join by their email's domain get them."""
    organization = _organization(caller)
    given = body.model_fields_set
    for field in ("name", "require_2fa", "default_groups", "invitation_days"):
        if field in given and getattr(body, field) is None:
            raise AppError(
                422, "value.required", errors=[{"code": "value.required", "path": ["body", field], "params": {}}]
            )
    name = check_name(body.name) if body.name is not None else None
    check_country(body.country)
    check_zone(body.time_zone)
    added: set[uuid.UUID] = set()
    if body.default_groups is not None:
        with reading(state.database) as s:
            row = s.get(OrganizationRow, organization)
            current: set[uuid.UUID] = set(organization_settings(row).default_groups) if row is not None else set()
            slugs = provider_slugs(s, state)
            for position, group in enumerate(check_group_ids(s, organization, body.default_groups, "default_groups")):
                if synced(group, slugs):
                    raise AppError(422, "group.synced", errors=at("group.synced", "default_groups", position))
        added = set(body.default_groups) - current
        if added:
            with _library(state, caller) as ss:
                check_groups(ss, sorted(added))
    with writing(state.database) as s:
        row = lock_organization(s, organization)
        settings = organization_settings(row)
        defaults = settings.default_groups
        if body.default_groups is not None:
            # Only the additions checked above: a group another admin took out meanwhile stays out.
            kept = set(settings.default_groups) | added
            defaults = tuple(group for group in body.default_groups if group in kept)
        country = body.country if "country" in given else settings.country
        if "region" in given:
            region = check_region(country, body.region)
        else:  # a new country keeps a region it has
            region = settings.region if known_region(country, settings.region) is not None else None
        store_settings(
            row,
            OrganizationSettings(
                require_2fa=body.require_2fa if body.require_2fa is not None else settings.require_2fa,
                default_groups=defaults,
                invitation_days=body.invitation_days if body.invitation_days is not None else settings.invitation_days,
                token_max_days=body.token_max_days if "token_max_days" in given else settings.token_max_days,
                language=body.language if "language" in given else settings.language,
                country=country,
                region=region,
                time_zone=body.time_zone if "time_zone" in given else settings.time_zone,
            ),
        )
        if name is not None:
            row.name = name
        s.flush()
        answer = _settings_out(row)
    if {"country", "region", "time_zone", "language"} & given:  # the basics make People's first location (§8.1)
        set_up_people(state.scheduler, state.database, organization, library_user(caller))
    return answer


# --- members ----------------------------------------------------------------------------------------------------------


def _member_out(found: Member) -> MemberOut:
    return MemberOut(
        id=found.id,
        email=found.email,
        display_name=found.display_name,
        groups=list(found.groups),
        totp=found.totp,
        disabled=found.disabled,
        last_sign_in_at=found.last_sign_in_at,
        last_sign_in_how=found.last_sign_in_how,
        joined_at=found.joined_at,
    )


def _one_member(state: AppState, organization: uuid.UUID, user_id: uuid.UUID) -> MemberOut:
    with reading(state.database) as s:
        found, _ = members(s, organization, user_id=user_id, limit=1)
    if not found:
        raise AppError(404, "member.not_found")
    return _member_out(found[0])


@organization_routes.get("/organization/members")
def list_members(
    state: State,
    caller: OrgAdmin,
    q: Annotated[QueryText | None, Query()] = None,
    cursor: Annotated[CursorText | None, Query()] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> MembersOut:
    """The organization's members by name, disabled ones flagged, those whose name or email contains `q` (any case):
    their emails, groups, whether they have a second factor, and when and how they last signed in."""
    with reading(state.database) as s:
        found, following = members(s, _organization(caller), q=q, cursor=cursor, limit=limit)
    return MembersOut(items=[_member_out(item) for item in found], next_cursor=following)


@organization_routes.patch("/organization/members/{user_id}")
def set_member_groups(user_id: uuid.UUID, body: MemberPatchIn, state: State, caller: OrgAdmin) -> MemberOut:
    """Set the member's groups: those left out are left. The admin can give and take each group joined or left (the
    library's 403); synced groups are their provider's (409 `group.synced`); 409 `member.last_admin` when it would
    leave the organization without an admin."""
    organization = _organization(caller)
    with reading(state.database) as s:
        if member(s, organization, user_id) is None:
            raise AppError(404, "member.not_found")
        wanted = {group.id: group for group in check_group_ids(s, organization, body.groups, "groups")}
        current = set(member_groups(s, organization, [user_id])[user_id])
        changed = set(wanted) ^ current
        slugs = provider_slugs(s, state)
        if any(synced(find_group(s, organization, group_id), slugs) for group_id in changed):
            raise AppError(409, "group.synced")
    added, removed = set(wanted) - current, current - set(wanted)
    if changed:
        with _library(state, caller) as ss:
            check_groups(ss, sorted(changed))
    principals = admin_principals(state.scheduler, organization)
    with writing(state.database) as s:
        lock_organization(s, organization)
        before = admin_people(s, organization, principals)
        if member(s, organization, user_id) is None:
            raise AppError(404, "member.not_found")
        now = set(member_groups(s, organization, [user_id])[user_id])
        for group_id in removed & now:  # only what was checked: a change made meanwhile is left as it is
            row = s.get(GroupMemberRow, (group_id, user_id))
            if row is not None:
                s.delete(row)
        for group_id in added - now:
            if s.get(GroupRow, group_id) is not None:
                s.add(GroupMemberRow(group_id=group_id, user_id=user_id))
        keep_an_admin(s, organization, principals, before)
    return _one_member(state, organization, user_id)


@organization_routes.delete("/organization/members/{user_id}", status_code=204)
def remove_member(user_id: uuid.UUID, state: State, caller: OrgAdmin) -> None:
    """Remove the member, also oneself: their membership, groups and API tokens here go, their sessions here act in
    no organization, and after that the library forgets their roles here (their bookings stay). The admin must be
    able to take their groups' roles and their own (the library's 403); 409 `member.last_admin` for the last admin."""
    organization = _organization(caller)
    with reading(state.database) as s:
        if member(s, organization, user_id) is None:
            raise AppError(404, "member.not_found")
        groups = member_groups(s, organization, [user_id])[user_id]
    with _library(state, caller) as ss:
        check_groups(ss, groups)
        try:
            with ss.write(dry_run=True):
                ss.purge_user(str(user_id))
        except LastAdmin:
            raise AppError(409, "member.last_admin") from None
    principals = admin_principals(state.scheduler, organization)
    with writing(state.database) as s:
        lock_organization(s, organization)
        before = admin_people(s, organization, principals)
        if member(s, organization, user_id) is None:
            raise AppError(404, "member.not_found")
        remove_membership(s, organization, user_id)
        keep_an_admin(s, organization, principals, before)
    try:
        state.scheduler.purge_user(str(organization), str(user_id))
    except SchedulerError:  # nothing they're left with grants anything: the hooks know members only
        _log.warning("the library kept the roles of a member removed from an organization", exc_info=True)


# --- groups -----------------------------------------------------------------------------------------------------------


def _group_out(s: Session, group: GroupRow, slugs: Collection[str]) -> GroupOut:
    """`slugs`: the providers that exist (`provider_slugs`), for `synced`."""
    return GroupOut(
        id=group.id,
        name=group.name,
        description=group.description,
        source=group.source,
        synced=synced(group, slugs),
        member_ids=group_member_ids(s, group.id),
    )


@organization_routes.get("/organization/groups")
def list_groups(state: State, caller: OrgAdmin) -> GroupsOut:
    """The organization's groups by name, with their members' ids."""
    with reading(state.database) as s:
        rows = list(s.scalars(select(GroupRow).where(GroupRow.organization_id == _organization(caller))))
        rows.sort(key=lambda group: (name_key(group.name), group.name, group.id))
        slugs = provider_slugs(s, state)
        return GroupsOut(items=[_group_out(s, group, slugs) for group in rows])


@organization_routes.post("/organization/groups", status_code=201)
def create_group(body: GroupIn, state: State, caller: OrgAdmin) -> GroupOut:
    """A new, empty, manual group; its name isn't another group's in any case (409 `group.name_taken`). It gives
    nothing until roles are assigned to it, in the library."""
    organization = _organization(caller)
    with writing(state.database) as s:
        lock_organization(s, organization)
        name = check_group_name(s, organization, body.name)
        group = GroupRow(
            id=uuid.uuid4(),
            organization_id=organization,
            name=name,
            description=body.description.strip(),
            source=MANUAL,
            created_at=state.clock.now(),
        )
        s.add(group)
        s.flush()
        return _group_out(s, group, provider_slugs(s, state))


@organization_routes.patch("/organization/groups/{group_id}")
def patch_group(group_id: uuid.UUID, body: GroupPatchIn, state: State, caller: OrgAdmin) -> GroupOut:
    """Rename a group or change its description: that gives nothing, so `tenant.admin` is enough. A synced group's
    name is its provider's (409 `group.synced`): the sync matches by name, so a new name would hand the group, and
    what it gives, to whoever the provider gives that name."""
    organization = _organization(caller)
    with writing(state.database) as s:
        lock_organization(s, organization)
        group = find_group(s, organization, group_id)
        if body.name is not None:
            name = check_group_name(s, organization, body.name, other_than=group.id)
            if name != group.name and synced(group, provider_slugs(s, state)):
                raise AppError(409, "group.synced")
            group.name = name
        if body.description is not None:
            group.description = body.description.strip()
        s.flush()
        return _group_out(s, group, provider_slugs(s, state))


def _admins_last(assignments: list[RoleAssignmentOut]) -> list[RoleAssignmentOut]:
    """The assignments, those giving `tenant.admin` last: an admin whose admin role comes through the group keeps it
    until the last of them goes."""
    return sorted(assignments, key=lambda assignment: "tenant.admin" in assignment.role.permissions)


@organization_routes.delete("/organization/groups/{group_id}", status_code=204)
def delete_group(group_id: uuid.UUID, state: State, caller: OrgAdmin) -> None:
    """Delete a group and, after it, its role assignments and its entries in resources' `principals` fields (a field
    it alone filled keeps an entry that matches no one). The admin must be able to take what it gives (the library's
    403); 409 `member.last_admin` when it holds the last admin's role."""
    organization = _organization(caller)
    with reading(state.database) as s:
        find_group(s, organization, group_id)
    with _library(state, caller) as ss:
        assignments = _admins_last(group_assignments(ss, group_id))
        try:
            with ss.write(dry_run=True):
                for assignment in assignments:
                    ss.role_assignments.delete(assignment.id)
        except LastAdmin:
            raise AppError(409, "member.last_admin") from None
    principals = admin_principals(state.scheduler, organization)
    with writing(state.database) as s:
        row = lock_organization(s, organization)
        before = admin_people(s, organization, principals)
        group = find_group(s, organization, group_id)
        settings = organization_settings(row)
        if group_id in settings.default_groups:
            kept = tuple(found for found in settings.default_groups if found != group_id)
            store_settings(row, dataclasses.replace(settings, default_groups=kept))
        s.execute(
            delete(GroupMemberRow)
            .where(GroupMemberRow.group_id == group_id)
            .execution_options(synchronize_session=False)
        )
        s.delete(group)
        keep_an_admin(s, organization, principals, before)
    with _library(state, caller) as ss:
        for assignment in assignments:
            try:
                ss.role_assignments.delete(assignment.id)
            except SchedulerError:  # it names a group nobody is in: it grants nothing
                _log.warning("a deleted group's role assignment %s was left", assignment.id, exc_info=True)
    try:
        state.scheduler.purge_group(str(organization), str(group_id))
    except SchedulerError:  # a field naming a group nobody is in lets nobody in: it fails closed
        _log.warning("a deleted group %s was left in resources' fields", group_id, exc_info=True)


@organization_routes.put("/organization/groups/{group_id}/members")
def set_group_members(group_id: uuid.UUID, body: GroupMembersIn, state: State, caller: OrgAdmin) -> GroupOut:
    """Set a manual group's members, all of them: active members of the organization, each once (422). The admin can
    give and take what it gives when someone joins or leaves it (the library's 403); 409 `group.synced` for a synced
    group, 409 `member.last_admin` when it would leave the organization without an admin. What changes is the
    difference from the members as the request found them: another admin's change meanwhile stays."""
    organization = _organization(caller)
    wanted = _member_ids(state, organization, body.user_ids)
    with reading(state.database) as s:
        group = find_group(s, organization, group_id)
        if synced(group, provider_slugs(s, state)):
            raise AppError(409, "group.synced")
        current = set(group_member_ids(s, group_id))
    if wanted != current:
        with _library(state, caller) as ss:
            check_groups(ss, [group_id])
    principals = admin_principals(state.scheduler, organization)
    with writing(state.database) as s:
        lock_organization(s, organization)
        before = admin_people(s, organization, principals)
        group = find_group(s, organization, group_id)
        still = active_members(s, organization, wanted)
        if still != wanted:
            missing = sorted(wanted - still)[0]
            position = body.user_ids.index(missing)
            raise _user_error("member.not_found", position)
        # Only the difference from the members read above, which is what was checked: a change another
        # admin made meanwhile stays, and with nothing to change nothing was checked and nothing changes.
        now = set(group_member_ids(s, group_id))
        leaving = (current - wanted) & now
        joining = (wanted - current) - now
        s.execute(
            delete(GroupMemberRow)
            .where(GroupMemberRow.group_id == group_id, GroupMemberRow.user_id.in_(sorted(leaving)))
            .execution_options(synchronize_session=False)
        )
        for user_id in sorted(joining):
            s.add(GroupMemberRow(group_id=group_id, user_id=user_id))
        keep_an_admin(s, organization, principals, before)
        return _group_out(s, group, provider_slugs(s, state))


def _user_error(code: str, position: int) -> AppError:
    return AppError(422, code, errors=at(code, "user_ids", position))


def _member_ids(state: AppState, organization: uuid.UUID, given: list[uuid.UUID]) -> set[uuid.UUID]:
    """`user_ids`, each once and an active member: 422 at the first that isn't."""
    seen: set[uuid.UUID] = set()
    for position, user_id in enumerate(given):
        if user_id in seen:
            raise AppError(422, "value.duplicate", errors=at("value.duplicate", "user_ids", position))
        seen.add(user_id)
    with reading(state.database) as s:
        active = active_members(s, organization, seen)
    for position, user_id in enumerate(given):
        if user_id not in active:
            raise _user_error("member.not_found", position)
    return seen


# --- invitations (decision 19) ----------------------------------------------------------------------------------------


def _invitation_out(invitation: InvitationRow, now: datetime) -> InvitationAdminOut:
    return InvitationAdminOut(
        id=invitation.id,
        email=invitation.email,
        groups=list(invitations.stored_groups(invitation)),
        roles=[
            RoleGrantOut(role_id=grant.role_id, workspace_id=grant.workspace_id)
            for grant in invitations.stored_roles(invitation)
        ],
        invited_by=invitation.invited_by,
        created_at=invitation.created_at,
        ends_at=invitation.ends_at,
        ended=invitation.ends_at <= now,
        from_people=invitation.from_people,
    )


def _role_grants(given: list[RoleGrantIn]) -> list[RoleGrant]:
    """The body's roles, each once: 422 `value.duplicate` at the second."""
    found: list[RoleGrant] = []
    for position, item in enumerate(given):
        grant = RoleGrant(item.role_id, item.workspace_id)
        if grant in found:
            raise AppError(422, "value.duplicate", errors=at("value.duplicate", "roles", position))
        found.append(grant)
    return found


def _check_grant(
    ss: SchedulerSession, groups: Sequence[uuid.UUID], roles: Sequence[RoleGrant], *, strict: bool
) -> None:
    """The session's user can give the groups and the roles (the library's 403). A role or workspace that doesn't
    exist is 422 at its place in the body when `strict`, else left for accepting to skip."""
    check_groups(ss, groups)
    for position, grant in enumerate(roles):
        try:
            check_roles(ss, [grant], placeholder=f"invitation-{uuid.uuid4()}")
        except ValidationFailed as failed:
            if not strict:
                continue
            errors = [
                {"code": issue.code, "path": ["body", "roles", position, *issue.path], "params": dict(issue.params)}
                for issue in failed.issues
            ]
            raise AppError(422, "validation_failed", errors=errors) from None


def _lifetime(row: OrganizationRow) -> timedelta:
    return timedelta(days=organization_settings(row).invitation_days)


@organization_routes.get("/organization/invitations")
def list_invitations(state: State, caller: OrgAdmin) -> InvitationsOut:
    """The organization's invitations not yet accepted, ended ones flagged, oldest first; never their codes."""
    now = state.clock.now()
    with reading(state.database) as s:
        found = invitations.listed(s, _organization(caller))
        return InvitationsOut(items=[_invitation_out(invitation, now) for invitation in found])


@organization_routes.post("/organization/invitations", status_code=201)
def create_invitation(body: InvitationIn, state: State, caller: OrgAdmin) -> InvitationAdminOut:
    """Invite someone by email, into manual groups of the organization (422 `group.not_found`, `group.synced`) and
    with roles (422 for a role or workspace that doesn't exist), each of which the admin can give (the library's
    403). Not to an address with an invitation here already (409 `invitation.pending`: renew it with `/link`) or a
    member's (409 `member.exists`); 429 `invitation.limit` past the organization's invitations an hour. It lasts the
    organization's `invitation_days`, and its link is emailed; the answer never holds its code."""
    organization = _organization(caller)
    address = check_email(body.email)
    roles = _role_grants(body.roles)
    with reading(state.database) as s:
        slugs = provider_slugs(s, state)
        for position, group in enumerate(check_group_ids(s, organization, body.groups, "groups")):
            if synced(group, slugs):
                raise AppError(422, "group.synced", errors=at("group.synced", "groups", position))
        _not_invited_yet(s, organization, address, state)
    with _library(state, caller) as ss:
        _check_grant(ss, body.groups, roles, strict=True)
    if not state.throttle.allow_invitation(organization):
        raise AppError(429, "invitation.limit")
    with outgoing(state.outbox) as mail, writing(state.database) as s:
        row = lock_organization(s, organization)
        invitation, code = invitations.create(
            s,
            organization_id=organization,
            email=address,
            invited_by=caller.user_id,
            groups=body.groups,
            roles=roles,
            lifetime=_lifetime(row),
            clock=state.clock,
        )
        inviter = s.get(UserRow, caller.user_id)
        values = {
            "link": link(state.settings.public_url, "invitation", code),
            "organization": row.name,
            "invited_by": caller.display_name,
        }
        locale = inviter.locale if inviter is not None else None
        mail.queue(OutgoingEmail("invitation", invitation.email, values, locale, organization_id=organization))
        return _invitation_out(invitation, state.clock.now())


@organization_routes.post("/organization/people-invitations")
def invite_people(body: PeopleInvitationsIn, state: State, caller: OrgMember) -> PeopleInvitationsOut:
    """Invite persons from People by their Email (M10 spec §4.2), as a member who may invite people (the library's
    403; an organization admin may). Each invitation gives no groups or roles of its own: its acceptance gives the
    products' default roles for an invited employee, while its inviter may still invite people. It lasts the
    organization's `invitation_days` and is emailed. Who can't be invited is skipped with a reason, in the order
    given; past the organization's invitations an hour, the rest are skipped as `limit`. 404 `people.unavailable`
    without People on this server; 409 `products.people_not_ready` before People is set up."""
    organization = _organization(caller)
    if not people_active(state.scheduler):
        raise AppError(404, "people.unavailable")
    with state.scheduler.session(str(organization), library_user(caller), plugin=PLUGIN) as ss:
        found = {target.person_id: target for target in invitation_targets(ss, body.person_ids)}
    skipped: dict[uuid.UUID, SkipReason] = {}
    candidates: list[tuple[uuid.UUID, str]] = []
    with reading(state.database) as s:
        keys: set[str] = set()
        for person_id in body.person_ids:
            target = found.get(person_id)
            reason = _cant_invite(s, state, organization, target, keys)
            if reason is not None:
                skipped[person_id] = reason
            elif target is not None and target.email is not None:
                candidates.append((person_id, target.email.strip()))
                keys.add(email_key(target.email))
    allowed: list[tuple[uuid.UUID, str]] = []
    limited = False
    for person_id, address in candidates:  # counted as `create_invitation` counts: before the write
        limited = limited or not state.throttle.allow_invitation(organization)
        if limited:
            skipped[person_id] = "limit"
        else:
            allowed.append((person_id, address))
    invited: dict[uuid.UUID, uuid.UUID] = {}
    with outgoing(state.outbox) as mail, writing(state.database) as s:
        row = lock_organization(s, organization)
        inviter = s.get(UserRow, caller.user_id)
        locale = inviter.locale if inviter is not None else None
        for person_id, address in allowed:
            try:
                invitation, code = invitations.create(
                    s,
                    organization_id=organization,
                    email=address,
                    invited_by=caller.user_id,
                    from_people=True,
                    person_id=person_id,
                    lifetime=_lifetime(row),
                    clock=state.clock,
                )
            except AppError:  # invited or made a member since the check above
                skipped[person_id] = "invited"
                continue
            values = {
                "link": link(state.settings.public_url, "invitation", code),
                "organization": row.name,
                "invited_by": caller.display_name,
            }
            mail.queue(OutgoingEmail("invitation", invitation.email, values, locale, organization_id=organization))
            invited[person_id] = invitation.id
    return PeopleInvitationsOut(
        invited=[InvitedPerson(person_id=p, invitation_id=invited[p]) for p in body.person_ids if p in invited],
        skipped=[SkippedPerson(person_id=p, reason=skipped[p]) for p in body.person_ids if p in skipped],
    )


def _pending_from_people(s: Session, organization: uuid.UUID, now: datetime) -> Sequence[InvitationRow]:
    return s.scalars(
        select(InvitationRow)
        .where(
            InvitationRow.organization_id == organization,
            InvitationRow.from_people.is_(True),
            InvitationRow.person_id.is_not(None),
            InvitationRow.accepted_at.is_(None),
            InvitationRow.ends_at > now,
        )
        .order_by(InvitationRow.created_at, InvitationRow.id)
    ).all()


@organization_routes.get("/organization/people-invitations")
def list_people_invitations(state: State, caller: OrgMember) -> PeopleInvitationPage:
    """The pending invitations sent from People (M10 spec §4.2), for a member who may invite people: each with the
    person it went to, who may have been removed since, and no address. 404 `people.unavailable` without People on
    this server; 409 `products.people_not_ready` before People is set up."""
    organization = _organization(caller)
    if not people_active(state.scheduler):
        raise AppError(404, "people.unavailable")
    with reading(state.database) as s:
        rows = list(_pending_from_people(s, organization, state.clock.now()))
    people = {uuid.UUID(row.person_id or "") for row in rows}
    current = may_invite_people(state.scheduler, organization, library_user(caller), people)
    return PeopleInvitationPage(
        items=[
            PeopleInvitationOut(
                id=row.id,
                person_id=uuid.UUID(row.person_id or ""),
                created_at=row.created_at,
                expires_at=row.ends_at,
                gone=uuid.UUID(row.person_id or "") not in current,
            )
            for row in rows
        ]
    )


@organization_routes.delete("/organization/people-invitations/{invitation_id}", status_code=204)
def withdraw_people_invitation(invitation_id: uuid.UUID, state: State, caller: OrgMember) -> None:
    """Withdraw a pending invitation sent from People, as a member who may invite people; its code stops. 404
    `invitation.not_found` for any other invitation, as for another organization's."""
    organization = _organization(caller)
    if not people_active(state.scheduler):
        raise AppError(404, "people.unavailable")
    may_invite_people(state.scheduler, organization, library_user(caller))
    with writing(state.database) as s:
        found = s.get(InvitationRow, invitation_id)
        pending = {row.id for row in _pending_from_people(s, organization, state.clock.now())}
        if found is None or found.id not in pending:
            raise AppError(404, "invitation.not_found")
        invitations.withdraw(s, invitation_id, organization)


def _cant_invite(
    s: Session, state: AppState, organization: uuid.UUID, target: InviteTarget | None, keys: set[str]
) -> SkipReason | None:
    """Why a person can't be invited, checked before anything is made; None when they can. A member's address and a
    pending invitation's answer alike (`invited`), so who may invite people learns no more of an account."""
    if target is None:
        return "not_found"
    if target.linked:
        return "linked"
    if target.email is None:
        return "no_email"
    try:
        address = check_email(target.email)
    except AppError:
        return "email_invalid"
    if email_key(address) in keys:
        return "invited"
    try:
        _not_invited_yet(s, organization, address, state)
    except AppError:
        return "invited"
    return None


def _not_invited_yet(s: Session, organization: uuid.UUID, address: str, state: AppState) -> None:
    """As `invitations.create` refuses, before the organization's invitations are counted."""
    if invitations.pending(s, organization, address, clock=state.clock) is not None:
        raise AppError(409, "invitation.pending")
    existing = s.scalar(select(UserRow.id).where(UserRow.email_key == email_key(address)))
    if existing is not None and member(s, organization, existing) is not None:
        raise AppError(409, "member.exists")


@organization_routes.delete("/organization/invitations/{invitation_id}", status_code=204)
def withdraw_invitation(invitation_id: uuid.UUID, state: State, caller: OrgAdmin) -> None:
    """Withdraw an invitation: its code stops."""
    with writing(state.database) as s:
        invitations.withdraw(s, invitation_id, _organization(caller))


@organization_routes.post("/organization/invitations/{invitation_id}/link")
def invitation_link(invitation_id: uuid.UUID, state: State, caller: OrgAdmin) -> LinkOut:
    """A new code for the invitation and its link, for the admin to pass on (with no email to send it, or when it
    ended): the old code stops, the end is renewed, and the admin, who must be able to give what it gives (the
    library's 403), becomes its inviter. A code handed this way never verifies the address."""
    organization = _organization(caller)
    with reading(state.database) as s:
        found = invitations.find_admins(s, invitation_id, organization)
        groups, roles = invitations.stored_groups(found), invitations.stored_roles(found)
    with _library(state, caller) as ss:
        _check_grant(ss, groups, roles, strict=False)
    assert caller.user_id is not None
    with writing(state.database) as s:
        row = lock_organization(s, organization)
        _, code = invitations.renew(
            s, invitation_id, organization, inviter=caller.user_id, lifetime=_lifetime(row), clock=state.clock
        )
    return LinkOut(link=link(state.settings.public_url, "invitation", code))
