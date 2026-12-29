"""Planning's clients (M10 spec §7.1): a name and a color each, kept by the plugin, which is authoritative. A client's
name is its projects' `category`, so the core's filters group projects by client: renaming a client rewrites them,
deleting one clears them, in the same write and as the plugin (derived records, spec §3.3). Recoloring changes no
project: a new project starts with its client's color."""

import uuid
from typing import Annotated

from pydantic import BaseModel, ConfigDict, StringConstraints
from sqlalchemy import select
from sqlalchemy.orm import Session

from open_scheduler.errors import NotFound, SchedulerError
from open_scheduler.schemas import BookingTypePatch, Color
from open_scheduler.service import SchedulerSession
from open_scheduler.storage import name_key

from ..leave.presets import fold
from ..models import PlanningClientRow, PlanningProjectRow
from .access import PlanningContext

__all__ = [
    "ClientIn",
    "ClientName",
    "ClientNameTaken",
    "ClientOut",
    "ClientPatch",
    "NotAClient",
    "add_client",
    "change_client",
    "client_out",
    "client_row",
    "clients",
    "make_client",
    "remove_client",
]

ClientName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]


class NotAClient(NotFound):
    default_code = "products.not_a_client"


class ClientNameTaken(SchedulerError):
    """Two clients of one name couldn't be told apart in the filters, which group projects by the name."""

    status = 409
    default_code = "products.client_name_taken"


class ClientIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: ClientName
    color: Color


class ClientPatch(BaseModel):
    """Each left out (or null) stays as it is."""

    model_config = ConfigDict(extra="forbid")

    name: ClientName | None = None
    color: Color | None = None


class ClientOut(BaseModel):
    id: uuid.UUID
    name: str
    color: str


def client_out(row: PlanningClientRow) -> ClientOut:
    return ClientOut(id=row.id, name=row.name, color=row.color)


def _clean(name: str) -> str:
    return " ".join(name.split())


def clients(s: Session, workspace_id: uuid.UUID) -> list[PlanningClientRow]:
    """The plan's clients by name, ignoring case and accents, then as written, then by id."""
    found = s.scalars(select(PlanningClientRow).where(PlanningClientRow.workspace_id == workspace_id))
    return sorted(found, key=lambda row: (name_key(row.name), row.name, str(row.id)))


def client_row(s: Session, workspace_id: uuid.UUID, client_id: uuid.UUID) -> PlanningClientRow:
    """The plan's client; 404 `products.not_a_client` for any other id."""
    row = s.scalars(
        select(PlanningClientRow).where(
            PlanningClientRow.id == client_id, PlanningClientRow.workspace_id == workspace_id
        )
    ).first()
    if row is None:
        raise NotAClient("the plan has no such client")
    return row


def _name_free(s: Session, workspace_id: uuid.UUID, name: str, own: uuid.UUID | None = None) -> None:
    wanted = fold(name)
    for row in clients(s, workspace_id):
        if row.id != own and fold(row.name) == wanted:
            raise ClientNameTaken("another client has this name", params={"name": name})


def make_client(s: Session, workspace_id: uuid.UUID, name: str, color: str) -> PlanningClientRow:
    """A client, in the write that is running; 409 for a name another has."""
    clean = _clean(name)
    _name_free(s, workspace_id, clean)
    row = PlanningClientRow(workspace_id=workspace_id, name=clean, color=color.lower())
    s.add(row)
    s.flush()
    return row


def _projects_of(s: Session, client_id: uuid.UUID) -> list[uuid.UUID]:
    found = s.scalars(select(PlanningProjectRow.booking_type_id).where(PlanningProjectRow.client_id == client_id))
    return sorted(found)


def _categorize(session: SchedulerSession, booking_type_ids: list[uuid.UUID], category: str | None) -> None:
    """Each project's `category`, as the plugin, where it differs: a project an admin deleted under Advanced is
    skipped (its row goes with the event)."""
    if not booking_type_ids:
        return
    with session.as_plugin():
        for booking_type_id in booking_type_ids:
            try:
                current = session.booking_types.get(booking_type_id)
            except NotFound:
                continue
            if current.category != category:
                session.booking_types.update(booking_type_id, BookingTypePatch(category=category))


def add_client(session: SchedulerSession, context: PlanningContext, data: ClientIn) -> ClientOut:
    """A new client, after `planner_check` in the write that is running."""
    with session.write() as s:
        return client_out(make_client(s, context.workspace_id, data.name, data.color))


def change_client(
    session: SchedulerSession, context: PlanningContext, client_id: uuid.UUID, patch: ClientPatch
) -> ClientOut:
    """Rename or recolor a client, after `planner_check`; a new name becomes its projects' category."""
    with session.write() as s:
        row = client_row(s, context.workspace_id, client_id)
        renamed = patch.name is not None and _clean(patch.name) != row.name
        if patch.name is not None and renamed:
            clean = _clean(patch.name)
            _name_free(s, context.workspace_id, clean, row.id)
            row.name = clean
        if patch.color is not None:
            row.color = patch.color.lower()
        s.flush()
        if renamed:
            _categorize(session, _projects_of(s, row.id), row.name)
        return client_out(row)


def remove_client(session: SchedulerSession, context: PlanningContext, client_id: uuid.UUID) -> None:
    """Delete a client, after `planner_check`: its projects keep going without one (no category)."""
    with session.write() as s:
        row = client_row(s, context.workspace_id, client_id)
        projects = _projects_of(s, row.id)
        for project in s.scalars(select(PlanningProjectRow).where(PlanningProjectRow.client_id == row.id)):
            project.client_id = None
        s.delete(row)
        s.flush()
        _categorize(session, projects, None)
