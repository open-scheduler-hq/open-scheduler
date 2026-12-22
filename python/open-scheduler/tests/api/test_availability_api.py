"""`GET /v1/availability/free` (M9 spec §5.1): when resources are free.

The app runs with a fixed clock: Friday, December 11, 2026, 13:00 in Berlin. The lab's microscope works 08:00–18:00 on
weekdays (its type's calendar, German holidays). December 14, 2026 is a Monday; Berlin is UTC+1 then."""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient

from open_scheduler.api import create_app
from open_scheduler.storage import Database

from .build import call, create, error_items, problem
from .conftest import HeaderHooks
from .test_rules_api import NOW, Lab, booking, booking_type, make_lab

BERLIN = "+01:00"
WEEK = {"from": f"2026-12-14T00:00:00{BERLIN}", "to": f"2026-12-19T00:00:00{BERLIN}"}
QUALIFIED = {"key": "qualified", "label": "Qualified", "type": "principals"}


@pytest.fixture
def client(db: Database, hooks: HeaderHooks) -> Iterator[TestClient]:
    app = create_app(db, hooks, load_entry_points=False, clock=lambda: NOW, run_jobs=False)
    with TestClient(app, headers={"X-User": "alice"}) as c:
        yield c


def instrument_time(client: TestClient, lab: Lab, **fields: Any) -> str:
    rules = [{"kind": "notice", "min": "P1D"}, {"kind": "working_time"}]
    return booking_type(client, lab, "Instrument time", granularity="minute", minute_step=15, rules=rules, **fields)


def free(client: TestClient, lab: Lab, window: dict[str, str] | None = None, **params: Any) -> Any:
    query = {
        "workspace_id": lab.workspace,
        "resource_id": [lab.scope],
        "length": "PT2H",
        **WEEK,
        **(window or {}),
        **params,
    }
    return call(client, "GET", "/availability/free", params=query, status=200)


def local(text: str) -> datetime:
    return datetime.fromisoformat(text)


def test_done_when_13_two_hour_slots_inside_opening_hours_outside_blocked_periods_and_a_day_ahead(
    client: TestClient,
) -> None:
    lab = make_lab(client)
    kind = instrument_time(client, lab)
    create(
        client,
        "/blocked-periods",
        {
            "workspace_id": lab.workspace,
            "name": "Service",
            "start": f"2026-12-16T12:00:00{BERLIN}",
            "end": f"2026-12-16T14:00:00{BERLIN}",
        },
    )
    answer = free(client, lab, {"from": f"2026-12-11T00:00:00{BERLIN}"}, booking_type_id=kind)
    slots = answer["slots"]
    assert len(slots) >= 5
    assert answer["refused"] == []
    tomorrow = NOW + timedelta(days=1)
    for slot in slots:
        start, end = local(slot["start"]), local(slot["end"])
        assert slot["start"].endswith(BERLIN)
        assert end - start == timedelta(hours=2)
        assert start >= tomorrow  # notice: a day ahead
        assert start.weekday() < 5 and start.hour >= 8 and (end.hour, end.minute) <= (18, 0)
        assert not (start < local(f"2026-12-16T14:00:00{BERLIN}") and end > local(f"2026-12-16T12:00:00{BERLIN}"))
        assert slot["resources"] == [lab.scope]
    assert local(slots[0]["start"]) == local(f"2026-12-14T08:00:00{BERLIN}")  # Saturday and Sunday are closed
    for slot in slots[:5]:  # each would pass the booking's own check
        call(
            client,
            "POST",
            "/bookings",
            booking(kind, lab.scope, slot["start"], slot["end"]),
            params={"dry_run": True},
            status=200,
        )


def test_bookings_of_other_workspaces_take_the_slot_and_say_nothing_of_themselves(client: TestClient) -> None:
    lab = make_lab(client)
    kind = instrument_time(client, lab)
    other = create(client, "/workspaces", {"name": "Teaching", "time_zone": "Europe/Berlin"})["id"]
    create(client, f"/workspaces/{other}/nodes", {"resource_id": lab.scope})
    course = create(
        client, "/booking-types", {"workspace_id": other, "name": "Course", "privacy": "private", "blocks": "shared"}
    )["id"]
    create(
        client,
        "/bookings",
        booking(course, lab.scope, f"2026-12-14T08:00:00{BERLIN}", f"2026-12-14T18:00:00{BERLIN}")
        | {"description": "Secret"},
    )
    answer = free(client, lab, booking_type_id=kind)
    assert all(local(slot["start"]).day != 14 for slot in answer["slots"])
    assert set(answer) == {"slots", "cut", "refused"}
    assert "Secret" not in str(answer) and "Course" not in str(answer)


def test_a_day_type_offers_days_on_a_resource_with_a_working_week(client: TestClient) -> None:
    """A day of leave is never inside 08:00–18:00, and is still free."""
    lab = make_lab(client)
    leave = booking_type(client, lab, "Leave", granularity="day")
    answer = free(client, lab, booking_type_id=leave, length="P3D")
    assert [local(slot["start"]).day for slot in answer["slots"]] == [14, 15, 16, 17, 18]
    for slot in answer["slots"][:3]:
        call(
            client,
            "POST",
            "/bookings",
            booking(leave, lab.scope, slot["start"], slot["end"]),
            params={"dry_run": True},
            status=200,
        )


def test_the_callers_allowed_users_refusal(client: TestClient) -> None:
    lab = make_lab(client)
    instrument = create(client, "/resource-types", {"name": "Instrument", "field_defs": [QUALIFIED]})["id"]
    confocal = create(
        client,
        "/resources",
        {"resource_type_id": instrument, "name": "Confocal", "fields": {"qualified": [{"kind": "user", "id": "bob"}]}},
    )["id"]
    create(client, f"/workspaces/{lab.workspace}/nodes", {"resource_id": confocal})
    kind = booking_type(client, lab, "Use", rules=[{"kind": "allowed_users", "field": "qualified"}])
    query = {
        "workspace_id": lab.workspace,
        "resource_id": [confocal],
        "length": "PT2H",
        **WEEK,
        "booking_type_id": kind,
    }
    refused = call(client, "GET", "/availability/free", params=query, status=200)
    assert refused == {"slots": [], "cut": False, "refused": [confocal]}
    bobs = call(client, "GET", "/availability/free", params=query, headers={"X-User": "bob"}, status=200)
    assert bobs["slots"] and bobs["refused"] == []


def test_an_allowed_users_rule_limited_to_one_resource_refuses_only_that_one(client: TestClient) -> None:
    lab = make_lab(client)
    instrument = create(client, "/resource-types", {"name": "Instrument", "field_defs": [QUALIFIED]})["id"]
    bobs_only = {"qualified": [{"kind": "user", "id": "bob"}]}
    ids = [
        create(client, "/resources", {"resource_type_id": instrument, "name": name, "fields": bobs_only})["id"]
        for name in ("Confocal", "Widefield")
    ]
    for id in ids:
        create(client, f"/workspaces/{lab.workspace}/nodes", {"resource_id": id})
    limited = {"kind": "allowed_users", "field": "qualified", "resource_ids": [ids[0]]}  # M10 spec §3.7
    kind = booking_type(client, lab, "Use", rules=[limited])
    query = {"workspace_id": lab.workspace, "length": "PT2H", **WEEK, "booking_type_id": kind}
    both = call(client, "GET", "/availability/free", params={**query, "resource_id": ids}, status=200)
    assert both["refused"] == [ids[0]] and both["slots"] == []
    other = call(client, "GET", "/availability/free", params={**query, "resource_id": [ids[1]]}, status=200)
    assert other["refused"] == [] and other["slots"]


def test_the_answer_is_cut_at_fifty(client: TestClient) -> None:
    lab = make_lab(client)
    answer = free(client, lab, length="PT30M", step="PT15M")
    assert len(answer["slots"]) == 50
    assert answer["cut"] is True


def test_refusals(client: TestClient, hooks: HeaderHooks) -> None:
    lab = make_lab(client)
    kind = instrument_time(client, lab)
    path = "/v1/availability/free"
    base = {"workspace_id": lab.workspace, "resource_id": [lab.scope], "length": "PT2H", **WEEK}

    def items(**params: Any) -> list[tuple[str, list[str | int]]]:
        return error_items(client.get(path, params={**base, **params}))

    outside = create(
        client,
        "/resources",
        {"resource_type_id": create(client, "/resource-types", {"name": "Spare"})["id"], "name": "Spare"},
    )["id"]
    assert items(resource_id=[outside]) == [("value.invalid", ["resource_id", 0])]
    assert items(to="2027-02-16T00:00:00Z") == [("value.invalid", ["to"])]
    assert items(booking_type_id=kind, step="PT7M") == [("value.invalid", ["step"])]
    assert items(step="PT90S") == [("value.invalid", ["step"])]
    assert items(length="PT0M") == [("value.invalid", ["length"])]
    assert items(length="soon") == [("value.invalid", ["length"])]
    assert items(amount=0) == [("value.invalid", ["amount"])]
    archived = booking_type(client, lab, "Old", archived=True)
    assert items(booking_type_id=archived) == [("booking_type.archived", ["booking_type_id"])]
    other = make_lab(client)
    theirs = booking_type(client, other, "Theirs")
    assert items(booking_type_id=theirs) == [("reference.not_found", ["booking_type_id"])]
    reasons = client.get(path, params={**base, "to": "2027-02-16T00:00:00Z"}).json()["errors"][0]["params"]
    assert reasons["reason"] == "window_too_long"
    # A slot longer than the search's 62 days says so with the number, as the window does; `too_long` is a list's.
    length = client.get(path, params={**base, "length": "P63D"}).json()["errors"][0]
    assert (length["path"], length["params"]) == (["length"], {"reason": "window_too_long", "max_days": 62})
    problem(client.get(path, params={**base, "workspace_id": "00000000-0000-0000-0000-000000000001"}), 404, "not_found")
    hooks.deny = {"workspace.view"}
    problem(client.get(path, params=base), 403, "forbidden")


def test_every_slot_is_in_the_workspaces_zone_even_for_a_utc_window(client: TestClient) -> None:
    lab = make_lab(client)
    answer = free(client, lab, {"from": "2026-12-14T07:00:00Z", "to": "2026-12-14T09:00:00Z"})
    assert [slot["start"] for slot in answer["slots"]] == [
        f"2026-12-14T08:00:00{BERLIN}",
        f"2026-12-14T08:30:00{BERLIN}",
        f"2026-12-14T09:00:00{BERLIN}",
        f"2026-12-14T09:30:00{BERLIN}",
    ]
    assert all(local(s["start"]).tzinfo is not None for s in answer["slots"])
    assert datetime(2026, 12, 14, 7, tzinfo=UTC) == local(answer["slots"][0]["start"])
