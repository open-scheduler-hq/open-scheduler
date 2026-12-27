"""Records shared by the tenant (M4 spec §13.2): a template's calendar, resource type or resource with an `id` or an
`external_id` that names one of the tenant's records uses that record as it is; without a match it's made with a new
id. Matching reads with the tenant filter, so another tenant's records are never found, used or shown."""

import copy
import uuid
from typing import Any

import pytest
from sqlalchemy import func, select

from open_scheduler.errors import ValidationFailed
from open_scheduler.hooks import User
from open_scheduler.schemas import CalendarIn, ResourceIn, ResourceTypeIn, TemplateAppliedOut, TemplateApplyIn
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event

TEAM: dict[str, Any] = {
    "format": 1,
    "name": "Team",
    "workspace": {"name": "Team"},
    "calendars": [
        {"ref": "hours", "name": "Office hours", "time_zone": "Europe/Berlin", "external_id": "office-hours"}
    ],
    "resource_types": [{"ref": "person", "name": "Person", "external_id": "person", "calendar": {"$ref": "hours"}}],
    "resources": [
        {"ref": "ann", "type": {"$ref": "person"}, "name": "Ann", "external_id": "ann"},
        {"ref": "ben", "type": {"$ref": "person"}, "name": "Ben", "external_id": "ben"},
    ],
    "tree": [{"label": "Team", "children": [{"resource": {"$ref": "ann"}}, {"resource": {"$ref": "ben"}}]}],
}


def team(**changes: Any) -> dict[str, Any]:
    document = copy.deepcopy(TEAM)
    document.update(changes)
    return document


def apply(s: SchedulerSession, document: dict[str, Any]) -> TemplateAppliedOut:
    return s.templates.apply(TemplateApplyIn(template=document))


def reasons(caught: pytest.ExceptionInfo[ValidationFailed]) -> list[tuple[str, object]]:
    return [(".".join(str(p) for p in i.path), i.params.get("reason")) for i in caught.value.issues]


def logged_about(db: Database, since: int) -> set[uuid.UUID]:
    with db.session("acme") as session:
        return {e.subject_id for e in session.scalars(select(Event).where(Event.seq > since)) if e.subject_id}


def last_seq(db: Database) -> int:
    with db.session("acme") as session:
        return session.scalar(select(func.coalesce(func.max(Event.seq), 0))) or 0


def test_a_pack_with_external_ids_applied_twice_makes_one_type_and_one_set_of_people(s: SchedulerSession) -> None:
    first = apply(s, team())
    second = apply(s, team(workspace={"name": "Team 2"}))
    assert {k: second.refs[k] for k in ("hours", "person", "ann", "ben")} == {
        k: first.refs[k] for k in ("hours", "person", "ann", "ben")
    }
    assert [t.name for t in s.resource_types.list().items] == ["Person"]
    assert sorted(r.name for r in s.resources.list().items) == ["Ann", "Ben"]
    nodes = s.nodes.list(second.workspace.id)  # the matched people, in the new workspace's tree
    assert sorted(str(n.resource_id) for n in nodes if n.resource_id) == sorted(
        [str(first.refs["ann"]), str(first.refs["ben"])]
    )


def test_a_match_is_used_as_it_is_and_logs_nothing(s: SchedulerSession, db: Database) -> None:
    device = s.resource_types.create(ResourceTypeIn(name="Device", capacity_unit="units", external_id="dev"))
    since = last_seq(db)
    by_id = {"ref": "device", "id": str(device.id), "name": "Not this name", "capacity_unit": "seats"}
    by_external = {"ref": "other", "external_id": "dev", "name": {"en": "Ignored"}, "default_capacity": -5}
    both = {"ref": "both", "id": str(device.id), "external_id": "dev", "name": "Ignored"}
    applied = apply(s, team(resource_types=[by_id, by_external, both], calendars=[], resources=[], tree=[]))
    assert applied.refs["device"] == applied.refs["other"] == applied.refs["both"] == device.id
    assert s.resource_types.get(device.id) == device
    assert device.id not in logged_about(db, since)


def test_an_id_and_an_external_id_that_match_different_records_conflict(s: SchedulerSession) -> None:
    one = s.resource_types.create(ResourceTypeIn(name="One", external_id="one"))
    s.resource_types.create(ResourceTypeIn(name="Two", external_id="two"))
    item = {"ref": "person", "id": str(one.id), "external_id": "two", "name": "Person"}
    with pytest.raises(ValidationFailed) as caught:
        apply(s, team(resource_types=[item]))
    assert reasons(caught) == [("template.resource_types.0", "match_conflict")]


@pytest.mark.parametrize("given", ["nope", 7, "5f0c0d7e-1111-4222-8333"])
def test_an_id_that_isnt_a_uuid_is_refused_at_its_place(s: SchedulerSession, given: object) -> None:
    calendars = [{"ref": "hours", "id": given, "name": "Office hours"}]
    with pytest.raises(ValidationFailed) as caught:
        apply(s, team(calendars=calendars))
    assert reasons(caught) == [("template.calendars.0.id", "uuid_parsing")]


def test_another_tenants_records_are_never_found_used_or_shown(db: Database) -> None:
    scheduler = Scheduler(db, load_entry_points=False)
    with scheduler.session("globex", User(id="gus")) as gus:
        secret = gus.resource_types.create(ResourceTypeIn(name="Globex secret type", external_id="person"))
        hours = gus.calendars.create(
            CalendarIn(name="Globex secret hours", time_zone="UTC", external_id="office-hours")
        )
        ann = gus.resources.create(ResourceIn(resource_type_id=secret.id, name="Globex secret Ann", external_id="ann"))
    resources = copy.deepcopy(TEAM["resources"])
    resources[0]["id"] = str(ann.id)
    types = [{**TEAM["resource_types"][0], "id": str(secret.id)}]
    calendars = [{**TEAM["calendars"][0], "id": str(hours.id)}]
    with scheduler.session("acme", User(id="alice")) as alice:
        applied = apply(alice, team(resources=resources, resource_types=types, calendars=calendars))
        assert {applied.refs["person"], applied.refs["hours"], applied.refs["ann"]}.isdisjoint(
            {secret.id, hours.id, ann.id}
        )
        assert "Globex secret" not in applied.model_dump_json()
        assert [t.external_id for t in alice.resource_types.list().items] == ["person"]  # acme's own, made
    with scheduler.session("globex", User(id="gus")) as gus:
        assert gus.resource_types.get(secret.id) == secret
        assert gus.resources.get(ann.id) == ann
        assert [t.id for t in gus.resource_types.list().items] == [secret.id]


def test_a_resource_matched_with_another_type_is_refused(s: SchedulerSession) -> None:
    person = s.resource_types.create(ResourceTypeIn(name="Person"))
    ann = s.resources.create(ResourceIn(resource_type_id=person.id, name="Ann"))
    device = {"ref": "device", "name": "Device"}
    resources = [{"ref": "ann", "id": str(ann.id), "type": {"$ref": "device"}, "name": "Ann"}]
    with pytest.raises(ValidationFailed) as caught:
        apply(s, team(calendars=[], resource_types=[device], resources=resources, tree=[]))
    assert reasons(caught) == [("template.resources.0.type", "matched_type_differs")]
    assert caught.value.issues[0].params["name"] == "Ann"  # a person finds it by its name
    same = [{"ref": "ann", "id": str(ann.id), "type": {"$ref": "person"}, "name": "Ann"}]
    types = [{"ref": "person", "id": str(person.id), "name": "Person"}]
    applied = apply(s, team(calendars=[], resource_types=types, resources=same, tree=[]))
    assert applied.refs["ann"] == ann.id


def test_a_calendar_matched_by_id_is_a_new_types_calendar(s: SchedulerSession) -> None:
    hours = s.calendars.create(CalendarIn(name="Hours", time_zone="Europe/Berlin"))
    calendars = [{"ref": "hours", "id": str(hours.id), "name": "Anything"}]
    types = [{"ref": "room", "name": "Room", "calendar": {"$ref": "hours"}}]
    applied = apply(s, team(calendars=calendars, resource_types=types, resources=[], tree=[]))
    assert applied.refs["hours"] == hours.id
    assert s.resource_types.get(applied.refs["room"]).calendar_id == hours.id
    assert s.calendars.get(hours.id) == hours


def test_a_shared_calendar_kept_with_another_zone_or_holidays_warns(s: SchedulerSession) -> None:
    """Deferred finding 365: a second template's country, region or zone stayed inert once the first one's calendar
    existed, with no word. The calendar is still used as it is; the answer says so, at the calendar's place."""
    germany = [{"country": "DE"}]
    first = {"ref": "hours", "name": "Hours", "time_zone": "Europe/Berlin", "external_id": "hours", "holidays": germany}
    apply(s, team(calendars=[first], resource_types=[], resources=[], tree=[]))
    same = apply(s, team(workspace={"name": "Again"}, calendars=[first], resource_types=[], resources=[], tree=[]))
    assert same.warnings == []
    for changed in ({"holidays": [{"country": "AT"}]}, {"time_zone": "Europe/Vienna"}):
        other = {**first, **changed}
        applied = apply(
            s, team(workspace={"name": "Other"}, calendars=[other], resource_types=[], resources=[], tree=[])
        )
        assert [(w.path, w.code, w.params, w.left_out) for w in applied.warnings] == [
            (["template", "calendars", 0], "template.shared_kept", {"name": "Hours"}, False)
        ]
        assert applied.refs["hours"] == same.refs["hours"]
    assert [h.country for h in s.calendars.get(same.refs["hours"]).holidays] == ["DE"]
