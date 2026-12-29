"""Importing people (M10 spec §4.1): the core's resource import (§3.13) of the Person type as the caller, matched by
Email, all rows or none. Before it, the file's Location column may name a location instead of giving its id, and its
Emails are trimmed; after it, as the plugin, the people it added or changed get what's derived. Linking follows from
their events (the plugin's handler)."""

import csv
import io
import uuid
from collections.abc import Collection, Mapping, Sequence

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from open_scheduler.data_out.csv_format import parse_csv
from open_scheduler.data_out.csv_import import import_resources
from open_scheduler.errors import NotFound
from open_scheduler.schemas import IMPORT_MAX_CHARS, ResourceImportOut
from open_scheduler.service import SchedulerSession

from .directory import locked_directory
from .leave.allowances import hold_allowances, sync_allowances
from .models import LocationRow
from .planning.capacity import follow_working_day, hold_quotas
from .sync import hold_trees, sync_people, sync_trees

__all__ = ["BODY_LIMIT", "PeopleImportIn", "import_people"]

BODY_LIMIT = 6 * 1024 * 1024  # a file of IMPORT_MAX_CHARS, escaped as JSON


class PeopleImportIn(BaseModel):
    """`csv`: the file, comma or semicolon; `columns`: its own headers mapped to the import's (`name`, `field.email`,
    `field.location`, …); `dry_run`: check everything, keep nothing."""

    model_config = ConfigDict(extra="forbid")

    csv: str = Field(max_length=IMPORT_MAX_CHARS)
    columns: dict[str, str] | None = Field(default=None, max_length=500)
    dry_run: bool = False


def _column(header: Sequence[str], columns: Mapping[str, str], wanted: str) -> int | None:
    """The index of the file column the import reads as `wanted`, as the core maps it."""
    for index, title in enumerate(header):
        mapped = columns.get(title, columns.get(title.strip()))
        if (mapped if mapped is not None else title).strip() == wanted:
            return index
    return None


def _prepared(text: str, columns: Mapping[str, str], locations: Mapping[str, str]) -> str:
    """The file with each Location named by its id (a name matched ignoring case and spaces; anything else kept for
    the field's own check) and each Email trimmed; as it is when it can't be read (the import says why)."""
    try:
        header, rows = parse_csv(text)
    except ValueError:
        return text
    where = _column(header, columns, "field.location")
    email = _column(header, columns, "field.email")
    if where is None and email is None:
        return text
    for row in rows:
        if where is not None and where < len(row):
            row[where] = locations.get(row[where].strip().casefold(), row[where].strip())
        if email is not None and email < len(row):
            row[email] = row[email].strip()
    out = io.StringIO(newline="")
    writer = csv.writer(out, lineterminator="\n")
    writer.writerow(header)
    writer.writerows(rows)
    return out.getvalue()


def _location_names(session: SchedulerSession, ids: Sequence[uuid.UUID]) -> dict[str, str]:
    """Each location's name (casefolded) → its id; the first in the list wins a name two share."""
    found: dict[str, str] = {}
    for id in ids:
        try:
            calendar = session.calendars.get(id)
        except NotFound:
            continue
        found.setdefault(calendar.name.strip().casefold(), str(id))
    return found


def import_people(session: SchedulerSession, data: PeopleImportIn) -> ResourceImportOut:
    """Import people (`products.people_manage`) in one write; when it's kept, bring them in step as the plugin.

    What others wait for is held as late as it can be: Leave's allowances every leave request takes, the trees every
    new open role. Nobody can wait for a person who is only being made, so a file of new people holds them once they
    are all made. One that changes people holds them before the first of those rows, as booking writes do."""
    columns = data.columns or {}

    def before(changed: Collection[uuid.UUID]) -> None:
        if changed:
            with session.as_plugin():
                hold_trees(session)
                hold_quotas(session, changed)
                hold_allowances(session)

    with session.write() as s:
        row = locked_directory(s)
        session.authorize("products.people_write")
        with session.as_plugin():
            rows = s.scalars(select(LocationRow).order_by(LocationRow.position, LocationRow.created_at))
            names = _location_names(session, [r.calendar_id for r in rows])
        answer = import_resources(
            session,
            csv=_prepared(data.csv, columns, names),
            resource_type_id=row.person_type_id,
            match="email",
            columns=columns or None,
            dry_run=data.dry_run,
            before=None if data.dry_run else before,
        )
        if answer.applied:
            changed = [r.resource_id for r in answer.rows if r.resource_id is not None and r.outcome != "unchanged"]
            with session.as_plugin():
                hold_trees(session)  # before the lock on every calendar
                sync_people(session, changed)
                sync_trees(session, changed)
                follow_working_day(session, changed)  # where Planning is added (spec §7.2)
                sync_allowances(session, changed)  # last: every leave request waits for it
        return answer
