"""People's directory (M10 spec §4.1, §4.3): the organization's Person type, with its built-in fields, and its first
location, made once by `ensure_directory`. The leave and planning templates share the type (`products.person`), so
whichever is made first, the other uses it; a template brings the select options the type lacks."""

import uuid
from dataclasses import dataclass
from decimal import Decimal
from typing import Final, Literal

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.errors import NotFound, SchedulerError
from open_scheduler.plugins import queue
from open_scheduler.schemas import (
    CalendarIn,
    HolidayRegionIn,
    HoursIn,
    ResourceTypeIn,
    ResourceTypeOut,
    ResourceTypePatch,
    WeekPatternIn,
)
from open_scheduler.service import SchedulerSession

from .models import DirectoryRow, LocationRow

__all__ = [
    "PERSON_EXTERNAL_ID",
    "PERSON_FIELDS",
    "PLANNING_FIELDS",
    "Basics",
    "NotReady",
    "builtin_defs",
    "complete_type",
    "directory",
    "ensure_directory",
    "lock_directory",
    "locked_directory",
    "standard_week",
]

Language = Literal["en", "de"]

PERSON_EXTERNAL_ID: Final = "products.person"
PERSON_FIELDS: Final = ("email", "team", "job_role", "skills", "manager", "location", "joined", "left")
PLANNING_FIELDS: Final = frozenset({"team", "job_role", "skills"})
"""What `products.people_manage_planning` may change (M10 spec §4.1)."""
LOCATION_TYPE: Final = "products.location"

_LABELS: Final[dict[str, tuple[str, str]]] = {
    "email": ("Email", "E-Mail"),
    "team": ("Team", "Team"),
    "job_role": ("Job role", "Tätigkeit"),
    "skills": ("Skills", "Kenntnisse"),
    "manager": ("Manager", "Führungskraft"),
    "location": ("Location", "Standort"),
    "joined": ("Joined", "Eintritt"),
    "left": ("Left", "Austritt"),
}
_PERSON: Final = ("Person", "Person")
_UNIT: Final = ("h/day", "Std./Tag")
_FIRST_LOCATION: Final = ("Main office", "Hauptsitz")


class NotReady(SchedulerError):
    """People isn't set up in this organization yet: its basics haven't been stored, nor a product holding People
    added."""

    status = 409
    default_code = "products.people_not_ready"


@dataclass(frozen=True)
class Basics:
    """An organization's basics (M10 spec §8.1), which its first location takes: `country` and `region` for its public
    holidays, its time zone, the language of the names made, and the first location's name (default: "Main office")."""

    country: str | None
    region: str | None
    time_zone: str
    language: Language = "en"
    location_name: str | None = None


def _pick(texts: tuple[str, str], language: Language) -> str:
    return texts[1] if language == "de" else texts[0]


def standard_week() -> list[WeekPatternIn]:
    """Monday to Friday, 09:00 to 17:00: a new location's week."""
    hours = [HoursIn(start="09:00", end="17:00")]
    return [WeekPatternIn(days={day: hours for day in ("mon", "tue", "wed", "thu", "fri")})]


def builtin_defs(language: Language, type_id: uuid.UUID | None) -> list[FieldDef]:
    """The Person type's built-in fields, in `PERSON_FIELDS` order (M10 spec §4.1): select options start empty;
    `manager` names a Person (`type_id`, unknown before the type exists)."""

    def label(key: str) -> str:
        return _pick(_LABELS[key], language)

    return [
        FieldDef(key="email", label=label("email"), type=FieldType.TEXT, unique=True, private=True),
        FieldDef(key="team", label=label("team"), type=FieldType.SELECT, options=[]),
        FieldDef(key="job_role", label=label("job_role"), type=FieldType.SELECT, options=[]),
        FieldDef(key="skills", label=label("skills"), type=FieldType.SELECT, options=[], multiple=True),
        FieldDef(
            key="manager",
            label=label("manager"),
            type=FieldType.RESOURCE,
            private=True,
            resource_type_ids=[type_id] if type_id is not None else None,
        ),
        FieldDef(key="location", label=label("location"), type=LOCATION_TYPE),
        FieldDef(key="joined", label=label("joined"), type=FieldType.DATE, private=True),
        FieldDef(key="left", label=label("left"), type=FieldType.DATE, private=True),
    ]


def lock_directory(s: Session) -> DirectoryRow | None:
    """The organization's directory row, locked for this write (PostgreSQL: `FOR UPDATE`), so changes to People,
    Locations and the products' trees take turns; None before People is set up."""
    return s.scalars(select(DirectoryRow).with_for_update()).first()


def locked_directory(s: Session) -> DirectoryRow:
    """The directory row, locked for this write; `NotReady` without one."""
    found = lock_directory(s)
    if found is None:
        raise NotReady("People isn't set up in this organization yet")
    return found


def directory(s: Session) -> DirectoryRow:
    """The directory row, unlocked; `NotReady` (409 `products.people_not_ready`) without one."""
    found = s.scalars(select(DirectoryRow)).first()
    if found is None:
        raise NotReady("People isn't set up in this organization yet")
    return found


def ensure_directory(session: SchedulerSession, basics: Basics) -> uuid.UUID:
    """Set People up, as the session's user (a tenant admin, or the plugin's own job), in one write: the Person type
    (the templates' `products.person` if one made it), its missing built-in fields, and the first location from the
    basics when there is none; a type without a calendar gets the first location's. Running it again changes
    nothing. Returns the type's id. A built-in key the type has
    with another type is left as it is (the nightly check reports it)."""
    language = basics.language
    with session.write() as s:
        row = lock_directory(s)
        if row is None:
            try:
                with session.savepoint() as part:
                    part.add(DirectoryRow(person_type_id=uuid.UUID(int=0), language=language))
                    part.flush()
            except IntegrityError:  # another write set People up at the same moment: it went first
                pass
            row = lock_directory(s)
            assert row is not None
        kind = _person_type(session, row, language)
        row.person_type_id = kind.id
        complete_type(session, kind, row.language)
        if row.first_location_id is None or not _is_location(s, row.first_location_id):
            row.first_location_id = _first_location(session, s, basics)
        if session.resource_types.get(kind.id).calendar_id is None:
            # until a person has a calendar of their own (the plugin's job), they work the first location's week, not
            # round the clock: a template's samples are counted against budgets before that job runs
            session.resource_types.update(kind.id, ResourceTypePatch(calendar_id=row.first_location_id))
        s.flush()
        queue(s, "products.people_check", {})  # places those already there (M10 spec §4.1)
        return kind.id


def _is_location(s: Session, calendar_id: uuid.UUID) -> bool:
    return s.scalars(select(LocationRow.id).where(LocationRow.calendar_id == calendar_id)).first() is not None


def _person_type(session: SchedulerSession, row: DirectoryRow, language: Language) -> ResourceTypeOut:
    if row.person_type_id != uuid.UUID(int=0):
        try:
            return session.resource_types.get(row.person_type_id)
        except NotFound:
            pass  # deleted under Advanced: adopt or make one again
    found = session.resource_types.list(external_id=PERSON_EXTERNAL_ID, limit=1).items
    if found:
        return found[0]
    made = session.resource_types.create(
        ResourceTypeIn(
            name=_pick(_PERSON, language),
            capacity_unit=_pick(_UNIT, language),
            default_capacity=Decimal(8),
            field_defs=builtin_defs(language, None),
            people=True,
            external_id=PERSON_EXTERNAL_ID,
        )
    )
    return made


def complete_type(session: SchedulerSession, kind: ResourceTypeOut, language: str) -> list[str]:
    """Add the built-in fields `kind` lacks, after its own, and name the type itself in the manager field; and say its
    rows are people (`people`, M3 spec §2.3), which a type made before that, or by a template, may not. Returns what
    it found: `products.field_restored` per field added or repaired, `products.field_wrong_type` per built-in key the
    type has with another type (left as it is: its values would be lost)."""
    if not kind.people:  # a member's booking on a person without an account would be their own
        kind = session.resource_types.update(kind.id, ResourceTypePatch(people=True))
    defs = list(kind.field_defs)
    have = {d.key: d for d in defs}
    found: list[str] = []
    for wanted in builtin_defs("de" if language == "de" else "en", kind.id):
        existing = have.get(wanted.key)
        if existing is None:
            defs.append(wanted)
            found.append("products.field_restored")
        elif existing.type != wanted.type:
            found.append("products.field_wrong_type")
    for index, definition in enumerate(defs):
        if (
            definition.key == "manager"
            and definition.type == FieldType.RESOURCE
            and definition.resource_type_ids != [kind.id]
        ):
            defs[index] = definition.model_copy(update={"resource_type_ids": [kind.id]})
            found.append("products.field_restored")
    if {"products.field_restored"} & set(found):
        session.resource_types.update(kind.id, ResourceTypePatch(field_defs=defs))
    return found


def _first_location(session: SchedulerSession, s: Session, basics: Basics) -> uuid.UUID:
    """The first location's calendar id: the first location there is, else one made from the basics."""
    existing = s.scalars(select(LocationRow).order_by(LocationRow.position, LocationRow.created_at)).first()
    if existing is not None:
        return existing.calendar_id
    holidays = (
        [HolidayRegionIn(country=basics.country, subdivision=basics.region)] if basics.country is not None else []
    )
    calendar = session.calendars.create(
        CalendarIn(
            name=basics.location_name or _pick(_FIRST_LOCATION, basics.language),
            time_zone=basics.time_zone,
            weeks=standard_week(),
            holidays=holidays,
        )
    )
    s.add(LocationRow(calendar_id=calendar.id, position=0))
    return calendar.id
