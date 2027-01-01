"""People (M10 spec §4.1): the Person type's resources, read and written through the core as the caller, so its
rules and visibility apply, with what the plugin derives kept in step as the plugin (`sync`). Every answer is a
re-read as the caller: nothing read as the plugin goes back to them (private fields)."""

import base64
import binascii
import json
import uuid
from datetime import date
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from open_scheduler.engine.fields import Issue
from open_scheduler.errors import Forbidden, InUse, NotFound, SchedulerError, ValidationFailed
from open_scheduler.schemas import (
    CalendarPatch,
    Name,
    Number,
    ResourceIn,
    ResourceOut,
    ResourcePatch,
    WeekPatternIn,
    Weeks,
)
from open_scheduler.service import SchedulerSession
from open_scheduler.storage import name_key

from .directory import directory, locked_directory
from .leave.allowances import hold_allowances, sync_allowances
from .models import DirectoryRow, FormerRow, LinkConflictRow
from .planning.access import PLANNING
from .planning.capacity import follow_working_day, hold_quotas
from .sync import (
    as_uuid,
    hold_trees,
    mark_former,
    own_calendar_external_id,
    people,
    sync_person,
    sync_trees,
    today_at,
)

__all__ = [
    "MAX_PAGE",
    "NotAPerson",
    "PersonIn",
    "PersonOut",
    "PersonPage",
    "PersonPatch",
    "RemovedOut",
    "WeeksIn",
    "create_person",
    "get_person",
    "list_people",
    "person_of",
    "remove_person",
    "set_weeks",
    "update_person",
]

MAX_PAGE = 200


class NotAPerson(SchedulerError):
    status = 404
    default_code = "products.not_a_person"


class PersonOut(BaseModel):
    """A person as the caller may see them. `location_id`: their location's id; `weeks`: their own working weeks
    (`[]`: their location's; null when their calendar can't be read), which aren't private: the timeline shades a
    person's hours off for everyone who sees their row; `link_conflict_user_id`: an account their Email matches that
    is already someone else, shown only to people managers and the person. `email_differs`, on one person's answer
    for people managers (M10 spec §4.2): whether their Email isn't their linked account's; where the host can't
    compare them, whether it isn't the account's verified email; null when they aren't linked, have no Email, their
    account is disabled, or the host can't tell. `email_unverified`, there too: whether it's their account's, but not
    verified (they joined by a link passed on, say); null also where the host can't compare them. `hours_per_day`,
    where Planning is added: their capacity, the hours a day the plan counts for them, which follows their own
    working day (spec §7.2); null without Planning and for former staff."""

    id: uuid.UUID
    name: str
    fields: dict[str, Any]
    user_id: str | None
    active_until: date | None
    calendar_id: uuid.UUID | None
    location_id: uuid.UUID | None
    weeks: list[WeekPatternIn] | None
    former: bool
    link_conflict_user_id: str | None
    email_differs: bool | None = None
    email_unverified: bool | None = None
    hours_per_day: Number | None = None


class PersonPage(BaseModel):
    items: list[PersonOut]
    next_cursor: str | None


class PersonIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Name
    fields: dict[str, Any] = Field(default_factory=dict[str, Any])


class PersonPatch(BaseModel):
    """`fields`: the values to change; the others are kept."""

    model_config = ConfigDict(extra="forbid")

    name: Name | None = None
    fields: dict[str, Any] | None = None


class WeeksIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    weeks: Weeks


class RemovedOut(BaseModel):
    outcome: Literal["deleted", "anonymized"]


def _trimmed(fields: dict[str, Any]) -> dict[str, Any]:
    """The Email trimmed, as people's routes and the import store it; an empty one is none."""
    email = fields.get("email")
    if isinstance(email, str):
        return {**fields, "email": email.strip() or None}
    return fields


def _manager(session: SchedulerSession) -> bool:
    try:
        session.authorize("products.people_write")
    except Forbidden:
        return False
    return True


def person_of(session: SchedulerSession, row: DirectoryRow, person_id: uuid.UUID) -> ResourceOut:
    """The person, as the caller reads them; 404 `products.not_a_person` for anything else."""
    try:
        found = session.resources.get(person_id)
    except NotFound:
        found = None
    if found is None or found.resource_type_id != row.person_type_id:
        raise NotAPerson("there's no such person")
    return found


class _Reader:
    """Turns people, read as the caller, into what the caller may see of them."""

    def __init__(self, session: SchedulerSession, s: Session) -> None:
        self.session = session
        self.manager = _manager(session)
        self.formers = set(s.scalars(select(FormerRow.resource_id)))
        self.conflicts = {r.resource_id: r.user_id for r in s.scalars(select(LinkConflictRow))}
        self.planning = PLANNING in session.products.workspace_ids()

    def out(self, person: ResourceOut) -> PersonOut:
        own = self.manager or (person.user_id is not None and person.user_id == self.session.user.id)
        weeks: list[WeekPatternIn] | None = None
        if person.calendar_id is not None:
            try:
                weeks = self.session.calendars.get(person.calendar_id).weeks
            except (NotFound, Forbidden):
                weeks = None
        return PersonOut(
            id=person.id,
            name=person.name,
            fields=person.fields,
            user_id=person.user_id,
            active_until=person.active_until,
            calendar_id=person.calendar_id,
            location_id=as_uuid(person.fields.get("location")),
            weeks=weeks,
            former=person.id in self.formers,
            link_conflict_user_id=self.conflicts.get(person.id) if own else None,
            hours_per_day=person.capacity if self.planning and person.id not in self.formers else None,
        )


def get_person(session: SchedulerSession, person_id: uuid.UUID) -> PersonOut:
    """One person as the caller may see them; for a people manager, whether a linked person's Email is still their
    account's, and verified, asked of the host after the read (hooks are asked outside operations)."""
    with session.read() as s:
        row = directory(s)
        reader = _Reader(session, s)
        found = reader.out(person_of(session, row, person_id))
    email = found.fields.get("email")
    if reader.manager and found.user_id is not None and isinstance(email, str) and email and session.finds_members():
        if session.verified_member_by_email(email) == found.user_id:
            found.email_differs = found.email_unverified = False
        elif session.known_user(found.user_id):  # hosts find no disabled account by its email: it needn't differ
            same = session.member_has_email(found.user_id, email)
            found.email_differs, found.email_unverified = same is not True, same
    return found


def _cursor(value: str) -> tuple[str, str]:
    try:
        name, id = json.loads(base64.urlsafe_b64decode(value.encode()))
        if isinstance(name, str) and isinstance(id, str):
            return name, id
    except (ValueError, binascii.Error, TypeError):
        pass
    raise ValidationFailed([Issue("value.invalid", ("cursor",), {"reason": "cursor"})])


def _next(person: ResourceOut) -> str:
    return base64.urlsafe_b64encode(json.dumps([person.name, str(person.id)]).encode()).decode()


def list_people(
    session: SchedulerSession,
    *,
    q: str | None = None,
    team: str | None = None,
    job_role: str | None = None,
    location: uuid.UUID | None = None,
    include_former: bool = False,
    limit: int = 100,
    cursor: str | None = None,
) -> PersonPage:
    """The organization's people (M10 spec §4.1) for every member, as the caller sees them, sorted by name: `q` matches
    the name, and the Email where the caller sees it; `team`, `job_role`, `location` filter; former staff only with
    `include_former`."""
    after = _cursor(cursor) if cursor is not None else None
    needle = q.strip().casefold() if q else ""
    with session.read() as s:
        row = directory(s)
        reader = _Reader(session, s)
        found: list[ResourceOut] = []
        for person in people(session, row.person_type_id):
            fields = person.fields
            if person.id in reader.formers and not include_former:
                continue
            if team is not None and fields.get("team") != team:
                continue
            if job_role is not None and fields.get("job_role") != job_role:
                continue
            if location is not None and fields.get("location") != str(location):
                continue
            email = fields.get("email")
            if (
                needle
                and needle not in person.name.casefold()
                and not (isinstance(email, str) and needle in email.casefold())
            ):
                continue
            found.append(person)
        found.sort(key=lambda p: (name_key(p.name), str(p.id)))
        if after is not None:
            start = (name_key(after[0]), after[1])
            found = [p for p in found if (name_key(p.name), str(p.id)) > start]
        page = found[:limit]
        more = len(found) > limit
        return PersonPage(items=[reader.out(p) for p in page], next_cursor=_next(page[-1]) if more else None)


def create_person(session: SchedulerSession, data: PersonIn) -> PersonOut:
    """Add a person as the caller (a people manager), then make what's derived as the plugin."""
    with session.write() as s:
        row = locked_directory(s)
        session.authorize("products.people_plan")
        with session.as_plugin():
            hold_trees(session)  # before the person's row, whose unique values an import takes after the trees
        made = session.resources.create(
            ResourceIn(resource_type_id=row.person_type_id, name=data.name, fields=_trimmed(data.fields))
        )
        with session.as_plugin():
            sync_person(session, made.id)
            sync_trees(session, [made.id])
            sync_allowances(session, [made.id])
            follow_working_day(session, [made.id])
    return get_person(session, made.id)


def update_person(session: SchedulerSession, person_id: uuid.UUID, patch: PersonPatch) -> PersonOut:
    """Change a person as the caller: a planner only Team, Job role and Skills (the core's rule, widened)."""
    with session.write() as s:
        row = locked_directory(s)
        session.authorize("products.people_plan")
        current = person_of(session, row, person_id)
        changes: dict[str, Any] = {}
        if patch.name is not None:
            changes["name"] = patch.name
        if patch.fields is not None:
            changes["fields"] = {**current.fields, **_trimmed(patch.fields)}
        if changes:
            with session.as_plugin():
                hold_trees(session)  # before the quotas, as booking writes lock them
            hold_quotas(session, [person_id])  # before the person's row, as booking writes lock them (spec §7.2)
            hold_allowances(session)  # and Leave's, which their allowances are written in (spec §5.2)
            session.resources.update(person_id, ResourcePatch.model_validate(changes))
            with session.as_plugin():
                sync_person(session, person_id)
                sync_trees(session, [person_id])
                sync_allowances(session, [person_id])
                follow_working_day(session, [person_id])  # moved to another location: its working day
    return get_person(session, person_id)


def set_weeks(session: SchedulerSession, person_id: uuid.UUID, data: WeeksIn) -> PersonOut:
    """Give a person working weeks of their own, or `[]`: their location's (people managers); where Planning is
    added, their hours a day follow (spec §7.2)."""
    with session.write() as s:
        row = locked_directory(s)
        session.authorize("products.people_write")
        person_of(session, row, person_id)
        with session.as_plugin():
            hold_quotas(session, [person_id])  # before `sync_person` may write the person's row
            sync_person(session, person_id)
            found = session.calendars.list(external_id=own_calendar_external_id(person_id), limit=1).items
            if not found:
                raise NotAPerson("this person has no calendar of their own")
            session.calendars.update(found[0].id, CalendarPatch(weeks=data.weeks))
            follow_working_day(session, [person_id], weeks_changed=True)
    return get_person(session, person_id)


def remove_person(session: SchedulerSession, person_id: uuid.UUID) -> RemovedOut:
    """Remove a person (people managers): deleted with their calendar when nothing uses them; else anonymized as the
    caller, kept as former staff with `active_until` today."""
    with session.write() as s:
        row = locked_directory(s)
        session.authorize("products.people_write")
        person_of(session, row, person_id)
        s.execute(delete(LinkConflictRow).where(LinkConflictRow.resource_id == person_id))
        try:
            with session.savepoint():
                session.resources.delete(person_id)
        except InUse:
            with session.as_plugin():
                today = today_at(session, session.resources.get(person_id).fields.get("location"))
                session.resources.anonymize(person_id)
                mark_former(session, person_id, today)
            return RemovedOut(outcome="anonymized")
        with session.as_plugin():
            for calendar in session.calendars.list(external_id=own_calendar_external_id(person_id), limit=1).items:
                session.calendars.delete(calendar.id)
            sync_trees(session, [])
        return RemovedOut(outcome="deleted")
