"""Keeping People in step (M10 spec §4.1–§4.3). What the plugin derives from a person, kept as they change, whoever
changes them and through whichever API:

- their own calendar (`products.person_calendar.<id>`), named after them, under their location's calendar, with no
  week of its own until someone gives it one (it inherits the location's), and the person's `calendar_id` on it;
- their location, the first location when they have none or one that's gone;
- `active_until`, their Left date;
- one node in every workspace whose product holds People: under their team's group, which is made, or adopted from
  an unrecorded root group with the team's label (never Planning's "Open roles" group), and renamed with the team; at
  the root without a team, unless already placed outside a team's group (open roles stay where they are). A team's
  empty group is removed.

Former staff (removed people kept for their bookings) are left as they are. Everything here runs as the plugin: in
`session.as_plugin()` after a route's own check, or in the plugin's handler and jobs. Each function locks the
directory row first, so changes to People take turns, and changes nothing when everything is in step."""

import logging
import uuid
from collections.abc import Collection
from datetime import date
from typing import Any, Final
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from open_scheduler.engine.fields import FieldType
from open_scheduler.errors import NotFound
from open_scheduler.plugins import queue
from open_scheduler.schemas import CalendarIn, CalendarPatch, NodeIn, NodeOut, NodePatch, ResourceOut, ResourcePatch
from open_scheduler.service import SchedulerSession

from .directory import complete_type, lock_directory
from .models import FormerRow, LinkConflictRow, LocationRow, PeopleCheckRow, PlanningPlanRow, TeamNodeRow

__all__ = [
    "CALENDAR_PREFIX",
    "CHECK",
    "HANDLER",
    "PeopleCheckOut",
    "as_uuid",
    "check_people",
    "hold_trees",
    "last_check",
    "mark_former",
    "own_calendar_external_id",
    "people",
    "queue_check",
    "sync_person",
    "sync_trees",
    "today_at",
]

log = logging.getLogger(__name__)

CALENDAR_PREFIX: Final = "products.person_calendar."
CHECK: Final = "products.people_check"
HANDLER: Final = "products.people_sync"
PAGE: Final = 500

Repair = dict[str, str | None]


class PeopleCheckOut(BaseModel):
    """The last nightly check (M10 spec §4.1): when it ran, and what it repaired or found, each a `code` with the
    person (`resource_id`) or workspace it was about."""

    ran_at: Any = None
    repaired: list[Repair] = []


def own_calendar_external_id(person_id: uuid.UUID) -> str:
    return f"{CALENDAR_PREFIX}{person_id}"


def _repair(code: str, resource_id: uuid.UUID | None = None, workspace_id: uuid.UUID | None = None) -> Repair:
    return {
        "code": code,
        "resource_id": str(resource_id) if resource_id else None,
        "workspace_id": str(workspace_id) if workspace_id else None,
    }


def _formers(s: Session) -> set[uuid.UUID]:
    return set(s.scalars(select(FormerRow.resource_id)))


def people(session: SchedulerSession, kind: uuid.UUID) -> list[ResourceOut]:
    """Every resource of the Person type, as the session sees them."""
    found: list[ResourceOut] = []
    cursor: str | None = None
    while True:
        page = session.resources.list(resource_type_id=kind, limit=PAGE, cursor=cursor)
        found.extend(page.items)
        cursor = page.next_cursor
        if cursor is None:
            return found


def as_uuid(value: object) -> uuid.UUID | None:
    """A field value as a UUID, else None."""
    try:
        return uuid.UUID(value) if isinstance(value, str) else None
    except ValueError:
        return None


def _as_date(value: object) -> date | None:
    try:
        return date.fromisoformat(value) if isinstance(value, str) else None
    except ValueError:
        return None


def sync_person(session: SchedulerSession, person_id: uuid.UUID) -> list[Repair]:
    """Bring one person's calendar, location and `active_until` in step; what it changed (none for someone who isn't
    a person, is former staff, or is in step)."""
    with session.write() as s:
        row = lock_directory(s)
        if row is None or person_id in _formers(s):
            return []
        try:
            person = session.resources.get(person_id)
        except NotFound:
            return []
        if person.resource_type_id != row.person_type_id:
            return []
        repairs: list[Repair] = []
        locations = set(s.scalars(select(LocationRow.calendar_id)))
        fields = dict(person.fields)
        changes: dict[str, object] = {}
        location = as_uuid(fields.get("location"))
        if location is None or location not in locations:
            location = row.first_location_id
            if location is None or location not in locations:
                return []  # the first location is gone: the nightly check names another
            fields["location"] = str(location)
            changes["fields"] = fields
            repairs.append(_repair("products.location_default", person.id))
        calendar_id = _own_calendar(session, person, location, repairs)
        if person.calendar_id != calendar_id:
            changes["calendar_id"] = calendar_id
            repairs.append(_repair("products.calendar_linked", person.id))
        left = _as_date(fields.get("left"))
        if person.active_until != left:
            changes["active_until"] = left
            repairs.append(_repair("products.active_until", person.id))
        if changes:
            session.resources.update(person.id, ResourcePatch.model_validate(changes))
        return repairs


def _own_calendar(
    session: SchedulerSession, person: ResourceOut, parent: uuid.UUID, repairs: list[Repair]
) -> uuid.UUID:
    external_id = own_calendar_external_id(person.id)
    found = session.calendars.list(external_id=external_id, limit=1).items
    if not found:
        made = session.calendars.create(CalendarIn(name=person.name, parent_id=parent, external_id=external_id))
        repairs.append(_repair("products.calendar_made", person.id))
        return made.id
    calendar = found[0]
    changes: dict[str, object] = {}
    if calendar.parent_id != parent:
        changes["parent_id"] = parent
        repairs.append(_repair("products.calendar_parent", person.id))
    if calendar.name != person.name:
        changes["name"] = person.name
    if changes:
        session.calendars.update(calendar.id, CalendarPatch.model_validate(changes))
    return calendar.id


def today_at(session: SchedulerSession, location: object) -> date:
    """Today at a location (its calendar's time zone), else in UTC."""
    calendar_id = as_uuid(location)
    zone: str | None = None
    if calendar_id is not None:
        try:
            zone = session.calendars.get(calendar_id).time_zone
        except NotFound:
            zone = None
    try:
        return session.now().astimezone(ZoneInfo(zone)).date() if zone else session.now().date()
    except (ZoneInfoNotFoundError, ValueError):
        return session.now().date()


def mark_former(session: SchedulerSession, person_id: uuid.UUID, today: date) -> None:
    """As the plugin: an anonymized person becomes former staff, whose `active_until` is today unless it was earlier
    (M10 spec §4.1); their link conflict goes."""
    with session.write() as s:
        if s.scalars(select(FormerRow.id).where(FormerRow.resource_id == person_id)).first() is None:
            s.add(FormerRow(resource_id=person_id))
        s.execute(delete(LinkConflictRow).where(LinkConflictRow.resource_id == person_id))
        s.flush()
        person = session.resources.get(person_id)
        until = min(person.active_until, today) if person.active_until is not None else today
        if person.active_until != until:
            session.resources.update(person_id, ResourcePatch(active_until=until))


def _team_labels(session: SchedulerSession, kind: uuid.UUID) -> dict[str, str]:
    try:
        found = session.resource_types.get(kind)
    except NotFound:
        return {}
    for definition in found.field_defs:
        if definition.key == "team" and definition.type == FieldType.SELECT:
            return {option.value: option.label for option in definition.options or []}
    return {}


def hold_trees(session: SchedulerSession) -> None:
    """Lock now, in id order, every tree `sync_trees` may write later in this write, as the plugin: the workspaces of
    the products that hold People. A write that changes people's rows and then places them calls it right after the
    directory row (an import: after its turn), before it holds a calendar, a quota or a person: whoever else locks a
    tree (an import, a new open role, the deletion of a group, a booking under a rejecting limit on how many at once)
    locks it before those. Without People it does nothing."""
    with session.write() as s:
        if lock_directory(s) is not None:
            session.nodes.hold([workspace.id for workspace in session.products.workspaces(uses_people=True)])


def sync_trees(session: SchedulerSession, person_ids: Collection[uuid.UUID] | None = None) -> list[Repair]:
    """Place people in every People workspace (`person_ids`: only these; None: everyone), and keep the teams' groups
    named and the empty ones removed; what it changed."""
    with session.write() as s:
        row = lock_directory(s)
        if row is None:
            return []
        workspaces = session.products.workspaces(uses_people=True)
        if not workspaces:
            return []
        labels = _team_labels(session, row.person_type_id)
        formers = _formers(s)
        if person_ids is None:
            found = people(session, row.person_type_id)
        else:  # only these: placing one person mustn't read everyone
            found = [p for p in session.resources.get_many(set(person_ids)).values()]
        chosen = sorted(
            (p for p in found if p.id not in formers and p.resource_type_id == row.person_type_id),
            key=lambda p: p.id,
        )
        repairs: list[Repair] = []
        for workspace in workspaces:
            repairs.extend(_Tree(session, s, workspace.id, labels).sync(chosen))
        return repairs


class _Tree:
    """One People workspace's tree, while it's brought in step."""

    def __init__(self, session: SchedulerSession, s: Session, workspace_id: uuid.UUID, labels: dict[str, str]) -> None:
        self.session, self.s, self.workspace_id, self.labels = session, s, workspace_id, labels
        self.nodes: dict[uuid.UUID, NodeOut] = {n.id: n for n in session.nodes.list(workspace_id)}
        self.records: dict[str, TeamNodeRow] = {}
        self.repairs: list[Repair] = []
        kept = select(PlanningPlanRow.open_roles_node_id).where(PlanningPlanRow.workspace_id == workspace_id)
        self.kept: set[uuid.UUID] = {id for id in s.scalars(kept) if id is not None}  # no team's group
        for record in s.scalars(select(TeamNodeRow).where(TeamNodeRow.workspace_id == workspace_id)):
            node = self.nodes.get(record.node_id)
            if node is None or node.resource_id is not None:  # its group was deleted under Advanced
                s.delete(record)
            else:
                self.records[record.team] = record

    def _note(self, code: str, resource_id: uuid.UUID | None = None) -> None:
        self.repairs.append(_repair(code, resource_id, self.workspace_id))

    def _groups(self) -> set[uuid.UUID]:
        return {record.node_id for record in self.records.values()}

    def _group(self, team: str) -> uuid.UUID:
        record = self.records.get(team)
        if record is not None:
            return record.node_id
        label = self.labels.get(team, team)
        taken = self._groups() | self.kept
        adopted = next(
            (
                n
                for n in self.nodes.values()
                if n.resource_id is None and n.parent_id is None and n.label == label and n.id not in taken
            ),
            None,
        )
        if adopted is None:
            adopted = self.session.nodes.create(self.workspace_id, NodeIn(label=label))
            self.nodes[adopted.id] = adopted
            self._note("products.group_made")
        record = TeamNodeRow(workspace_id=self.workspace_id, team=team, node_id=adopted.id)
        self.s.add(record)
        self.records[team] = record
        return adopted.id

    def _move(self, node: NodeOut, parent: uuid.UUID | None, person_id: uuid.UUID) -> None:
        moved = self.session.nodes.update(node.id, NodePatch.model_validate({"parent_id": parent}))
        self.nodes[moved.id] = moved
        self._note("products.node_moved", person_id)

    def _place(self, person: ResourceOut) -> None:
        mine = sorted((n for n in self.nodes.values() if n.resource_id == person.id), key=lambda n: n.id)
        for extra in mine[1:]:
            self.session.nodes.delete(extra.id)
            del self.nodes[extra.id]
            self._note("products.node_removed", person.id)
        node = mine[0] if mine else None
        team = person.fields.get("team")
        parent = self._group(team) if isinstance(team, str) and team else None
        if node is None:
            made = self.session.nodes.create(self.workspace_id, NodeIn(parent_id=parent, resource_id=person.id))
            self.nodes[made.id] = made
            self._note("products.node_made", person.id)
        elif parent is not None and node.parent_id != parent:
            self._move(node, parent, person.id)
        elif parent is None and node.parent_id in self._groups():
            self._move(node, None, person.id)

    def sync(self, chosen: list[ResourceOut]) -> list[Repair]:
        for person in chosen:
            self._place(person)
        for team, record in list(self.records.items()):
            group = self.nodes[record.node_id]
            if not any(n.parent_id == group.id for n in self.nodes.values()):
                self.session.nodes.delete(group.id)
                del self.nodes[group.id]
                self.s.delete(record)
                del self.records[team]
                self._note("products.group_removed")
                continue
            label = self.labels.get(team)
            if label is not None and group.label != label:
                self.nodes[group.id] = self.session.nodes.update(group.id, NodePatch(label=label))
                self._note("products.group_renamed")
        self.s.flush()
        return self.repairs


# --- the handler, the nightly check ---------------------------------------------------------------------------------


def check_people(session: SchedulerSession) -> PeopleCheckOut | None:
    """The nightly check (M10 spec §4.1), in one write: the Person type's built-in fields restored, locations whose
    calendar was deleted dropped, everyone brought in step; the report stored, and returned. None without People."""
    with session.write() as s:
        row = lock_directory(s)
        if row is None:
            return None
        hold_trees(session)  # before any person's row is repaired
        repairs: list[Repair] = []
        try:
            kind = session.resource_types.get(row.person_type_id)
        except NotFound:
            kind = None
            repairs.append(_repair("products.type_missing"))
        if kind is not None:
            repairs.extend(_repair(code) for code in complete_type(session, kind, row.language))
        calendars = _calendar_ids(session)
        for location in list(s.scalars(select(LocationRow))):
            if location.calendar_id not in calendars:
                s.delete(location)
                repairs.append(_repair("products.location_dropped"))
        s.flush()
        rest = list(s.scalars(select(LocationRow).order_by(LocationRow.position, LocationRow.created_at)))
        if row.first_location_id not in {r.calendar_id for r in rest}:
            row.first_location_id = rest[0].calendar_id if rest else None
        if kind is not None:
            for person in people(session, kind.id):
                repairs.extend(sync_person(session, person.id))
            repairs.extend(sync_trees(session, None))
        now = session.now()
        stored = s.scalars(select(PeopleCheckRow)).first()
        if stored is None:
            s.add(PeopleCheckRow(ran_at=now, repaired=repairs))
        else:
            stored.ran_at, stored.repaired = now, repairs
        s.flush()
        return PeopleCheckOut(ran_at=now, repaired=repairs)


def _calendar_ids(session: SchedulerSession) -> set[uuid.UUID]:
    found: set[uuid.UUID] = set()
    cursor: str | None = None
    while True:
        page = session.calendars.list(limit=PAGE, cursor=cursor)
        found.update(c.id for c in page.items)
        cursor = page.next_cursor
        if cursor is None:
            return found


def last_check(s: Session) -> PeopleCheckOut:
    stored = s.scalars(select(PeopleCheckRow)).first()
    return PeopleCheckOut() if stored is None else PeopleCheckOut(ran_at=stored.ran_at, repaired=stored.repaired)


def queue_check(s: Session) -> None:
    queue(s, CHECK, {})
