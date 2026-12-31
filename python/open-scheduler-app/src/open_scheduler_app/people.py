"""People in the app (M10 spec §4.1, §4.2, §8.1): the products plugin keeps the organization's people; the app sets
People up when an organization's basics are stored, and asks the plugin to link an account to the person whose Email
is the account's after each event that makes it a verified member. Unlinking is the plugin's, from the library's purge
of a user that leaves. Without the plugin, both do nothing."""

import logging
import uuid
from collections.abc import Iterable
from typing import TYPE_CHECKING, Final

from sqlalchemy import select

from open_scheduler.hooks import User
from open_scheduler.service import Scheduler
from open_scheduler.storage import Database
from open_scheduler_products.directory import Basics, directory, ensure_directory
from open_scheduler_products.invites import invitation_targets
from open_scheduler_products.linking import request_link
from open_scheduler_products.models import FormerRow
from open_scheduler_products.people import NotAPerson, person_of

from .accounts import email_key
from .org_settings import organization_settings
from .storage import MembershipRow, OrganizationRow, UserRow, reading

if TYPE_CHECKING:
    from .state import AppState

__all__ = [
    "INVITE_PEOPLE",
    "PLUGIN",
    "can_invite",
    "link_everywhere",
    "may_invite_people",
    "people_active",
    "set_up_people",
    "try_set_up_people",
]

PLUGIN: Final = "products"
_log: Final = logging.getLogger("open_scheduler_app")
INVITE_PEOPLE: Final = "products.people_invite"  # the action that lets a member invite people from People


def people_active(scheduler: Scheduler) -> bool:
    """Whether the products plugin, which keeps People, is active."""
    return PLUGIN in scheduler.plugins.names


def may_invite_people(
    scheduler: Scheduler, organization_id: uuid.UUID, user: User, person_ids: Iterable[uuid.UUID] = ()
) -> set[uuid.UUID]:
    """Refuse `user` unless they may invite people in the organization (`products.people_invite`, M10 spec §4.2): 409
    `products.people_not_ready` before People is set up, 403 otherwise. Answers which of `person_ids` are people in
    People now, not removed nor former staff. Call it with the plugin active."""
    with scheduler.session(str(organization_id), user, plugin=PLUGIN) as session, session.read() as s:
        row = directory(s)
        session.authorize(INVITE_PEOPLE)
        formers = set(s.scalars(select(FormerRow.resource_id)))
        current: set[uuid.UUID] = set()
        for person_id in set(person_ids):
            try:
                person_of(session, row, person_id)
            except NotAPerson:
                continue
            if person_id not in formers:
                current.add(person_id)
        return current


def can_invite(
    scheduler: Scheduler, organization_id: uuid.UUID, user: User, person_id: uuid.UUID, invited: str
) -> bool:
    """Whether `user`, who may invite people (refused as in `may_invite_people` otherwise), could invite this person
    now, at the address whose key is `invited`: they're in People, haven't left, and it's their Email. Not asked of
    `may_invite_people`, which reads as the user, who may see neither a Left date nor an Email. Takes the directory's
    lock, as inviting does: call it with the plugin active and no write open."""
    with scheduler.session(str(organization_id), user, plugin=PLUGIN) as session:
        targets = invitation_targets(session, [person_id])
    return any(target.email is not None and email_key(target.email) == invited for target in targets)


def set_up_people(scheduler: Scheduler, database: Database, organization_id: uuid.UUID, user: User) -> None:
    """Set People up from the organization's basics (its first location, §4.3), as `user`, an admin of it: once it
    has a time zone, and the plugin is active; running it again changes nothing. Call it with no app write open."""
    if not people_active(scheduler):
        return
    with reading(database) as s:
        row = s.get(OrganizationRow, organization_id)
        settings = organization_settings(row) if row is not None else None
    if settings is None or settings.time_zone is None:
        return
    basics = Basics(settings.country, settings.region, settings.time_zone, settings.language or "en")
    with scheduler.session(str(organization_id), user) as session:
        ensure_directory(session, basics)


def link_everywhere(
    state: "AppState", user_id: uuid.UUID, *, invited_to: uuid.UUID | None = None, person_id: uuid.UUID | None = None
) -> None:
    """Ask People, in each organization the account is a member of, to link it to the unlinked person whose Email is
    its own: when it's enabled and its email verified (an unverified email alone never links, §4.2). The plugin's job
    checks the rest. Call it after the write that made it a verified member committed; a failure is logged.

    An unverified one that just accepted, by its code, an invitation to `invited_to` sent to `person_id` in People is
    linked to that person there: an admin passed the link on to them, which is the only way on a server without email.
    Never give these for an invitation accepted without its code, on a provider's word."""
    if not people_active(state.scheduler):
        return
    with reading(state.database) as s:
        user = s.get(UserRow, user_id)
        if user is None or user.disabled_at is not None:
            return
        email, name = user.email, user.display_name
        if user.email_verified_at is not None:
            person_id = None  # found by its email, as in every other organization
            of_user = select(MembershipRow.organization_id).where(MembershipRow.user_id == user_id)
            organizations = sorted(s.scalars(of_user))
        elif invited_to is not None and person_id is not None:
            organizations = [invited_to]
        else:
            return
    for organization_id in organizations:
        try:
            with state.scheduler.session(str(organization_id), User(id=str(user_id), display_name=name)) as session:
                request_link(session, str(user_id), email, person_id)
        except Exception:  # what made them a member stands; the nightly check links them later
            _log.warning("couldn't ask People to link an account in organization %s", organization_id, exc_info=True)


def try_set_up_people(scheduler: Scheduler, database: Database, organization_id: uuid.UUID, user: User) -> None:
    """`set_up_people`, for a write that committed already (the first run, the sample organization): a failure is
    logged, and an admin storing the basics again sets People up."""
    try:
        set_up_people(scheduler, database, organization_id, user)
    except Exception:
        _log.warning("couldn't set People up in organization %s", organization_id, exc_info=True)
