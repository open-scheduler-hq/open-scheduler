"""Linking people to accounts (M10 spec §4.2). A person is an account (`user_id`) when their Email is the verified
email of a member of the organization, whichever came first: the host answers `verified_member_by_email`, asked
outside any write, and `get_user` must know the answer. A match that would make an account two resources is recorded
(`LinkConflictRow`) for people managers, never applied. People managers link and unlink by hand; an account leaving
the organization is unlinked (`request_unlink`, the app's entry point, as `request_link` is when an email is
verified or an account joins; one invited as a person, by a link passed on, is linked to them unverified). Every link
is written as the plugin: the core refuses `user_id` to people managers."""

import unicodedata
import uuid
from collections.abc import Collection
from typing import Literal

import idna
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from open_scheduler.errors import NotFound, SchedulerError, UserIdTaken
from open_scheduler.plugins import GiveUp, JobKind, Running, queue
from open_scheduler.schemas import ResourcePatch
from open_scheduler.service import SchedulerSession

from .directory import directory, lock_directory, locked_directory
from .models import DirectoryRow, FormerRow, LinkConflictRow
from .people import PersonOut, get_person, person_of
from .sync import people

__all__ = [
    "LINK_ACCOUNT",
    "UNLINK_ACCOUNT",
    "AccountLinked",
    "UnknownAccount",
    "job_kinds",
    "link_by_hand",
    "link_people",
    "request_link",
    "request_unlink",
    "unlink_by_hand",
]

LINK_ACCOUNT = "products.link_account"
UNLINK_ACCOUNT = "products.unlink_account"
LANE = "people"  # the nightly check's lane: linking and checks take turns


class UnknownAccount(SchedulerError):
    status = 422
    default_code = "products.unknown_account"


class AccountLinked(SchedulerError):
    status = 409
    default_code = "products.account_linked"


def _same(stored: object, email: str) -> bool:
    """Whether a person's Email is `email`: their local parts equal ignoring case, their domains equal under IDNA 2008
    (no UTS #46 mapping), as the app compares domains, so `ß` and `ς` stay letters of their own: `x@straße.de` isn't
    `x@strasse.de`, which casefolding the whole address would make it."""
    if not isinstance(stored, str):
        return False
    first = _address(stored)
    return first is not None and first == _address(email)


def _address(email: str) -> tuple[str, str] | None:
    """The address's local part in lowercase and its domain as IDNA 2008's A-labels (`xn--…`); None for what isn't
    an address or a domain IDNA 2008 allows."""
    local, at_sign, domain = unicodedata.normalize("NFC", email.strip()).rpartition("@")
    if not at_sign or not local or not domain:
        return None
    domain = domain.lower()
    if not domain.isascii():
        try:
            domain = idna.encode(domain, uts46=False).decode("ascii")
        except (idna.IDNAError, UnicodeError):
            return None
    return local.lower(), domain


def request_link(session: SchedulerSession, user_id: str, email: str, person_id: uuid.UUID | None = None) -> None:
    """In the caller's write: link the unlinked person whose Email is `email` to the account, which the host has
    checked is a member with that verified email (an invitation accepted, an email verified, a domain auto-join). With
    `person_id`, that person and no other, while their Email is `email`: the host has checked that the member was
    invited as this person, by a code only its holder has, so the email needn't be verified."""
    payload = {"user_id": user_id, "email": email}
    if person_id is not None:
        payload["person_id"] = str(person_id)
    with session.write() as s:
        queue(s, LINK_ACCOUNT, payload)


def request_unlink(session: SchedulerSession, user_id: str) -> None:
    """In the caller's write: the account left the organization; the person it was is unlinked."""
    with session.write() as s:
        queue(s, UNLINK_ACCOUNT, {"user_id": user_id})


def _record_conflict(session: SchedulerSession, s: Session, person_id: uuid.UUID, user_id: str) -> None:
    stored = s.scalars(select(LinkConflictRow).where(LinkConflictRow.resource_id == person_id)).first()
    if stored is None:
        s.add(LinkConflictRow(resource_id=person_id, user_id=user_id, found_at=session.now()))
    else:
        stored.user_id, stored.found_at = user_id, session.now()
    s.flush()


def _clear_conflict(s: Session, person_id: uuid.UUID) -> None:
    s.execute(delete(LinkConflictRow).where(LinkConflictRow.resource_id == person_id))


def _link(
    session: SchedulerSession, person_id: uuid.UUID, user_id: str, email: str
) -> Literal["linked", "conflict", "skipped"]:
    """As the plugin: make the unlinked person whose Email still is `email` the account, or record the conflict."""
    with session.write() as s:
        row = lock_directory(s)
        if row is None or s.scalars(select(FormerRow.id).where(FormerRow.resource_id == person_id)).first():
            return "skipped"
        try:
            person = session.resources.get(person_id)
        except NotFound:
            return "skipped"
        if person.resource_type_id != row.person_type_id or person.user_id is not None:
            return "skipped"
        if not _same(person.fields.get("email"), email):
            return "skipped"  # changed since it was asked
        if session.resources.list(user_id=user_id, limit=1).items:
            _record_conflict(session, s, person_id, user_id)
            return "conflict"
        try:
            with session.savepoint():
                session.resources.update(person_id, ResourcePatch(user_id=user_id))
        except UserIdTaken:  # taken meanwhile
            _record_conflict(session, s, person_id, user_id)
            return "conflict"
        _clear_conflict(s, person_id)
        return "linked"


def _candidates(session: SchedulerSession, person_ids: Collection[uuid.UUID] | None) -> list[tuple[uuid.UUID, str]]:
    with session.read() as s:
        row = s.scalars(select(DirectoryRow)).first()
        if row is None:
            return []
        formers = set(s.scalars(select(FormerRow.resource_id)))
        found: list[tuple[uuid.UUID, str]] = []
        for person in people(session, row.person_type_id):
            email = person.fields.get("email")
            if person.user_id is not None or person.id in formers or not isinstance(email, str) or not email.strip():
                continue
            if person_ids is None or person.id in person_ids:
                found.append((person.id, email.strip()))
        return found


def link_people(session: SchedulerSession, person_ids: Collection[uuid.UUID] | None = None) -> int:
    """As the plugin, outside any write: link the unlinked people (`person_ids`, or everyone) whose Email the host
    answers with a member it knows. Returns how many it linked."""
    scope = set(person_ids) if person_ids is not None else None
    answers: dict[uuid.UUID, tuple[str, str]] = {}
    for person_id, email in _candidates(session, scope):
        user_id = session.verified_member_by_email(email)
        if user_id is not None and session.known_user(user_id):
            answers[person_id] = (email, user_id)
    with session.write() as s:  # a conflict whose Email no longer matches an account goes (M10 spec §4.2)
        for row in list(s.scalars(select(LinkConflictRow))):
            if (scope is None or row.resource_id in scope) and row.resource_id not in answers:
                s.delete(row)
    linked = 0
    for person_id, (email, user_id) in answers.items():
        linked += _link(session, person_id, user_id, email) == "linked"
    return linked


def link_account(session: SchedulerSession, user_id: str, email: str, person_id: uuid.UUID | None = None) -> None:
    """As the plugin: the account the app checked becomes the unlinked person whose Email is `email`, if the host
    still answers that email with that account when the job runs (it may have changed since the job was queued); a
    host that doesn't answer `verified_member_by_email` is trusted with what it queued. With `person_id`, the person
    the account was invited as (`request_link`), whose email isn't asked for."""
    if not email.strip() or not session.known_user(user_id):
        return
    if person_id is not None:
        _link(session, person_id, user_id, email)
        return
    if session.finds_members() and session.verified_member_by_email(email.strip()) != user_id:
        return
    for person_id, stored in _candidates(session, None):
        if _same(stored, email):
            _link(session, person_id, user_id, stored)
            return


def unlink_account(session: SchedulerSession, user_id: str) -> None:
    """As the plugin: the person the account is becomes no account; its recorded conflicts go. Not while the host
    knows the account as a member: an unlink queued when it left, run after it joined again, keeps the link."""
    if session.known_user(user_id):
        return
    with session.write() as s:
        row = lock_directory(s)
        if row is None:
            return
        for resource in session.resources.list(user_id=user_id, limit=10).items:
            if resource.resource_type_id == row.person_type_id:
                session.resources.update(resource.id, ResourcePatch.model_validate({"user_id": None}))
        s.execute(delete(LinkConflictRow).where(LinkConflictRow.user_id == user_id))


def link_by_hand(session: SchedulerSession, person_id: uuid.UUID, user_id: str) -> PersonOut:
    """A people manager makes the person the account: 422 `products.unknown_account` for one the host doesn't know,
    409 `products.account_linked` when it already is another resource."""
    with session.read() as s:
        directory(s)
        session.authorize("products.people_write")  # first: a member learns nothing about accounts
    if not session.known_user(user_id):
        raise UnknownAccount("there's no such account in this organization")
    with session.write() as s:
        row = locked_directory(s)
        session.authorize("products.people_write")
        person_of(session, row, person_id)
        with session.as_plugin():
            holders = session.resources.list(user_id=user_id, limit=1).items
            if holders and holders[0].id != person_id:
                raise AccountLinked("this account is already another person")
            if not holders:
                session.resources.update(person_id, ResourcePatch(user_id=user_id))
        _clear_conflict(s, person_id)
    return get_person(session, person_id)


def unlink_by_hand(session: SchedulerSession, person_id: uuid.UUID) -> PersonOut:
    with session.write() as s:
        row = locked_directory(s)
        session.authorize("products.people_write")
        person_of(session, row, person_id)
        with session.as_plugin():
            session.resources.update(person_id, ResourcePatch.model_validate({"user_id": None}))
        _clear_conflict(s, person_id)
    return get_person(session, person_id)


def _payload_text(running: Running, key: str) -> str:
    value = running.job.payload.get(key)
    if not isinstance(value, str) or not value:
        raise GiveUp(f"the job's {key} is missing")
    return value


def _run_link(running: Running) -> None:
    person = running.job.payload.get("person_id")
    link_account(
        running.session,
        _payload_text(running, "user_id"),
        _payload_text(running, "email"),
        uuid.UUID(_payload_text(running, "person_id")) if person is not None else None,
    )


def _run_unlink(running: Running) -> None:
    unlink_account(running.session, _payload_text(running, "user_id"))


def job_kinds() -> list[JobKind]:
    return [
        JobKind(LINK_ACCOUNT, _run_link, lane=lambda payload: LANE),
        JobKind(UNLINK_ACCOUNT, _run_unlink, lane=lambda payload: LANE),
    ]
