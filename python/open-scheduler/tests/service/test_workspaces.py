"""Workspaces: CRUD, external ids, pagination, cascading delete (spec §2.2, §5.1)."""

import pytest
from pydantic import ValidationError as PydanticError

from open_scheduler.errors import ExternalIdTaken, NotFound, ValidationFailed
from open_scheduler.ids import uuid7
from open_scheduler.schemas import NodePatch, WorkspaceIn, WorkspacePatch
from open_scheduler.service import SchedulerSession

from .build import at, book, booking_type, issue_codes, place, resource, workspace


def test_create_get_update_delete(s: SchedulerSession) -> None:
    ws = s.workspaces.create(WorkspaceIn(name="Lab", description="Microscopes", metadata={"hr": 1}, external_id="w-1"))
    assert s.workspaces.get(ws.id) == ws
    updated = s.workspaces.update(ws.id, WorkspacePatch(name="Lab 2"))
    assert (updated.name, updated.description, updated.metadata, updated.external_id) == (
        "Lab 2",
        "Microscopes",
        {"hr": 1},
        "w-1",
    )
    assert updated.updated_at >= ws.updated_at
    cleared = s.workspaces.update(ws.id, WorkspacePatch(description=None, external_id=None))
    assert (cleared.name, cleared.description, cleared.external_id) == ("Lab 2", None, None)
    s.workspaces.delete(ws.id)
    with pytest.raises(NotFound):
        s.workspaces.get(ws.id)


def test_unknown_ids_are_not_found(s: SchedulerSession) -> None:
    missing = uuid7()
    with pytest.raises(NotFound):
        s.workspaces.get(missing)
    with pytest.raises(NotFound):
        s.workspaces.update(missing, WorkspacePatch(name="x"))
    with pytest.raises(NotFound):
        s.workspaces.delete(missing)


def test_external_id_is_unique_per_tenant(s: SchedulerSession) -> None:
    first = workspace(s, external_id="hr-1")
    with pytest.raises(ExternalIdTaken):
        workspace(s, external_id="hr-1")
    second = workspace(s, "Other")
    with pytest.raises(ExternalIdTaken):
        s.workspaces.update(second.id, WorkspacePatch(external_id="hr-1"))
    assert s.workspaces.update(first.id, WorkspacePatch(external_id="hr-1")).external_id == "hr-1"


def test_list_is_paginated_in_creation_order(s: SchedulerSession) -> None:
    created = [workspace(s, f"W{i}").id for i in range(5)]
    first = s.workspaces.list(limit=2)
    assert [w.id for w in first.items] == created[:2] and first.next_cursor
    second = s.workspaces.list(limit=2, cursor=first.next_cursor)
    third = s.workspaces.list(limit=2, cursor=second.next_cursor)
    assert [w.id for w in second.items + third.items] == created[2:]
    assert third.next_cursor is None
    assert [w.id for w in s.workspaces.list().items] == created


def test_list_filters_by_external_id(s: SchedulerSession) -> None:
    workspace(s, "A", external_id="a")
    b = workspace(s, "B", external_id="b")
    assert [w.id for w in s.workspaces.list(external_id="b").items] == [b.id]


@pytest.mark.parametrize("limit", [0, 1001])
def test_limit_is_1_to_1000(s: SchedulerSession, limit: int) -> None:
    with pytest.raises(ValidationFailed) as error:
        s.workspaces.list(limit=limit)
    assert issue_codes(error.value) == [("value.invalid", ("limit",))]


def test_invalid_cursor(s: SchedulerSession) -> None:
    with pytest.raises(ValidationFailed) as error:
        s.workspaces.list(cursor="not-a-cursor")
    assert issue_codes(error.value) == [("value.invalid", ("cursor",))]


def test_delete_removes_tree_booking_types_and_bookings_but_not_resources(s: SchedulerSession) -> None:
    ws = workspace(s)
    scope = resource(s, "Microscope")
    node = place(s, ws, scope)
    type_ = booking_type(s, ws)
    booking = book(s, type_, at(9), at(10), scope)
    s.workspaces.delete(ws.id)
    assert s.resources.get(scope.id).name == "Microscope"
    with pytest.raises(NotFound):
        s.bookings.get(booking.id)
    with pytest.raises(NotFound):
        s.booking_types.get(type_.id)
    with pytest.raises(NotFound):
        s.nodes.update(node.id, NodePatch(position=0))
    s.resources.delete(scope.id)  # no longer in use


def test_a_workspace_has_a_reference_zone(s: SchedulerSession) -> None:
    assert workspace(s).time_zone == "UTC"
    office = s.workspaces.create(WorkspaceIn(name="Office", time_zone="Europe/Berlin"))
    assert s.workspaces.get(office.id).time_zone == "Europe/Berlin"
    moved = s.workspaces.update(office.id, WorkspacePatch(time_zone="America/Santiago"))
    assert (moved.time_zone, moved.name) == ("America/Santiago", "Office")
    with pytest.raises(PydanticError) as error:
        WorkspacePatch(time_zone="Mars/Base")
    assert [e["type"] for e in error.value.errors()] == ["time.unknown_zone"]
