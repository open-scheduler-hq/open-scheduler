"""What an employee may do on a colleague's leave, and learn of it (M3 spec §2.3, M10 spec §4.1, §5). People's rows
are people: a row that isn't linked to an account is someone else, never the employee's own, so they can't ask for
leave on it, record sick leave on it, move their own leave onto it, nor read its balance through a dry run; HR still
records leave for that person. Who approved a colleague's request shows only to those who may approve it or see
private details: their Manager is a private field. A person's Left date, private, doesn't show as their resource's
`active_until` to colleagues; their working week isn't private: it shows on the timeline anyway."""

from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import update

from open_scheduler.storage import Database
from open_scheduler.storage.models import ResourceType
from open_scheduler_products.sync import check_people

from .helpers import OWNER
from .leave_helpers import activate_leave, linked, role_id, types_of
from .people_helpers import PEOPLE, Place, place_at

JUNE = ("2027-06-06T22:00:00Z", "2027-06-09T22:00:00Z")  # Monday to Wednesday in Berlin
JULY = ("2027-07-04T22:00:00Z", "2027-07-06T22:00:00Z")


class Office:
    """Leave, with Ben, Anna (Ben manages her) and Cara linked to accounts; Dan, whom Ben manages too, has none yet.
    "hr" holds Leave's HR role; "mia" is a member of the organization without a person."""

    def __init__(self, place: Place) -> None:
        self.place = place
        self.workspace = str(activate_leave(place).workspace.id)
        self.ben = linked(place, "Ben", "u-ben")
        self.anna = linked(place, "Anna", "u-anna", manager=self.ben["id"])
        self.cara = linked(place, "Cara", "u-cara")
        self.dan = place.person("Dan", email="dan@x.example", manager=self.ben["id"])
        for scope, where in (("hr", self.workspace), ("hr:organization", None)):  # Leave's HR role, both scopes
            hr = {
                "role_id": role_id(place, f"product:products.leave:{scope}"),
                "principal": {"kind": "user", "id": "hr"},
            }
            place.call("POST", "/role-assignments", {**hr, "workspace_id": where}, status=201)
        self.types = types_of(place, self.workspace)
        place.hooks.known |= {"mia"}

    def body(self, kind: str, who: Any, start: str, end: str, **more: Any) -> dict[str, Any]:
        return {
            "booking_type_id": self.types[kind]["id"],
            "resources": [{"resource_id": who["id"]}],
            "start": start,
            "end": end,
            **more,
        }

    def post(self, body: dict[str, Any], user: str, path: str = "/v1/bookings", **params: str) -> tuple[int, Any]:
        response = self.place.client.post(path, json=body, params=params, headers={"X-User": user})
        return response.status_code, response.json()

    def on_dans_row(self) -> list[Any]:
        listed = self.place.call(
            "GET",
            "/bookings",
            status=200,
            params={"workspace_id": self.workspace, "from": "2027-01-01T00:00:00Z", "to": "2028-01-01T00:00:00Z"},
        )["items"]
        return [b for b in listed if b["resources"][0]["resource_id"] == self.dan["id"]]


@pytest.fixture
def office(db: Database) -> Iterator[Office]:
    with place_at(db) as made:
        yield Office(made)


# --- a row without an account (H1) -----------------------------------------------------------------------------------


@pytest.mark.parametrize("kind", ["Vacation", "Sick leave"])
@pytest.mark.parametrize("more", [{}, {"booked_for": "u-cara"}, {"booked_for": None}])
def test_an_employee_cant_ask_for_leave_on_a_colleagues_row_without_an_account(
    office: Office, kind: str, more: dict[str, Any]
) -> None:
    status, answer = office.post(office.body(kind, office.dan, *JUNE, **more), "u-cara")
    assert (status, answer.get("code")) == (403, "forbidden"), answer
    assert office.on_dans_row() == []


def test_a_member_without_a_person_cant_record_sick_leave_on_it(office: Office) -> None:
    status, answer = office.post(office.body("Sick leave", office.dan, *JULY), "mia")
    assert status == 403, answer
    assert office.on_dans_row() == []


def test_a_dry_run_on_that_row_is_refused_and_tells_no_balance(office: Office) -> None:
    status, answer = office.post(office.body("Vacation", office.dan, *JUNE), "u-cara", dry_run="true")
    assert (status, "usage" in answer) == (403, False), answer
    status, own = office.post(office.body("Vacation", office.cara, *JUNE), "u-cara", dry_run="true")
    assert status == 200, own
    assert [u["subject"] for u in own["usage"]] == [office.cara["id"]]  # her own balance still shows


def test_an_employee_cant_move_or_repeat_leave_onto_that_row(office: Office) -> None:
    status, mine = office.post(office.body("Vacation", office.cara, *JUNE), "u-cara")
    assert status == 201, mine
    moved = office.place.client.patch(
        f"/v1/bookings/{mine['id']}",
        json={"resources": [{"resource_id": office.dan["id"]}]},
        headers={"X-User": "u-cara"},
    )
    assert moved.status_code == 403, moved.text
    series = {**office.body("Vacation", office.dan, *JULY), "rule": "FREQ=WEEKLY;COUNT=3"}
    status, answer = office.post(series, "u-cara", path="/v1/series")
    assert status == 403, answer
    assert office.on_dans_row() == []


def test_hr_still_records_leave_for_a_person_without_an_account(office: Office) -> None:
    status, sick = office.post(office.body("Sick leave", office.dan, *JULY, booked_for=None), "hr")
    assert (status, sick["status"], sick["booked_for"]) == (201, "confirmed", None), sick
    status, vacation = office.post(office.body("Vacation", office.dan, *JUNE, booked_for=None), "hr")
    assert status == 201, vacation
    status, own = office.post(
        office.body("Vacation", office.cara, "2027-09-05T22:00:00Z", "2027-09-07T22:00:00Z"), "u-cara"
    )
    assert (status, own["booked_for"]) == (201, "u-cara"), own  # her own leave, as before


def test_the_person_type_says_its_rows_are_people_and_the_nightly_check_keeps_it(office: Office) -> None:
    place = office.place
    kind = place.call("GET", f"/resources/{office.dan['id']}", status=200)["resource_type_id"]
    assert place.call("GET", f"/resource-types/{kind}", status=200)["people"] is True
    with place.session() as session, session.write() as s:  # an install from before the flag
        s.execute(update(ResourceType).values(people=False))
    with place.session() as session:
        check_people(session)
    assert place.call("GET", f"/resource-types/{kind}", status=200)["people"] is True
    status, answer = office.post(office.body("Vacation", office.dan, *JUNE), "u-cara")
    assert status == 403, answer


def test_the_person_types_flag_cant_be_turned_off(office: Office) -> None:
    place = office.place
    kind = place.call("GET", f"/resources/{office.dan['id']}", status=200)["resource_type_id"]
    refused = place.call("PATCH", f"/resource-types/{kind}", {"people": False}, status=409)
    assert refused["code"] == "products.person_type_people"


# --- who approved (L3) -----------------------------------------------------------------------------------------------


def test_a_colleague_sees_the_steps_of_a_request_without_who_approved_them(office: Office) -> None:
    place = office.place
    status, asked = office.post(office.body("Vacation", office.anna, *JUNE), "u-anna")
    assert status == 201, asked
    place.call("POST", f"/bookings/{asked['id']}/approve", {}, status=200, user="u-ben")  # the manager's stage

    def history(user: str) -> list[tuple[str, str | None, str | None]]:
        items = place.call("GET", f"/bookings/{asked['id']}/history", status=200, user=user)["items"]
        return [(i["status"], i["stage"], i["user_id"]) for i in items]

    assert history("u-cara") == [("requested", None, "u-anna"), ("requested", "manager", None)]
    for user in ("u-anna", "u-ben", "hr"):  # the person, her manager, HR (who approves next and sees private leave)
        assert history(user) == [("requested", None, "u-anna"), ("requested", "manager", "u-ben")], user
    names = place.call(
        "GET", f"/bookings/{asked['id']}/history", status=200, user="u-cara", params={"include": "users"}
    )
    assert "u-ben" not in str(names)


# --- a person's Left date (M1) and working week (L2) -----------------------------------------------------------------


def test_a_persons_left_date_shows_only_to_who_sees_their_private_fields(office: Office) -> None:
    place, anna = office.place, office.anna["id"]
    place.call("PATCH", f"{PEOPLE}/{anna}", {"fields": {"left": "2027-12-31"}}, status=200)
    place.run_jobs()
    window = {"from": "2027-06-01T00:00:00Z", "to": "2027-06-30T00:00:00Z"}

    def seen(user: str, *, timeline: bool = True) -> set[str | None]:
        found = {place.call("GET", f"{PEOPLE}/{anna}", status=200, user=user)["active_until"]}
        found |= {
            p["active_until"] for p in place.call("GET", PEOPLE, status=200, user=user)["items"] if p["id"] == anna
        }
        found.add(place.call("GET", f"/resources/{anna}", status=200, user=user)["active_until"])
        listed = place.call("GET", "/resources", status=200, user=user, params={"id": anna})["items"]
        assert [r["id"] for r in listed] == [anna]
        found |= {r["active_until"] for r in listed}
        if timeline:
            shown = place.call("GET", f"/workspaces/{office.workspace}/timeline", status=200, user=user, params=window)
            found |= {r["active_until"] for r in shown["resources"] if r["id"] == anna}
        return found

    for user in ("u-cara", "u-ben"):  # a colleague; her manager
        assert seen(user) == {None}, user
    assert seen("mia", timeline=False) == {None}  # a member of the organization only
    for user in (OWNER, "u-anna", "hr"):
        assert seen(user) == {"2027-12-31"}, user


def test_a_persons_working_week_shows_to_colleagues_as_the_timeline_does(office: Office) -> None:
    place, anna = office.place, office.anna["id"]
    week = [{"from": None, "days": {"mon": [{"start": "09:00", "end": "13:00"}]}}]
    place.call("PUT", f"{PEOPLE}/{anna}/weeks", {"weeks": week}, status=200)
    for user in ("u-cara", "mia", "u-anna", "hr"):
        assert place.call("GET", f"{PEOPLE}/{anna}", status=200, user=user)["weeks"] == week, user
        listed = place.call("GET", PEOPLE, status=200, user=user)["items"]
        assert [p["weeks"] for p in listed if p["id"] == anna] == [week], user
