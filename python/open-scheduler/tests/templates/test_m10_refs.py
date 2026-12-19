"""The references M10 adds to the template format (M10 spec §3.4–3.7, §13.1): a booking type's `resource_types`, a
rule's `resources`, a `resource` field definition's `resource_types`, and a resource field's value as a `$ref`."""

import copy
import uuid
from typing import Any

import pytest

from open_scheduler.hooks import User
from open_scheduler.schemas import BookingTypePatch, ResourceIn, ResourcePatch, ResourceTypeIn, TemplateApplyIn
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database
from open_scheduler.templates import FORMAT, check_document

CLUB: dict[str, Any] = {
    "format": FORMAT,
    "name": "Club",
    "parameters": [],
    "workspace": {"name": "Club"},
    "resource_types": [
        {
            "ref": "member",
            "name": "Member",
            "field_defs": [
                {"key": "lead", "label": "Lead", "type": "resource", "resource_types": [{"$ref": "member"}]},
            ],
        },
        {"ref": "court", "name": "Court"},
    ],
    "resources": [
        {"ref": "ann", "type": {"$ref": "member"}, "name": "Ann", "fields": {"lead": {"$ref": "lea"}}},  # forwards
        {"ref": "lea", "type": {"$ref": "member"}, "name": "Lea", "fields": {"lead": {"$ref": "lea"}}},  # itself
        {"ref": "centre", "type": {"$ref": "court"}, "name": "Centre"},
    ],
    "tree": [{"resource": {"$ref": "ann"}}, {"resource": {"$ref": "lea"}}, {"resource": {"$ref": "centre"}}],
    "booking_types": [
        {
            "ref": "shift",
            "name": "Shift",
            "resource_types": [{"$ref": "member"}],
            "rules": [
                {"kind": "duration", "max": "PT8H"},
                {"kind": "duration", "max": "PT4H", "resources": [{"$ref": "ann"}]},
            ],
        }
    ],
}
TENANTS = iter(range(1000))


def session(db: Database) -> SchedulerSession:
    return Scheduler(db, load_entry_points=False).session(f"t{next(TENANTS)}", User(id="alice")).__enter__()


def made(s: SchedulerSession, document: dict[str, Any]) -> dict[str, uuid.UUID]:
    return dict(s.templates.apply(TemplateApplyIn(template=document)).refs)


def shape(s: SchedulerSession, refs: dict[str, uuid.UUID]) -> dict[str, Any]:
    """What the club's records hold, with ids as the refs they were made from."""
    name = {id: ref for ref, id in refs.items()}
    member = s.resource_types.get(refs["member"])
    [lead] = member.field_defs
    shift = s.booking_types.get(refs["shift"])
    return {
        "lead_types": [name[id] for id in lead.resource_type_ids or []],
        "leads": {ref: name.get(uuid.UUID(str(s.resources.get(refs[ref]).fields["lead"]))) for ref in ("ann", "lea")},
        "shift_types": [name[id] for id in shift.resource_type_ids],
        "rule_resources": [[name[id] for id in rule.resource_ids] for rule in shift.rules],
    }


EXPECTED = {
    "lead_types": ["member"],
    "leads": {"ann": "lea", "lea": "lea"},
    "shift_types": ["member"],
    "rule_resources": [[], ["ann"]],
}


def test_applying_makes_every_reference(db: Database) -> None:
    s = session(db)
    assert shape(s, made(s, CLUB)) == EXPECTED


def test_an_export_with_resources_applied_elsewhere_holds_the_same(db: Database) -> None:
    s = session(db)
    workspace = s.templates.apply(TemplateApplyIn(template=CLUB)).workspace.id
    exported = s.templates.export(workspace, resources=True)
    other = session(db)
    applied = other.templates.apply(TemplateApplyIn(template=exported))
    refs = dict(applied.refs)
    assert shape(other, refs) == EXPECTED
    [shift] = exported["booking_types"]
    assert shift["resource_types"] == [{"$ref": "member"}]
    assert [rule.get("resources") for rule in shift["rules"]] == [None, [{"$ref": "ann"}]]


def test_an_export_without_resources_drops_the_rules_naming_them(db: Database) -> None:
    s = session(db)
    workspace = s.templates.apply(TemplateApplyIn(template=CLUB)).workspace.id
    exported = s.templates.export(workspace, resources=False)
    [shift] = exported["booking_types"]
    assert shift["resource_types"] == [{"$ref": "member"}]  # the types are exported, so what it books stays
    assert shift["rules"] == [{"kind": "duration", "max": "PT8H"}]
    assert exported["resource_types"][0]["field_defs"][0]["resource_types"] == [{"$ref": "member"}]


def test_a_resource_reference_to_a_resource_not_exported_is_left_out(db: Database) -> None:
    s = session(db)
    workspace = s.templates.apply(TemplateApplyIn(template=CLUB)).workspace.id
    # Ann's lead becomes a resource of the tenant that isn't in this workspace's tree
    member = next(t for t in s.resource_types.list().items if t.name == "Member")
    stranger = s.resources.create(ResourceIn(resource_type_id=member.id, name="Stranger"))
    ann = next(r for r in s.resources.list().items if r.name == "Ann")
    s.resources.update(ann.id, ResourcePatch(fields={"lead": str(stranger.id)}))
    exported = s.templates.export(workspace, resources=True)
    by_name = {r["name"]: r for r in exported["resources"]}
    assert "lead" not in by_name["Ann"].get("fields", {})
    assert by_name["Lea"]["fields"] == {"lead": {"$ref": "lea"}}


@pytest.mark.parametrize(
    ("place", "expected"),
    [
        (("resource_types", 0, "field_defs", 0, "resource_types", 0), "resource_type"),
        (("booking_types", 0, "resource_types", 0), "resource_type"),
        (("booking_types", 0, "rules", 1, "resources", 0), "resource"),
        (("resources", 0, "fields", "lead"), "resource"),
    ],
)
def test_a_ref_of_the_wrong_kind_is_refused(place: tuple[str | int, ...], expected: str) -> None:
    document = copy.deepcopy(CLUB)
    target: Any = document
    for part in place[:-1]:
        target = target[part]
    target[place[-1]] = {"$ref": "shift"}  # a booking type
    [issue] = check_document(document)
    assert (issue.path, issue.params) == (("template", *place), {"reason": "ref_kind", "expected": expected})


HOME: dict[str, Any] = {
    "format": FORMAT,
    "name": "Home courts",
    "parameters": [],
    "workspace": {"name": "Home courts"},
    "resource_types": [
        {"ref": "court", "name": "Court"},
        {
            "ref": "member",
            "name": "Member",
            "field_defs": [
                {
                    "key": "home",
                    "label": "Home court",
                    "type": "resource",
                    "required": True,
                    "resource_types": [{"$ref": "court"}],
                },
            ],
        },
    ],
    "resources": [
        {"ref": "centre", "type": {"$ref": "court"}, "name": "Centre"},
        {"ref": "ann", "type": {"$ref": "member"}, "name": "Ann", "fields": {"home": {"$ref": "centre"}}},
    ],
    "tree": [{"resource": {"$ref": "ann"}}, {"resource": {"$ref": "centre"}}],  # the member first
}


def test_a_required_reference_to_an_earlier_resource_applies(db: Database) -> None:
    s = session(db)
    refs = made(s, HOME)
    assert s.resources.get(refs["ann"]).fields["home"] == str(refs["centre"])


def test_an_export_lists_a_referenced_resource_before_what_names_it(db: Database) -> None:
    s = session(db)
    workspace = s.templates.apply(TemplateApplyIn(template=HOME)).workspace.id
    exported = s.templates.export(workspace, resources=True)
    assert [r["name"] for r in exported["resources"]] == ["Centre", "Ann"]
    other = session(db)
    refs = made(other, exported)
    ann = next(r for r in other.resources.list().items if r.name == "Ann")
    assert ann.fields["home"] == str(next(id for ref, id in refs.items() if ref.startswith("centre")))


def test_an_export_keeps_the_listed_types_it_holds(db: Database) -> None:
    s = session(db)
    refs = made(s, CLUB)
    elsewhere = s.resource_types.create(ResourceTypeIn(name="Elsewhere"))  # in no tree: not exported
    listed = [refs["member"], elsewhere.id]
    s.booking_types.update(refs["shift"], BookingTypePatch(resource_type_ids=listed))
    workspace = s.booking_types.get(refs["shift"]).workspace_id
    [shift] = s.templates.export(workspace, resources=True)["booking_types"]
    assert shift["resource_types"] == [{"$ref": "member"}]
