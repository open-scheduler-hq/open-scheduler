"""`templates.equipment` (M8 spec §8.3): instruments booked by the qualified, approved by the
responsible, inside opening hours; loans by amount; a weekly quota the samples leave room in."""

from datetime import datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient

from open_scheduler.storage import Database

from .helpers import CLOCKS, LOCALES, OWNER, apply, bookings, call, client_at, without_ids

MIA = {"X-User": "mia"}


def book(client: TestClient, made: dict[str, Any], kind: str, thing: str, start: str, end: str, **more: Any) -> Any:
    amount, headers = more.pop("amount", None), more.pop("headers", None) or {}
    resource = {"resource_id": made["refs"][thing], **({"amount": amount} if amount else {})}
    body = {"booking_type_id": made["refs"][kind], "resources": [resource], "start": start, "end": end, **more}
    return client.post("/v1/bookings", json=body, headers=headers)


def codes(response: Any) -> list[str]:
    assert response.status_code in (409, 422), response.text
    return [e["code"] for e in response.json().get("errors", [])] or [response.json()["code"]]


@pytest.mark.parametrize("locale", LOCALES)
def test_it_applies_with_no_parameters(db: Database, locale: str) -> None:
    with client_at(db) as client:
        made = apply(client, "equipment", locale=locale)
        workspace = made["workspace"]
        assert workspace["name"] == ("Gerätebuchung" if locale == "de" else "Equipment booking")
        assert workspace["views"] == {"default": "timeline", "range": "week", "utilization": "left"} | {
            k: v for k, v in workspace["views"].items() if v is None
        }
        tree = call(client, "GET", f"/workspaces/{workspace['id']}/nodes", status=200)
        (site,) = [n for n in tree if n["parent_id"] is None]
        groups = [n for n in tree if n["parent_id"] == site["id"]]
        assert sorted(sum(1 for n in tree if n["parent_id"] == g["id"]) for g in groups) == [2, 4]
        laptops = call(client, "GET", f"/resources/{made['refs']['laptops']}", status=200)
        assert laptops["capacity"] == 5
        instrument = call(client, "GET", f"/resource-types/{made['refs']['instrument']}", status=200)
        # In both languages whatever it was applied in, so each reader gets their own.
        assert (instrument["capacity_unit"], instrument["capacity_unit_texts"]) == (
            "units",
            {"en": {"one": "unit", "other": "units"}, "de": {"one": None, "other": "Stück"}},
        )
        types = call(client, "GET", "/booking-types", status=200, params={"workspace_id": workspace["id"]})["items"]
        assert len(types) == 3


def test_only_the_qualified_book_once_someone_is_named(db: Database) -> None:
    with client_at(db) as client:
        made = apply(client, "equipment", samples=False)
        monday = ("2027-03-15T09:00:00Z", "2027-03-15T11:00:00Z")
        assert book(client, made, "booking", "microscope", *monday, headers=MIA).status_code == 201
        named = {"fields": {"qualified": [{"kind": "user", "id": "zoe"}]}}
        call(client, "PATCH", f"/resources/{made['refs']['microscope']}", named, status=200)
        later = ("2027-03-16T09:00:00Z", "2027-03-16T11:00:00Z")
        assert codes(book(client, made, "booking", "microscope", *later, headers=MIA)) == ["booking.not_allowed_user"]
        assert book(client, made, "booking", "microscope", *later, headers={"X-User": "zoe"}).status_code == 201


def test_notice_duration_and_opening_hours(db: Database) -> None:
    with client_at(db) as client:
        made = apply(client, "equipment", samples=False)
        soon = ("2027-03-10T08:30:00Z", "2027-03-10T10:00:00Z")  # 30 minutes ahead
        assert codes(book(client, made, "booking", "microscope", *soon, headers=MIA)) == ["booking.too_soon"]
        far = ("2027-05-10T08:00:00Z", "2027-05-10T10:00:00Z")  # 61 days ahead
        assert codes(book(client, made, "booking", "microscope", *far, headers=MIA)) == ["booking.too_far_ahead"]
        three = ("2027-03-15T08:00:00Z", "2027-03-18T08:00:00Z")
        assert "booking.too_long" in codes(book(client, made, "booking", "microscope", *three, headers=MIA))
        night = ("2027-03-15T19:00:00Z", "2027-03-16T08:00:00Z")  # starts after closing
        assert codes(book(client, made, "booking", "microscope", *night, headers=MIA)) == [
            "booking.outside_working_time"
        ]
        # Monday 09:00 to Wednesday 09:00 in Berlin: 9 + 10 + 1 = 20 working hours, the week's whole allowance.
        two_days = book(
            client, made, "booking", "microscope", "2027-03-15T08:00:00Z", "2027-03-17T08:00:00Z", headers=MIA
        )
        assert two_days.status_code == 201, two_days.text
        assert (two_days.json()["status"], two_days.json()["approval_stage"]) == ("requested", "responsible")
        hour = ("2027-03-18T08:00:00Z", "2027-03-18T09:00:00Z")
        assert codes(book(client, made, "booking", "spectrometer", *hour, headers=MIA)) == ["quota.exceeded"]
        approver = call(client, "GET", "/roles", status=200, params={"limit": 100})["items"]
        role = next(r["id"] for r in approver if r.get("preset") == "approver")
        assignment = {
            "role_id": role,
            "principal": {"kind": "user", "id": "bea"},
            "workspace_id": made["workspace"]["id"],
        }
        call(client, "POST", "/role-assignments", assignment, status=201)
        done = call(
            client, "POST", f"/bookings/{two_days.json()['id']}/approve", {}, status=200, headers={"X-User": "bea"}
        )
        assert done["status"] == "confirmed"


def test_maintenance_and_loans(db: Database) -> None:
    with client_at(db) as client:
        made = apply(client, "equipment", samples=False)
        slot = ("2027-03-22T09:00:00Z", "2027-03-22T11:00:00Z")
        loan = book(client, made, "loan", "laptops", *slot, amount=2, headers=MIA)
        assert loan.status_code == 201, loan.text
        params = {"from": "2027-03-22T00:00:00Z", "to": "2027-03-23T00:00:00Z"}
        read = call(client, "GET", f"/workspaces/{made['workspace']['id']}/utilization", status=200, params=params)
        (laptops,) = [r for r in read["resources"] if r["resource_id"] == made["refs"]["laptops"]]
        assert (laptops["values"][0]["peak"], laptops["capacity"]) == (2, 5)
        later = ("2027-03-23T09:00:00Z", "2027-03-23T11:00:00Z")
        assert book(client, made, "maintenance", "laptops", *later).status_code == 201
        assert codes(book(client, made, "loan", "laptops", *later, headers=MIA)) == ["booking.conflict"]


def test_opening_hours_are_parameters(db: Database) -> None:
    with client_at(db) as client:
        made = apply(client, "equipment", parameters={"opening": "07:00", "closing": "19:00"}, samples=False)
        calendar = call(client, "GET", f"/calendars/{made['refs']['opening_hours']}", status=200)
        assert calendar["weeks"][0]["days"]["mon"] == [{"start": "07:00", "end": "19:00"}]


def _weeks_left(client: TestClient, made: dict[str, Any], clock: datetime) -> list[Any]:
    params = {"workspace_id": made["workspace"]["id"]}
    (quota,) = call(client, "GET", "/quotas", status=200, params=params)["items"]
    days = [clock.date() + timedelta(days=7 * k) for k in range(1, 6)]
    return [
        call(client, "GET", f"/quotas/{quota['id']}/balances", status=200, params={"date": f"{day}", "subject": OWNER})[
            "items"
        ][0]["remaining"]
        for day in days
    ]


@pytest.mark.parametrize("locale", LOCALES)
@pytest.mark.parametrize("clock", CLOCKS, ids=lambda c: f"{c:%a-%Y-%m-%d}")
def test_no_sample_is_left_out(db: Database, clock: datetime, locale: str) -> None:
    with client_at(db, clock) as client:
        made = apply(client, "equipment", locale=locale)
        assert len(bookings(client, made["workspace"]["id"], clock)) == 15
        assert min(_weeks_left(client, made, clock)) >= 14


@pytest.mark.parametrize("locale", [*LOCALES, "en-US"])
@pytest.mark.parametrize("clock", CLOCKS, ids=lambda c: f"{c:%a-%Y-%m-%d}")
def test_the_week_it_opens_on_has_samples(db: Database, clock: datetime, locale: str) -> None:
    """The workspace opens on the current week, which the samples leave neither empty nor without an instrument."""
    first = {"en": 6, "en-US": 6, "ar-EG": 5}.get(locale, 0)  # the week's first day, as `date.weekday()` counts
    start = clock.date() - timedelta(days=(clock.weekday() - first) % 7)
    with client_at(db, clock) as client:
        made = apply(client, "equipment", locale=locale)
        params = {"from": f"{start}T00:00:00Z", "to": f"{start + timedelta(days=7)}T00:00:00Z", "limit": 100}
        shown = call(
            client, "GET", "/bookings", status=200, params={**params, "workspace_id": made["workspace"]["id"]}
        )["items"]
        types = [booking["booking_type_id"] for booking in shown]
        assert types.count(made["refs"]["loan"]) == 2
        assert types.count(made["refs"]["maintenance"]) == 1


def test_an_export_applies_back_and_exports_the_same(db: Database) -> None:
    with client_at(db) as client:
        made = apply(client, "equipment")
        path = f"/workspaces/{made['workspace']['id']}/template"
        exported = call(client, "GET", path, status=200, params={"resources": "true"})
        again = call(client, "POST", "/templates/apply", {"template": exported}, status=201)
        second = call(
            client, "GET", f"/workspaces/{again['workspace']['id']}/template", status=200, params={"resources": "true"}
        )
        assert without_ids(second) == without_ids(exported)


def test_applied_twice_it_shares_the_things(db: Database) -> None:
    with client_at(db) as client:
        first = apply(client, "equipment")
        second = apply(client, "equipment", left_out=True)  # the same locale: the same days
        shared = ("opening_hours", "instrument", "consumable", "microscope", "laptops")
        assert [second["refs"][k] for k in shared] == [first["refs"][k] for k in shared]
        left = [w for w in second["warnings"] if w["left_out"]]
        assert left and {w["code"] for w in left} <= {"booking.conflict", "quota.exceeded"}


def test_without_a_file_store_it_is_refused_plainly(db: Database) -> None:
    """The instruments' picture field needs a file store (M8 spec §6.1); the app and the engine always have one."""
    with client_at(db, files=False) as client:
        response = client.post("/v1/templates/apply", json={"template": "templates.equipment"})
        assert (response.status_code, response.json()["code"]) == (501, "files.unsupported")
        assert call(client, "GET", "/workspaces", status=200)["items"] == []
