"""`resource` fields (M10 spec §3.4): a reference to one resource of the tenant, of the listed types; checked when it
changes, on resource types only."""

import uuid

import pytest
from sqlalchemy import select

from open_scheduler.engine.fields import FieldDef
from open_scheduler.errors import ValidationFailed
from open_scheduler.schemas import ResourcePatch, ResourceTypePatch
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database
from open_scheduler.storage.models import ResourceType

from .build import booking_type, issue_codes, resource, resource_type, workspace
from .conftest import ALICE


def mentor(*types: uuid.UUID) -> FieldDef:
    return FieldDef(key="mentor", label="Mentor", type="resource", resource_type_ids=list(types) or None)


def test_a_reference_names_a_resource_of_the_listed_types(s: SchedulerSession) -> None:
    member = resource_type(s, "Member")
    device = resource_type(s, "Device")
    member = s.resource_types.update(member.id, ResourceTypePatch(field_defs=[mentor(member.id)]))  # itself
    lead = resource(s, "Lead", type_=member)
    probe = resource(s, "Probe", type_=device)
    ann = resource(s, "Ann", type_=member, fields={"mentor": str(lead.id).upper()})
    assert ann.fields == {"mentor": str(lead.id)}  # stored in one spelling
    with pytest.raises(ValidationFailed) as wrong_type:
        s.resources.update(ann.id, ResourcePatch(fields={"mentor": str(probe.id)}))
    assert issue_codes(wrong_type.value) == [("field.resource_type", ("fields", "mentor"))]
    with pytest.raises(ValidationFailed) as missing:
        s.resources.update(ann.id, ResourcePatch(fields={"mentor": str(uuid.uuid4())}))
    assert issue_codes(missing.value) == [("reference.not_found", ("fields", "mentor"))]


def test_another_tenants_resource_is_not_found(scheduler: Scheduler, s: SchedulerSession) -> None:
    with scheduler.session("globex", ALICE) as other:
        theirs = resource(other, "Theirs")
    member = resource_type(s, "Member", field_defs=[mentor()])
    with pytest.raises(ValidationFailed) as refused:
        resource(s, "Ann", type_=member, fields={"mentor": str(theirs.id)})
    assert issue_codes(refused.value) == [("reference.not_found", ("fields", "mentor"))]


def test_an_unchanged_reference_to_a_deleted_resource_keeps_passing(s: SchedulerSession) -> None:
    member = resource_type(s, "Member", field_defs=[mentor()])
    lead = resource(s, "Lead", type_=member)
    ann = resource(s, "Ann", type_=member, fields={"mentor": str(lead.id)})
    s.resources.delete(lead.id)
    renamed = s.resources.update(ann.id, ResourcePatch(name="Ann B.", fields={"mentor": str(lead.id)}))
    assert renamed.fields == {"mentor": str(lead.id)}


def test_a_booking_type_has_no_resource_or_unique_fields(s: SchedulerSession) -> None:
    ws = workspace(s)
    with pytest.raises(ValidationFailed) as refused:
        booking_type(s, ws, field_defs=[mentor(), FieldDef(key="code", label="Code", type="text", unique=True)])
    assert issue_codes(refused.value) == [
        ("field.type_not_allowed", ("field_defs", 0, "type")),
        ("value.invalid", ("field_defs", 1, "unique")),
    ]


def test_listed_types_must_exist(scheduler: Scheduler, s: SchedulerSession) -> None:
    with scheduler.session("globex", ALICE) as other:
        theirs = resource_type(other, "Theirs")
    with pytest.raises(ValidationFailed) as refused:
        resource_type(s, "Member", field_defs=[mentor(uuid.uuid4(), theirs.id)])
    assert issue_codes(refused.value) == [
        ("reference.not_found", ("field_defs", 0, "resource_type_ids", 0)),
        ("reference.not_found", ("field_defs", 0, "resource_type_ids", 1)),
    ]


def test_a_listed_type_deleted_since_doesnt_stop_other_changes(s: SchedulerSession) -> None:
    gone = resource_type(s, "Gone")
    member = resource_type(s, "Member", field_defs=[mentor(gone.id)])
    s.resource_types.delete(gone.id)
    renamed = s.resource_types.update(member.id, ResourceTypePatch(name="Members", field_defs=[mentor(gone.id)]))
    assert renamed.name == "Members"


def test_a_field_holding_values_doesnt_become_a_reference(s: SchedulerSession) -> None:
    member = resource_type(s, "Member", field_defs=[FieldDef(key="mentor", label="Mentor", type="text")])
    resource(s, "Ann", type_=member, fields={"mentor": "Lea"})
    with pytest.raises(ValidationFailed) as refused:
        s.resource_types.update(member.id, ResourceTypePatch(field_defs=[mentor()]))
    assert issue_codes(refused.value) == [("field.shape_change", ("field_defs", 0, "type"))]


def test_definitions_without_the_new_keys_are_stored_as_before(db: Database, s: SchedulerSession) -> None:
    member = resource_type(s, "Member", field_defs=[FieldDef(key="code", label="Code", type="text")])
    with db.session("acme") as raw:
        stored = raw.scalars(select(ResourceType.field_defs).where(ResourceType.id == member.id)).one()
    assert stored == [{"key": "code", "label": "Code", "type": "text", "required": False, "private": False}]
