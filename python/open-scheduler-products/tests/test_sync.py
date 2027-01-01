"""Keeping People in step (M10 spec §4.1–§4.3): each person's own calendar under their location's, `active_until`
from Left, a place in every People workspace under their team's group; edits through the core API caught by the
plugin's handler; the nightly check repairing what drifted and recording it."""

import uuid
from collections.abc import Iterator
from datetime import UTC, date, datetime
from typing import Any

import pytest
from sqlalchemy import select, update

from open_scheduler.hooks import User
from open_scheduler.plugins import queue
from open_scheduler.storage import Database
from open_scheduler.storage.models import Resource
from open_scheduler_products.directory import Basics, ensure_directory
from open_scheduler_products.models import LocationRow, PeopleCheckRow, TeamNodeRow
from open_scheduler_products.plugin import plugin

from .helpers import OWNER
from .people_helpers import BERLIN, LOCATIONS, PEOPLE, Place, place_at

VIENNA: dict[str, Any] = {"name": "Vienna", "country": "AT", "time_zone": "Europe/Vienna"}


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db) as made:
        made.directory()
        yield made


def kind(place: Place) -> Any:
    return place.call("GET", "/resource-types", status=200, params={"external_id": "products.person"})["items"][0]


def add(place: Place, name: str, **fields: Any) -> Any:
    """A person added through the core API, then the handler run."""
    body = {"resource_type_id": kind(place)["id"], "name": name, "fields": fields}
    made = place.call("POST", "/resources", body, status=201)
    place.run_jobs()
    return place.call("GET", f"/resources/{made['id']}", status=200)


def change(place: Place, person: Any, **fields: Any) -> Any:
    current = place.call("GET", f"/resources/{person['id']}", status=200)
    body = {"fields": {**current["fields"], **fields}}
    place.call("PATCH", f"/resources/{person['id']}", body, status=200)
    place.run_jobs()
    return place.call("GET", f"/resources/{person['id']}", status=200)


def set_options(place: Place, key: str, options: list[dict[str, str]]) -> None:
    found = kind(place)
    defs = [{**d, "options": options} if d["key"] == key else d for d in found["field_defs"]]
    place.call("PATCH", f"/resource-types/{found['id']}", {"field_defs": defs}, status=200)
    place.run_jobs()


def staff(place: Place) -> str:
    """The People workspace's id, the product activated."""
    return str(place.activate().workspace.id)


def tree(place: Place, workspace_id: str) -> dict[str | None, list[str]]:
    """Group label (None: the root) → the names of the people directly in it, sorted."""
    with place.session() as session:
        nodes = session.nodes.list(uuid.UUID(workspace_id))
        names = {r.id: r.name for r in session.resources.list(limit=500).items}
    labels = {n.id: n.label for n in nodes if n.resource_id is None}
    found: dict[str | None, list[str]] = {label: [] for label in labels.values()}
    found[None] = []
    for node in nodes:
        if node.resource_id is not None:
            found[labels[node.parent_id] if node.parent_id else None].append(names[node.resource_id])
    return {label: sorted(people) for label, people in found.items()}


def own_calendar(place: Place, person: Any) -> Any:
    return place.call("GET", f"/calendars/{person['calendar_id']}", status=200)


def first_location(place: Place) -> Any:
    return place.call("GET", LOCATIONS, status=200)["items"][0]


def test_a_person_gets_their_own_calendar_under_the_first_location(place: Place) -> None:
    zoe = add(place, "Zoe")
    main = first_location(place)
    assert zoe["fields"]["location"] == main["id"]
    calendar = own_calendar(place, zoe)
    assert (calendar["parent_id"], calendar["weeks"], calendar["time_zone"]) == (main["id"], [], None)
    assert calendar["external_id"] == f"products.person_calendar.{zoe['id']}"


def test_a_person_lands_in_each_people_workspace_under_their_team(place: Place) -> None:
    set_options(place, "team", [{"value": "support", "label": "Support"}])
    workspace = staff(place)
    add(place, "Zoe", team="support")
    found = tree(place, workspace)
    assert found["Support"] == ["Zoe"]
    assert found["Engineering"] == [
        "Anna Schmidt",
        "Ben Okafor",
        "David Kim",
    ]  # the template's, adopted; Chiara's team is Design
    assert found["Design"] == ["Chiara Rossi", "Hannah Müller"]


def test_a_team_change_moves_them_and_drops_the_empty_group(place: Place) -> None:
    set_options(place, "team", [{"value": "support", "label": "Support"}])
    workspace = staff(place)
    zoe = add(place, "Zoe", team="support")
    change(place, zoe, team="design")
    found = tree(place, workspace)
    assert "Support" not in found
    assert "Zoe" in found["Design"]
    with place.session() as session, session.read() as s:
        assert "support" not in set(s.scalars(select(TeamNodeRow.team)))


def test_a_renamed_team_renames_its_group(place: Place) -> None:
    workspace = staff(place)
    options = next(d for d in kind(place)["field_defs"] if d["key"] == "team")["options"]
    set_options(place, "team", [{**o, "label": "UX"} if o["value"] == "design" else o for o in options])
    found = tree(place, workspace)
    assert "Design" not in found
    assert found["UX"] == ["Chiara Rossi", "Hannah Müller"]


def test_a_template_group_with_the_teams_label_is_adopted(place: Place) -> None:
    workspace = staff(place)
    found = tree(place, workspace)
    assert list(found).count("Engineering") == 1
    with place.session() as session, session.read() as s:
        teams = {row.team for row in s.scalars(select(TeamNodeRow))}
    assert teams == {"engineering", "design", "sales"}


def test_open_roles_stay_where_they_are(place: Place) -> None:
    workspace = staff(place)
    assert tree(place, workspace)["Open roles"] == ["Open role: Designer", "Open role: Developer"]


def test_a_person_without_a_team_goes_to_the_root_and_leaves_a_team_group(place: Place) -> None:
    workspace = staff(place)
    zoe = add(place, "Zoe")
    assert "Zoe" in tree(place, workspace)[None]
    zoe = change(place, zoe, team="sales")
    assert "Zoe" in tree(place, workspace)["Sales"]
    change(place, zoe, team=None)
    assert "Zoe" in tree(place, workspace)[None]


def test_a_left_date_becomes_active_until(place: Place) -> None:
    zoe = change(place, add(place, "Zoe"), left="2027-03-31")
    assert zoe["active_until"] == "2027-03-31"
    zoe = change(place, zoe, left=None)
    assert zoe["active_until"] is None


def test_a_move_changes_the_calendar_parent(place: Place) -> None:
    vienna = place.call("POST", LOCATIONS, VIENNA, status=201)
    zoe = change(place, add(place, "Zoe"), location=vienna["id"])
    assert own_calendar(place, zoe)["parent_id"] == vienna["id"]


def test_a_change_of_the_locations_week_reaches_its_people(place: Place) -> None:
    workspace = staff(place)
    zoe = add(place, "Zoe")

    def first_free() -> datetime:
        with place.session() as session:
            found = session.availability.free(
                uuid.UUID(workspace),
                [uuid.UUID(zoe["id"])],
                start=datetime(2027, 1, 4, tzinfo=UTC),
                end=datetime(2027, 1, 5, tzinfo=UTC),
                length="PT1H",
                step="PT1H",
            )
        return found.slots[0].start.astimezone(UTC)

    assert first_free() == datetime(2027, 1, 4, 8, tzinfo=UTC)  # 09:00 in Berlin
    early = [{"days": {d: [{"start": "07:00", "end": "15:00"}] for d in ("mon", "tue", "wed", "thu", "fri")}}]
    place.call("PATCH", f"{LOCATIONS}/{first_location(place)['id']}", {"weeks": early}, status=200)
    assert first_free() == datetime(2027, 1, 4, 6, tzinfo=UTC)


def test_an_edit_through_the_core_api_is_caught_by_the_handler(place: Place) -> None:
    zoe = add(place, "Zoe")
    other = place.call("POST", "/calendars", {"name": "Other", "time_zone": "UTC"}, status=201)
    place.call("PATCH", f"/resources/{zoe['id']}", {"calendar_id": other["id"]}, status=200)
    place.run_jobs()
    assert place.call("GET", f"/resources/{zoe['id']}", status=200)["calendar_id"] == zoe["calendar_id"]


def test_people_who_exist_before_the_product_are_placed(place: Place) -> None:
    set_options(place, "team", [{"value": "sales", "label": "Sales"}])
    add(place, "Zoe", team="sales")
    add(place, "Yan")
    workspace = staff(place)
    found = tree(place, workspace)
    assert "Zoe" in found["Sales"]
    assert "Yan" in found[None]


def test_deleting_a_person_deletes_their_calendar(place: Place) -> None:
    zoe = add(place, "Zoe")
    place.call("DELETE", f"/resources/{zoe['id']}", status=204)
    place.run_jobs()
    place.call("GET", f"/calendars/{zoe['calendar_id']}", status=404)


def run_check(place: Place, tenant: str = "acme") -> None:
    with place.scheduler.session(tenant, User(id=OWNER)) as session, session.write() as s:
        queue(s, "products.people_check", {})
    place.run_jobs()


def test_the_nightly_check_repairs_and_records(place: Place) -> None:
    found = kind(place)
    without_left = [d for d in found["field_defs"] if d["key"] != "left"]
    place.drift_fields(found["id"], without_left)
    spare = place.call("POST", LOCATIONS, VIENNA, status=201)
    place.call("DELETE", f"/calendars/{spare['id']}", status=204)
    zoe = add(place, "Zoe")
    with place.session() as session, session.write() as s:  # drifted with no event, as an older version might leave it
        s.execute(update(Resource).where(Resource.id == uuid.UUID(zoe["id"])).values(active_until=date(2030, 1, 1)))
    assert place.call("GET", f"{PEOPLE}/check", status=200)["repaired"] == []  # ensure's first check
    run_check(place)
    assert [d["key"] for d in kind(place)["field_defs"]][-1] == "left"
    with place.session() as session, session.read() as s:
        assert str(spare["id"]) not in {str(r.calendar_id) for r in s.scalars(select(LocationRow))}
    report = place.call("GET", f"{PEOPLE}/check", status=200)
    assert report["ran_at"] is not None
    codes = {(r["code"], r.get("resource_id")) for r in report["repaired"]}
    assert ("products.field_restored", None) in codes
    assert ("products.location_dropped", None) in codes
    assert ("products.active_until", zoe["id"]) in codes
    assert place.call("GET", f"/resources/{zoe['id']}", status=200)["active_until"] is None


def test_only_people_managers_read_the_check(place: Place) -> None:
    place.call("GET", f"{PEOPLE}/check", status=403, user="member")
    place.grant("hr", "products.people_manage")
    place.call("GET", f"{PEOPLE}/check", status=200, user="hr")


def test_the_check_does_nothing_without_a_directory(place: Place, db: Database) -> None:
    run_check(place, "globex")
    with place.scheduler.session("globex", User(id=OWNER)) as session, session.read() as s:
        assert list(s.scalars(select(PeopleCheckRow))) == []
    [schedule] = [s for s in plugin.schedules() if s.name == "products.people_check"]
    assert schedule.every == "P1D"
    assert schedule.tenants is not None and schedule.tenants(db.engine) == ["acme"]


def test_an_anonymize_through_the_core_api_makes_former_staff(place: Place) -> None:
    zoe = change(place, add(place, "Zoe"), left="2027-02-01")
    place.call("POST", f"/resources/{zoe['id']}/anonymize", status=200)
    place.run_jobs()
    found = place.call("GET", f"{PEOPLE}/{zoe['id']}", status=200)
    assert (found["former"], found["active_until"]) == (True, "2027-02-01")
    assert zoe["id"] not in {p["id"] for p in place.call("GET", PEOPLE, status=200)["items"]}


@pytest.mark.parametrize(
    ("basics", "now", "today"),
    [
        (BERLIN, datetime(2027, 3, 10, 23, 30, tzinfo=UTC), "2027-03-11"),
        (
            Basics(country="US", region=None, time_zone="America/Los_Angeles"),
            datetime(2027, 3, 10, 2, tzinfo=UTC),
            "2027-03-09",
        ),
    ],
)
def test_former_staff_end_on_the_first_locations_day(db: Database, basics: Basics, now: datetime, today: str) -> None:
    """Not on UTC's, which is another one then."""
    with place_at(db, now) as place:
        with place.session() as session:
            ensure_directory(session, basics)
        place.run_jobs()
        zoe = add(place, "Zoe")
        place.call("POST", f"/resources/{zoe['id']}/anonymize", status=200)
        place.run_jobs()
        found = place.call("GET", f"{PEOPLE}/{zoe['id']}", status=200)
        assert (found["former"], found["active_until"]) == (True, today)


def test_placing_some_people_reads_only_them(place: Place, monkeypatch: pytest.MonkeyPatch) -> None:
    from open_scheduler_products import sync

    staff(place)
    zoe = add(place, "Zoe")

    def everyone(*args: Any) -> Any:
        raise AssertionError("read everyone to place one")

    monkeypatch.setattr(sync, "people", everyone)
    with place.scheduler.session("acme", User(id=OWNER), plugin="products") as session, session.write():
        session.authorize("products.people_write")
        with session.as_plugin():
            sync.sync_trees(session, [uuid.UUID(zoe["id"])])
