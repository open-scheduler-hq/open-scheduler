"""The Leave product (M10 spec §5): its template, without sample data, and its declaration."""

import json
from collections.abc import Iterator
from decimal import Decimal
from typing import Any

import pytest

from open_scheduler.errors import ValidationFailed
from open_scheduler.storage import Database
from open_scheduler_products.leave import LEAVE_PRODUCT_TEMPLATE, product_template
from open_scheduler_products.plugin import HERE

from .helpers import OWNER, apply, call, client_at
from .leave_helpers import BASICS, activate_leave, linked, role_id, types_of
from .people_helpers import LOCATIONS, PEOPLE, Place, place_at
from .test_sync import tree

LEAVE = json.loads((HERE / "leave.json").read_text(encoding="utf-8"))


def _types(client: Any, workspace: str) -> dict[str, Any]:
    found = call(client, "GET", "/booking-types", status=200, params={"workspace_id": workspace})
    return {t["name"]: t for t in found["items"]}


def test_the_product_template_has_no_people_tree_bookings_assignments_or_blocked_periods() -> None:
    made = product_template(LEAVE)
    for section in ("resources", "tree", "bookings", "assignments", "blocked_periods"):
        assert section not in made
    assert made["name"] == {"en": "Leave", "de": "Urlaub"}
    assert made["workspace"]["name"] == {"en": "Leave", "de": "Urlaub"}
    assert "resources" in LEAVE  # the full template is untouched


def test_the_product_template_brings_no_sample_teams(db: Database) -> None:
    with client_at(db) as client:
        apply(client, LEAVE_PRODUCT_TEMPLATE, samples=False)
        (person,) = call(client, "GET", "/resource-types", status=200, params={"external_id": "products.person"})[
            "items"
        ]
        options = {d["key"]: d.get("options") or [] for d in person["field_defs"]}
        assert options["team"] == options["job_role"] == options["skills"] == []


def test_leave_types_are_of_the_kind_leave_and_book_only_people(db: Database) -> None:
    with client_at(db) as client:
        made = apply(client, LEAVE_PRODUCT_TEMPLATE, samples=False)
        (person,) = call(client, "GET", "/resource-types", status=200, params={"external_id": "products.person"})[
            "items"
        ]
        types = _types(client, made["workspace"]["id"])
        assert set(types) == {"Vacation", "Sick leave", "Unpaid leave", "Training"}
        for found in types.values():
            assert found["kind"] == "leave"
            assert found["resource_type_ids"] == [person["id"]]
        assert types["Vacation"]["external_id"] == "products.leave.vacation"


def test_unpaid_leave_asks_the_manager_then_hr(db: Database) -> None:
    with client_at(db) as client:
        made = apply(client, LEAVE_PRODUCT_TEMPLATE, samples=False)
        types = _types(client, made["workspace"]["id"])
        for name in ("Vacation", "Unpaid leave", "Training"):
            assert [s["key"] for s in types[name]["approval_stages"]] == ["manager", "hr"], name
        assert types["Sick leave"]["approval_stages"] == []


def test_the_leave_year_starts_in_the_month_given(db: Database) -> None:
    with client_at(db) as client:
        made = apply(client, LEAVE_PRODUCT_TEMPLATE, samples=False, parameters={"year_start_month": 4})
        (quota,) = call(client, "GET", "/quotas", status=200, params={"workspace_id": made["workspace"]["id"]})["items"]
        assert quota["year_start_month"] == 4
        assert quota["external_id"] == "products.leave.vacation_days"


def test_the_full_template_can_be_applied_twice(db: Database) -> None:
    with client_at(db) as client:
        apply(client, "vacation", samples=False)
        apply(client, "vacation", samples=False)


# --- the declaration (through `products()` and the public API, spec §12) ------------------------------------------


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db) as found:
        yield found


def test_activating_leave_makes_its_workspace_roles_and_four_types(place: Place) -> None:
    made = activate_leave(place)
    assert made.workspace.product == "products.leave" and made.workspace.name == "Leave"
    types = types_of(place, str(made.workspace.id))
    assert {n for n, t in types.items() if not t["archived"]} == {"Vacation", "Sick leave", "Unpaid leave", "Training"}
    for role in ("employee", "hr", "hr:organization"):
        assert role_id(place, f"product:products.leave:{role}")


def test_the_wizard_defaults_follow_the_country(place: Place) -> None:
    with place.session() as session:
        wizard = session.products.wizard("products.leave", {"country": "AT"})
    assert {q.key: q.default for q in wizard}["days"] == 25
    made = activate_leave(place, country="AT", region=None)
    (quota,) = place.call("GET", "/quotas", status=200, params={"workspace_id": str(made.workspace.id)})["items"]
    assert Decimal(str(quota["allowance"])) == 25 and quota["carry_over"]["max"] is None


def test_an_unknown_country_gets_the_generic_preset(place: Place) -> None:
    with place.session() as session:
        wizard = session.products.wizard("products.leave", {"country": "NO"})
    assert {q.key: q.default for q in wizard}["days"] == 20


def test_unticked_types_are_archived_and_new_names_added(place: Place) -> None:
    made = activate_leave(place, {"leave_types": ["Vacation", "Parental leave"]})
    types = types_of(place, str(made.workspace.id))
    assert {n for n, t in types.items() if t["archived"]} == {"Sick leave", "Unpaid leave", "Training"}
    assert not types["Parental leave"]["archived"] and types["Parental leave"]["kind"] == "leave"


def test_a_new_leave_type_joins_the_overlap_and_max_away_rules(place: Place) -> None:
    made = activate_leave(place, {"leave_types": ["Vacation", "Sick leave", "Unpaid leave", "Training", "Parental"]})
    types = types_of(place, str(made.workspace.id))
    added = types["Parental"]["id"]
    vacation = {r["kind"]: r for r in types["Vacation"]["rules"]}
    assert added in vacation["overlap"]["booking_type_ids"] and added in vacation["concurrent"]["booking_type_ids"]
    assert added not in {i for r in types["Sick leave"]["rules"] for i in r.get("booking_type_ids", [])}


def test_a_renamed_preset_keeps_its_rules(place: Place) -> None:
    made = activate_leave(place, {"leave_types": ["Annual leave", "Sick leave", "Unpaid leave", "Training"]})
    types = types_of(place, str(made.workspace.id))
    assert types["Annual leave"]["external_id"] == "products.leave.vacation" and not types["Annual leave"]["archived"]
    (quota,) = place.call("GET", "/quotas", status=200, params={"workspace_id": str(made.workspace.id)})["items"]
    assert quota["booking_type_ids"] == [types["Annual leave"]["id"]]


def test_a_german_organization_keeps_its_presets(place: Place) -> None:
    place.hooks.tenant_locale = lambda tenant_id: "de"  # type: ignore[attr-defined]  # the app's TenantLocale
    made = activate_leave(place, language="de")
    types = types_of(place, str(made.workspace.id))
    assert {n for n, t in types.items() if not t["archived"]} == {"Urlaub", "Krankheit", "Unbezahlter Urlaub",
                                                                 "Weiterbildung"}  # fmt: skip
    assert made.workspace.name == "Urlaub"


def test_a_negative_or_fractional_allowance_is_refused_at_its_answer(place: Place) -> None:
    for days in (-1, 2.5):
        with place.session() as session, pytest.raises(ValidationFailed) as refused:
            session.products.activate("products.leave", {"days": days}, parameters=BASICS)
        assert [i.path for i in refused.value.issues] == [("answers", "days")]


def test_part_time_days_follow_the_first_locations_week(place: Place) -> None:
    place.directory()
    (location,) = place.call("GET", LOCATIONS, status=200)["items"]
    four = [{"days": {d: [{"start": "08:00", "end": "18:00"}] for d in ("mon", "tue", "wed", "thu")}}]
    place.call("PATCH", f"{LOCATIONS}/{location['id']}", {"weeks": four}, status=200)
    made = activate_leave(place)
    (quota,) = place.call("GET", "/quotas", status=200, params={"workspace_id": str(made.workspace.id)})["items"]
    assert quota["pro_rate"]["part_time_days"] == 4


def test_every_member_is_an_employee_and_hr_holds_the_organization_permissions(place: Place) -> None:
    made = activate_leave(place)
    assignments = place.call("GET", "/role-assignments", status=200, params={"workspace_id": str(made.workspace.id)})
    employee = role_id(place, "product:products.leave:employee")
    assert any(a["role_id"] == employee and a["principal"]["kind"] == "everyone" for a in assignments["items"])
    hr = place.call("GET", f"/roles/{role_id(place, 'product:products.leave:hr:organization')}", status=200)
    assert set(hr["permissions"]) == {"products.people_manage", "products.location_manage", "products.people_invite",
                                      "products.directory_search"}  # fmt: skip


def test_an_invited_employee_gets_the_employee_role(place: Place) -> None:
    made = activate_leave(place)
    assert place.scheduler.give_default_roles("acme", "u-cara", "invited", actor="olivia")
    found = place.call("GET", "/role-assignments", status=200, params={"workspace_id": str(made.workspace.id)})["items"]
    employee = role_id(place, "product:products.leave:employee")
    assert any(a["role_id"] == employee and a["principal"].get("id") == "u-cara" for a in found)


def test_activating_twice_changes_nothing(place: Place) -> None:
    first = activate_leave(place)
    again = activate_leave(place)
    assert again.created is False and again.workspace.id == first.workspace.id
    assert len(types_of(place, str(first.workspace.id))) == 4


def test_activating_with_samples_places_the_sample_people(place: Place) -> None:
    with place.session() as session:
        made = session.products.activate("products.leave", {}, parameters=BASICS, samples=True)
    place.run_jobs()
    placed = tree(place, str(made.workspace.id))
    assert sum(len(names) for names in placed.values()) == 8


# --- roles allowed and refused (spec §5.1, §12) ----------------------------------------------------------------------


class Office:
    """Leave with Ben managing Anna, Cara a colleague, and `hr` holding HR in Leave's workspace."""

    def __init__(self, place: Place) -> None:
        self.place = place
        self.workspace = str(activate_leave(place).workspace.id)
        self.ben = linked(place, "Ben", "u-ben")
        self.anna = linked(place, "Anna", "u-anna", manager=self.ben["id"])
        self.cara = linked(place, "Cara", "u-cara")
        hr = {"role_id": role_id(place, "product:products.leave:hr"), "principal": {"kind": "user", "id": "hr"}}
        place.call("POST", "/role-assignments", {**hr, "workspace_id": self.workspace}, status=201)
        self.types = types_of(place, self.workspace)

    def request(self, kind: str, start: str, end: str, user: str = "u-anna") -> Any:
        body = {
            "booking_type_id": self.types[kind]["id"],
            "resources": [{"resource_id": self.anna["id"]}],
            "start": start,
            "end": end,
        }
        return self.place.call("POST", "/bookings", body, status=201, user=user)

    def approve(self, booking: Any, user: str, *, status: int = 200) -> Any:
        return self.place.call("POST", f"/bookings/{booking['id']}/approve", {}, status=status, user=user)

    def titles(self, user: str) -> list[str]:
        self.place.run_jobs()
        return [n["title"] for n in self.place.call("GET", "/notices", status=200, user=user)["items"]]


JUNE = ("2027-06-06T22:00:00Z", "2027-06-09T22:00:00Z")


def test_a_removed_persons_name_goes_from_the_leave_notices(place: Place) -> None:
    """People's Remove keeps a person with leave, anonymized (spec §3.11): the notices that named them say "someone"
    instead (not even the new name), about a request withdrawn and one still waiting."""
    office = Office(place)
    withdrawn = office.request("Vacation", *JUNE)
    place.call("POST", f"/bookings/{withdrawn['id']}/cancel", {}, status=200, user="u-anna")
    office.request("Vacation", "2027-08-01T22:00:00Z", "2027-08-03T22:00:00Z")
    assert {"Vacation for Anna withdrawn", "Anna asked for Vacation"} <= set(office.titles("u-ben"))
    assert place.call("POST", f"{PEOPLE}/{office.anna['id']}/remove", status=200)["outcome"] == "anonymized"
    told = office.titles("u-ben")
    assert {"Vacation for someone withdrawn", "Someone asked for Vacation"} <= set(told), told
    assert not [title for title in told if "Anna" in title or "Former" in title], told


def test_roles_allowed_and_refused(place: Place) -> None:
    office = Office(place)
    asked = office.request("Vacation", *JUNE)
    assert (asked["status"], asked["approval_stage"]) == ("requested", "manager")
    office.approve(asked, "u-cara", status=403)  # an employee approves nothing
    at_hr = office.approve(asked, "u-ben")
    assert (at_hr["status"], at_hr["approval_stage"]) == ("requested", "hr")
    office.approve(asked, "u-ben", status=403)  # the manager's stage only
    assert office.approve(asked, "hr")["status"] == "confirmed"
    # HR, the workspace's admins, may also approve at the manager's stage: M8's escalation, so no request waits forever
    other = office.request("Vacation", "2027-08-01T22:00:00Z", "2027-08-03T22:00:00Z")
    assert office.approve(other, "hr")["approval_stage"] == "hr"


def test_a_colleague_sees_sick_leave_as_away_and_hr_sees_it(place: Place) -> None:
    office = Office(place)
    office.request("Sick leave", "2027-07-04T22:00:00Z", "2027-07-06T22:00:00Z")
    params = {"from": "2027-07-01T00:00:00Z", "to": "2027-07-10T00:00:00Z"}
    path = f"/workspaces/{office.workspace}/timeline"
    seen = place.call("GET", path, status=200, params=params, user="u-cara")
    assert {b["label"] for b in seen["private_bookings"]} == {"Away"}
    assert [b for b in seen["bookings"] if b["booking_type_id"] == office.types["Sick leave"]["id"]] == []
    by_hr = place.call("GET", path, status=200, params=params, user="hr")
    assert [b["booking_type_id"] for b in by_hr["bookings"]] == [office.types["Sick leave"]["id"]]


def test_a_stand_in_of_the_manager_approves_the_first_stage(place: Place) -> None:
    office = Office(place)
    body = {"user_id": "u-ben", "substitute_id": "u-cara", "start": "2027-03-01", "end": "2027-12-31"}
    place.call("POST", "/approval-substitutes", body, status=201)
    asked = office.request("Vacation", *JUNE)
    assert office.approve(asked, "u-cara")["approval_stage"] == "hr"


def test_leave_notices_use_the_products_words(place: Place) -> None:
    office = Office(place)
    asked = office.request("Vacation", *JUNE)
    assert "Anna asked for Vacation" in office.titles("u-ben")
    office.approve(asked, "u-ben")
    assert "Anna asked for Vacation" in office.titles("hr")  # whose it is, not the manager who approved before
    assert "U-Ben approved the first stage of a Vacation request for Anna" in office.titles("u-anna")
    for locale, said in (("en", "Waiting for: HR"), ("de", "Wartet auf: HR")):
        notices = place.call("GET", f"/notices?locale={locale}", status=200, user="u-anna")["items"]
        (stage,) = [notice for notice in notices if notice["kind"] == "booking.stage_approved"]
        assert said in stage["lines"], (locale, stage["lines"])


def test_leave_notices_name_whose_leave_it_is(place: Place) -> None:
    """Spec §5.4: a notice that may reach someone other than the person names whose leave it is (the core's
    `{resource}`): a request withdrawn, which its approvers hear of; and leave HR asked for on the person's behalf,
    whose first stage, approval and decline HR hears of."""
    office = Office(place)
    asked = office.request("Vacation", *JUNE)
    place.call("POST", f"/bookings/{asked['id']}/cancel", {}, status=200, user="u-anna")
    assert "Vacation for Anna withdrawn" in office.titles("u-ben")
    for_her = office.request("Vacation", "2027-08-01T22:00:00Z", "2027-08-03T22:00:00Z", user="hr")
    office.approve(for_her, "u-ben")
    office.approve(for_her, OWNER)  # an admin, at HR's stage: HR asked, so HR hears of it
    declined = office.request("Vacation", "2027-09-05T22:00:00Z", "2027-09-07T22:00:00Z", user="hr")
    place.call("POST", f"/bookings/{declined['id']}/decline", {}, status=200, user="u-ben")
    told = office.titles("hr")
    for title in (
        "U-Ben approved the first stage of a Vacation request for Anna",
        "Vacation for Anna approved",
        "Vacation for Anna declined",
    ):
        assert title in told, told


def test_removing_and_adding_leave_again(place: Place) -> None:
    first = activate_leave(place)
    with place.session() as session:
        session.products.remove("products.leave")
    again = activate_leave(place)
    assert again.created is True and again.workspace.id != first.workspace.id


def test_sick_leave_is_never_renamed_by_position(place: Place) -> None:
    made = activate_leave(place, {"leave_types": ["Vacation", "Parental leave", "Unpaid leave", "Training"]})
    types = types_of(place, str(made.workspace.id))
    assert types["Sick leave"]["archived"] is True
    assert types["Parental leave"]["external_id"] is None and types["Parental leave"]["privacy"] == "public"
