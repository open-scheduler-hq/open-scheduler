"""`templates.vacation` (M8 spec §8.3; part G plan, Task 2): applies with no parameters on any clock and in any
locale, with every sample; its approval, rules, privacy and quota work as the spec says."""

import json
from datetime import datetime, time, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient

from open_scheduler.engine.calendars import HolidayRegion
from open_scheduler.engine.holidays import holiday_names
from open_scheduler.storage import Database
from open_scheduler_templates.plugin import HERE

from .helpers import CLOCKS, LOCALES, apply, bookings, call, client_at, without_ids

NAMES = {"en": "Vacation and absence", "de": "Urlaub und Abwesenheit"}


def nodes(client: TestClient, workspace: str) -> list[Any]:
    return call(client, "GET", f"/workspaces/{workspace}/nodes", status=200)


@pytest.mark.parametrize("locale", LOCALES)
def test_it_applies_with_no_parameters(db: Database, locale: str) -> None:
    with client_at(db) as client:
        made = apply(client, "vacation", locale=locale)
        workspace = made["workspace"]
        assert workspace["name"] == NAMES.get(locale, NAMES["en"])
        assert workspace["time_zone"] == "Europe/Berlin"
        assert workspace["views"]["host"] == {"today": True}
        assert (workspace["views"]["default"], workspace["views"]["range"]) == ("timeline", "month")
        tree = nodes(client, workspace["id"])
        groups = [n for n in tree if n["resource_id"] is None]
        assert len(groups) == 2
        assert sorted(sum(1 for n in tree if n["parent_id"] == g["id"]) for g in groups) == [4, 4]
        types = call(client, "GET", "/booking-types", status=200, params={"workspace_id": workspace["id"]})["items"]
        assert len(types) == 4
        (quota,) = call(client, "GET", "/quotas", status=200, params={"workspace_id": workspace["id"]})["items"]
        assert (quota["allowance"], quota["balances"], quota["carry_over"]["max"]) == (30, "own", 5)
        (period,) = call(client, "GET", "/blocked-periods", status=200, params={"workspace_id": workspace["id"]})[
            "items"
        ]
        assert (period["start"], period["end"]) == ("2027-12-23T23:00:00Z", "2028-01-01T23:00:00Z")
        (assignment,) = call(client, "GET", "/role-assignments", status=200, params={"workspace_id": workspace["id"]})[
            "items"
        ]
        assert assignment["principal"]["kind"] == "everyone"
        calendar = call(client, "GET", f"/calendars/{made['refs']['working_week']}", status=200)
        assert (calendar["time_zone"], calendar["holidays"][0]["country"]) == ("Europe/Berlin", "DE")


def test_parameters_set_the_place(db: Database) -> None:
    with client_at(db) as client:
        made = apply(client, "vacation", parameters={"time_zone": "America/New_York", "country": "US"})
        assert made["workspace"]["time_zone"] == "America/New_York"
        calendar = call(client, "GET", f"/calendars/{made['refs']['working_week']}", status=200)
        assert (calendar["time_zone"], [h["country"] for h in calendar["holidays"]]) == ("America/New_York", ["US"])


@pytest.mark.parametrize("country", ["de", "", None])
def test_a_wrong_or_emptied_country_is_refused_at_the_parameter(db: Database, country: str | None) -> None:
    """Review of M8 part G: the Country parameter fills the holiday calendar's country; an error about that value is
    the parameter's, at `parameters.country`, where the setup wizard shows it, not at the calendar in the document."""
    with client_at(db) as client:
        body = {"template": "templates.vacation", "parameters": {"country": country}}
        refused = call(client, "POST", "/templates/apply", body, status=422)
        assert refused["errors"] and {tuple(e["path"]) for e in refused["errors"]} == {("parameters", "country")}


def test_without_samples_there_are_no_bookings(db: Database) -> None:
    with client_at(db) as client:
        made = apply(client, "vacation", samples=False)
        assert bookings(client, made["workspace"]["id"]) == []


@pytest.mark.parametrize("locale", LOCALES)
@pytest.mark.parametrize("clock", CLOCKS, ids=lambda c: f"{c:%a-%Y-%m-%d}")
def test_no_sample_is_left_out(db: Database, clock: datetime, locale: str) -> None:
    with client_at(db, clock) as client:
        made = apply(client, "vacation", locale=locale)
        found = bookings(client, made["workspace"]["id"], clock)
        assert len(found) == 20
        assert sum(1 for b in found if b["status"] == "requested") == 2
        assert all(b["start"] > clock.isoformat()[:10] for b in found if b["status"] == "requested")


def _book(client: TestClient, made: dict[str, Any], kind: str, person: str, start: str, end: str, **more: Any) -> Any:
    body = {
        "booking_type_id": made["refs"][kind],
        "resources": [{"resource_id": made["refs"][person]}],
        "start": start,
        "end": end,
        **more,
    }
    return client.post("/v1/bookings", json=body)


def _preset(client: TestClient, name: str) -> str:
    roles = call(client, "GET", "/roles", status=200, params={"limit": 100})["items"]
    return next(r["id"] for r in roles if r.get("preset") == name or r["name"].lower() == name)


def test_a_members_request_goes_to_the_manager_then_hr(db: Database) -> None:
    with client_at(db) as client:
        made = apply(client, "vacation")
        call(client, "PATCH", f"/resources/{made['refs']['anna']}", {"user_id": "mia"}, status=200)
        assign = {"role_id": _preset(client, "approver"), "principal": {"kind": "user", "id": "bea"}}
        call(client, "POST", "/role-assignments", {**assign, "workspace_id": made["workspace"]["id"]}, status=201)
        mia = {"X-User": "mia"}
        body = {
            "booking_type_id": made["refs"]["vacation"],
            "resources": [{"resource_id": made["refs"]["anna"]}],
            "start": "2027-06-06T22:00:00Z",
            "end": "2027-06-09T22:00:00Z",
        }
        requested = call(client, "POST", "/bookings", body, status=201, headers=mia)
        assert (requested["status"], requested["approval_stage"]) == ("requested", "manager")
        bea = {"X-User": "bea"}
        at_hr = call(client, "POST", f"/bookings/{requested['id']}/approve", {}, status=200, headers=bea)
        assert (at_hr["status"], at_hr["approval_stage"]) == ("requested", "hr")
        done = call(client, "POST", f"/bookings/{requested['id']}/approve", {}, status=200, headers=bea)
        assert done["status"] == "confirmed"


def test_leave_rules(db: Database) -> None:
    with client_at(db) as client:
        made = apply(client, "vacation")
        week = ("2027-06-13T22:00:00Z", "2027-06-16T22:00:00Z")
        for person in ("anna", "ben"):
            assert _book(client, made, "vacation", person, *week, status="confirmed").status_code == 201
        third = _book(client, made, "vacation", "chiara", *week, status="confirmed")
        assert third.status_code == 201, third.text
        assert [w["code"] for w in third.json()["warnings"]] == ["booking.concurrent_limit"]
        again = _book(client, made, "vacation", "anna", *week, status="confirmed")
        assert again.status_code == 422 and again.json()["errors"][0]["code"] == "booking.overlap", again.text
        sick = _book(client, made, "sick", "anna", *week)
        assert sick.status_code == 201, sick.text


def test_vacation_needs_a_working_day_in_it(db: Database) -> None:
    """A Saturday, a weekend or a holiday alone takes no vacation day, so it's refused as a vacation, as is a half of
    one; a weekend or holidays inside a longer vacation are fine. Sick leave may fall on any day."""
    with client_at(db) as client:
        made = apply(client, "vacation", samples=False)

        def codes(start: str, end: str, kind: str = "vacation") -> list[str]:
            response = _book(client, made, kind, "anna", start, end, status="confirmed")
            if response.status_code == 201:
                call(client, "POST", f"/bookings/{response.json()['id']}/cancel", {}, status=200)
                return []
            assert response.status_code == 422, response.text
            assert all(e["params"]["scope"] == "some" for e in response.json()["errors"])
            return [e["code"] for e in response.json()["errors"]]

        refused = ["booking.outside_working_time"]
        assert codes("2027-06-11T22:00:00Z", "2027-06-12T22:00:00Z") == refused  # Saturday, June 12
        assert codes("2027-06-11T22:00:00Z", "2027-06-13T22:00:00Z") == refused  # the weekend
        assert codes("2027-06-12T10:00:00Z", "2027-06-12T22:00:00Z") == refused  # Saturday afternoon
        assert codes("2027-05-16T22:00:00Z", "2027-05-17T22:00:00Z") == refused  # Whit Monday alone
        assert codes("2027-05-14T22:00:00Z", "2027-05-17T22:00:00Z") == refused  # and with its weekend
        assert codes("2027-06-10T22:00:00Z", "2027-06-14T22:00:00Z") == []  # Friday to Monday
        assert codes("2027-06-11T10:00:00Z", "2027-06-13T22:00:00Z") == []  # Friday afternoon and the weekend
        assert codes("2026-12-22T23:00:00Z", "2027-01-02T23:00:00Z") == []  # Dec 23 to Jan 2, a Saturday
        for kind in ("sick", "unpaid", "training"):
            assert codes("2027-06-11T22:00:00Z", "2027-06-12T22:00:00Z", kind) == []


def test_every_sample_vacation_has_a_working_day_whatever_the_month() -> None:
    """The samples' dates follow the month the pack is applied in: none may fall on free days only (Germany's
    nationwide holidays, the pack's default), or it would be left out."""
    germany = HolidayRegion("DE", None)
    off = {day for year in range(2026, 2042) for day in holiday_names(germany, year, "de")}
    document = json.loads((HERE / "vacation.json").read_text(encoding="utf-8"))

    def moment(when: dict[str, Any], month: int) -> datetime:
        relative = when["$relative"]
        assert relative["anchor"] == "month"
        first = month + relative["months"]
        day = datetime(first // 12, first % 12 + 1, 1) + timedelta(days=relative["days"])
        return datetime.combine(day, time.fromisoformat(relative.get("time", "00:00")))

    for sample in document["bookings"]:
        if sample["type"] != {"$ref": "vacation"}:
            continue
        for month in range(2026 * 12, 2040 * 12):
            start, end = moment(sample["start"], month), moment(sample["end"], month)
            worked = [
                day
                for n in range((end - start).days + 2)
                if (day := start.date() + timedelta(days=n)).weekday() < 5
                and day not in off
                and start < datetime.combine(day, time(17))
                and end > datetime.combine(day, time(9))
            ]
            assert worked, (sample, start)


def test_sick_leave_shows_to_a_colleague_as_away(db: Database) -> None:
    with client_at(db) as client:
        made = apply(client, "vacation")
        params = {"from": "2027-03-01T00:00:00Z", "to": "2027-05-01T00:00:00Z"}
        timeline = call(
            client,
            "GET",
            f"/workspaces/{made['workspace']['id']}/timeline",
            status=200,
            params=params,
            headers={"X-User": "carl"},
        )
        assert {b["label"] for b in timeline["private_bookings"]} == {"Away"}
        assert len(timeline["private_bookings"]) == 2
        assert {b["booking_type_id"] for b in timeline["bookings"]} <= {
            made["refs"][k] for k in ("vacation", "unpaid", "training")
        }


def test_the_allowance_is_pro_rated_from_joining(db: Database) -> None:
    with client_at(db) as client:
        made = apply(client, "vacation")
        anna = made["refs"]["anna"]
        call(client, "PATCH", f"/resources/{anna}", {"fields": {"joined": "2027-07-01"}}, status=200)
        params = {"workspace_id": made["workspace"]["id"]}
        quota = call(client, "GET", "/quotas", status=200, params=params)["items"][0]["id"]
        (balance,) = call(
            client, "GET", f"/quotas/{quota}/balances", status=200, params={"date": "2027-08-01", "subject": anna}
        )["items"]
        assert (balance["allowance"], balance["allowance_full"]) == (15, 30)


def test_an_export_applies_back_and_exports_the_same(db: Database) -> None:
    with client_at(db) as client:
        made = apply(client, "vacation")
        path = f"/workspaces/{made['workspace']['id']}/template"
        exported = call(client, "GET", path, status=200, params={"resources": "true"})
        again = call(client, "POST", "/templates/apply", {"template": exported}, status=201)
        assert again["refs"]["working_week"] == made["refs"]["working_week"]  # the shared calendar, used again
        second = call(
            client, "GET", f"/workspaces/{again['workspace']['id']}/template", status=200, params={"resources": "true"}
        )
        assert without_ids(second) == without_ids(exported)
