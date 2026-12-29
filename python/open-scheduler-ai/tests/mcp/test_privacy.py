"""Privacy through MCP (M9 spec §2.8, §5.3): the organization's admin, who may see every
private booking, still gets a private type's bookings in the private shape from every tool; another workspace sees
them as load only; a quota counting the type is left out; nothing names the type, its description or its fields."""

import json
import uuid
from datetime import UTC, date, datetime
from typing import Any

from open_scheduler.hooks import User
from open_scheduler.schemas import QuotaPatch
from open_scheduler.storage import Database
from open_scheduler_ai.mcp.tools import TOOLS

from ..booking.world import World
from ..helpers import ADMIN
from .test_tools import failed, mcp_world, ok

SECRETS = ("Sick leave", "Krankheit", "SECRET-DESCRIPTION", "SECRET-FIELD")
PRIVATE_KEYS = {"id", "start", "end", "resources", "label", "status", "private"}


def api(w: World, method: str, path: str, body: Any = None, status: int = 200) -> Any:
    response = w.env.client.request(method, path, json=body)
    assert response.status_code == status, response.text
    return response.json() if response.content else None


def clean(answer: object) -> None:
    text = json.dumps(answer, ensure_ascii=False)
    for secret in SECRETS:
        assert secret not in text, (secret, text[:2000])


def test_the_admin_gets_the_private_shape_from_every_tool(db: Database) -> None:
    with mcp_world(db) as w:
        vacation, staffing = w.workspaces["vacation"]["id"], w.workspaces["staffing"]["id"]
        sick = w.types["vacation"]["Sick leave"]
        anna = w.resources["vacation"]["Anna Schmidt"]
        assert w.resources["staffing"]["Anna Schmidt"] == anna  # one person, two workspaces
        note = [{"key": "note", "label": "Note", "type": "text"}]
        api(w, "PATCH", f"/v1/booking-types/{sick}", {"field_defs": note})
        quota = {
            "workspace_id": vacation,
            "name": "Sick days",
            "booking_type_ids": [sick],
            "unit": "days",
            "per": "resource",
            "period": "year",
            "allowance": 30,
        }
        api(w, "POST", "/v1/quotas", quota, status=201)
        body = {
            "booking_type_id": sick,
            "start": "2026-12-16T00:00:00+01:00",
            "end": "2026-12-17T00:00:00+01:00",
            "resources": [{"resource_id": anna}],
            "description": "SECRET-DESCRIPTION",
            "fields": {"note": "SECRET-FIELD"},
        }
        booking = api(w, "POST", "/v1/bookings", body, status=201)["id"]
        answers: list[object] = []

        def read(name: str, args: dict[str, Any] | None = None) -> dict[str, Any]:
            found = ok(w, name, args, user=ADMIN)
            answers.append(found)
            return found

        week = {"from": "2026-12-14", "to": "2026-12-21"}
        schedule = read("get_schedule", {"workspace_id": vacation, **week})
        [shown] = [b for b in schedule["bookings"] if b["id"] == booking]
        assert set(shown) == PRIVATE_KEYS and shown["private"] is True and shown["label"] == "Away"
        elsewhere = read("get_schedule", {"workspace_id": staffing, **week})
        assert booking not in json.dumps(elsewhere["bookings"])
        assert {
            "resource": {"id": anna, "name": "Anna Schmidt"},
            "start": "2026-12-16T00:00+01:00",
            "end": "2026-12-17T00:00+01:00",
            "busy": True,
        } in elsewhere["other_workspaces_load"]
        mine = read("my_bookings", {"from": "2026-12-01T00:00:00Z", "to": "2027-01-31T00:00:00Z"})
        [own] = [b for b in mine["bookings"] if b["id"] == booking]
        assert set(own) - {"workspace"} == PRIVATE_KEYS
        read("approvals_waiting")
        described = read("describe_workspace", {"workspace_id": vacation})
        assert sick not in {t["id"] for t in described["booking_types"]}
        balances = read("my_balances", {"workspace_id": vacation})
        assert "Sick days" not in json.dumps(balances)
        read("find_resources", {"workspace_id": vacation, "query": "anna"})
        read("find_free_time", {"workspace_id": vacation, "resource_ids": [anna], **week, "length": "P1D"})
        read("list_workspaces")
        cancel = read("propose_cancellation", {"booking_id": booking})
        assert set(cancel["booking"]) == PRIVATE_KEYS
        proposal = api(w, "GET", f"/v1/plugins/ai/proposals/{cancel['proposal_id']}")
        answers.append(proposal)
        assert set(proposal["booking"]) == PRIVATE_KEYS
        refused = failed(
            w,
            "propose_booking",
            {
                "workspace_id": vacation,
                "booking_type": sick,
                "resources": [{"id": anna}],
                "start": "2027-01-04",
                "end": "2027-01-04",
            },
            user=ADMIN,
        )
        assert refused["code"] == "ai.proposal_private"
        colliding = read(
            "propose_booking",
            {
                "workspace_id": vacation,
                "booking_type": w.types["vacation"]["Vacation"],
                "resources": [{"id": anna}],
                "start": "2026-12-16",
                "end": "2026-12-16",
            },
        )
        assert colliding["check"]["ok"] is False
        for item in colliding["check"]["errors"]:
            assert booking not in json.dumps(item)
        assert any(item["params"] == {} for item in colliding["check"]["errors"]), colliding["check"]
        for answer in answers:
            clean(answer)


def test_a_quota_that_counts_a_private_type_stays_out_of_a_proposals_check(db: Database) -> None:
    """A quota of vacation and sick days counts health data; `propose_booking`'s check leaves its usage
    and its warnings out, as `my_balances` does."""
    with mcp_world(db) as w:
        vacation = w.workspaces["vacation"]["id"]
        anna = w.resources["vacation"]["Anna Schmidt"]
        sick, leave = w.types["vacation"]["Sick leave"], w.types["vacation"]["Vacation"]
        quota = {
            "workspace_id": vacation,
            "name": "Absence days",
            "booking_type_ids": [leave, sick],
            "unit": "days",
            "per": "resource",
            "period": "year",
            "allowance": 30,
        }
        made = api(w, "POST", "/v1/quotas", quota, status=201)["id"]
        body = {
            "booking_type_id": sick,
            "start": "2027-01-04T00:00:00+01:00",
            "end": "2027-01-06T00:00:00+01:00",
            "resources": [{"resource_id": anna}],
        }
        api(w, "POST", "/v1/bookings", body, status=201)
        args = {
            "workspace_id": vacation,
            "booking_type": leave,
            "resources": [{"id": anna}],
            "start": "2027-01-11",
            "end": "2027-01-11",
        }
        check = ok(w, "propose_booking", args, user=ADMIN)["check"]
        assert made not in json.dumps(check) and "Absence days" not in json.dumps(check), check


def test_a_quota_shows_the_periods_that_tell_nothing_of_a_private_type(db: Database) -> None:
    """Sick leave counted until the end of 2026: that year stays out, the next one is as any other, but for a person
    with a grant that lasts from one into the other."""
    with mcp_world(db) as w:
        anna, ben = (w.resources["vacation"][name] for name in ("Anna Schmidt", "Ben Okafor"))
        vacation = w.workspaces["vacation"]["id"]
        sick, leave = w.types["vacation"]["Sick leave"], w.types["vacation"]["Vacation"]
        quota = {
            "workspace_id": vacation,
            "name": "Absence days",
            "booking_type_ids": [leave, sick],
            "unit": "days",
            "per": "resource",
            "period": "year",
            "allowance": 1,
            "on_exceed": "warn",
        }
        made = api(w, "POST", "/v1/quotas", quota, status=201)["id"]
        with w.env.scheduler.session("acme", User(id=ADMIN)) as s:
            alone = QuotaPatch(booking_type_ids=[uuid.UUID(leave)])
            s.quotas.update(uuid.UUID(made), alone, counts_from=date(2027, 1, 1))

        def proposed(first: str, last: str, who: str = anna) -> tuple[list[str], list[Any]]:
            args = {
                "workspace_id": vacation,
                "booking_type": leave,
                "resources": [{"id": who}],
                "start": first,
                "end": last,
            }
            check = ok(w, "propose_booking", args, user=ADMIN)["check"]
            exceeded = [item["params"].get("period_start") for item in check["warnings"] if "quota" in item["code"]]
            return [line["period_start"] for line in check["usage"] if line["quota_id"] == made], exceeded

        assert proposed("2026-12-21", "2026-12-22") == ([], [None])
        assert proposed("2027-01-11", "2027-01-12") == (["2027-01-01"], ["2027-01-01"])

        def balances() -> list[str]:
            return [b["quota"] for b in ok(w, "my_balances", {"workspace_id": vacation}, user=ADMIN)["balances"]]

        api(w, "PATCH", f"/v1/resources/{anna}", {"user_id": ADMIN})
        assert "Absence days" not in balances()
        w.env.clock.at = datetime(2027, 1, 11, 9, tzinfo=UTC)
        assert "Absence days" in balances()
        for who, seen in ((ben, True), (anna, False)):
            grant = {"subject": who, "amount": 0.5, "valid_from": "2026-12-01", "valid_until": "2027-01-31"}
            api(w, "POST", f"/v1/quotas/{made}/grants", grant, status=201)
            assert ("Absence days" in balances()) is seen
            assert proposed("2027-01-12", "2027-01-13") == ((["2027-01-01"], ["2027-01-01"]) if seen else ([], [None]))
            assert proposed("2027-01-12", "2027-01-13", ben) == ([], [None])


def test_private_fields_stay_out_of_every_tool_even_for_the_admin(db: Database) -> None:
    """Values of fields marked private, a resource's or a booking's, reach no assistant, whoever asks: the admin, who
    sees them in the app, gets them from no tool, and can't find a resource by one."""
    with mcp_world(db) as w:
        vacation = w.workspaces["vacation"]["id"]
        leave = w.types["vacation"]["Vacation"]
        anna = w.resources["vacation"]["Anna Schmidt"]
        person = api(w, "GET", f"/v1/resources/{anna}")
        kind = api(w, "GET", f"/v1/resource-types/{person['resource_type_id']}")
        home = {"key": "home", "label": "Home address", "type": "text", "private": True}
        desk = {"key": "desk", "label": "Desk", "type": "text"}
        defs = [*kind["field_defs"], home, desk]
        api(w, "PATCH", f"/v1/resource-types/{kind['id']}", {"field_defs": defs})
        values = {**person["fields"], "home": "SECRET-FIELD", "desk": "D 12"}
        api(w, "PATCH", f"/v1/resources/{anna}", {"fields": values})
        assert api(w, "GET", f"/v1/resources/{anna}")["fields"]["home"] == "SECRET-FIELD"  # the admin sees it there
        note = {"key": "note", "label": "Note", "type": "text", "private": True}
        api(w, "PATCH", f"/v1/booking-types/{leave}", {"field_defs": [note]})
        body = {
            "booking_type_id": leave,
            "start": "2026-12-16T00:00:00+01:00",
            "end": "2026-12-17T00:00:00+01:00",
            "resources": [{"resource_id": anna}],
            "fields": {"note": "SECRET-FIELD"},
        }
        booking = api(w, "POST", "/v1/bookings", body, status=201)["id"]
        assert api(w, "GET", f"/v1/bookings/{booking}")["fields"] == {"note": "SECRET-FIELD"}

        here, week = {"workspace_id": vacation}, {"from": "2026-12-14", "to": "2026-12-21"}
        [found] = ok(w, "find_resources", {**here, "query": "anna schmidt"}, user=ADMIN)["resources"]
        assert "home" not in found["fields"] and found["fields"]["desk"] == "D 12"
        by_desk = ok(w, "find_resources", {**here, "field": "desk", "value": "D 12"}, user=ADMIN)
        assert [r["id"] for r in by_desk["resources"]] == [anna]
        for value in ("SECRET-FIELD", "None", "", None):  # a private field answers as one that isn't there
            asked = {**here, "query": "anna schmidt", "value": value}
            by_home = ok(w, "find_resources", {**asked, "field": "home"}, user=ADMIN)
            assert by_home == ok(w, "find_resources", {**asked, "field": "no_such_field"}, user=ADMIN), value
        for value in ("SECRET-FIELD", "None"):  # "None" is no value either
            by_home = ok(w, "find_resources", {**here, "field": "home", "value": value}, user=ADMIN)
            assert by_home["resources"] == [], value

        propose = {**here, "booking_type": leave, "resources": [{"id": anna}], "start": "2026-12-16"}
        calls: list[tuple[str, dict[str, Any]]] = [
            ("list_workspaces", {}),
            ("describe_workspace", here),
            ("find_resources", here),
            ("get_schedule", {**here, **week}),
            ("find_free_time", {**here, **week, "resource_ids": [anna], "length": "P1D", "booking_type_id": leave}),
            ("my_bookings", {"from": "2026-12-01T00:00:00Z", "to": "2027-01-31T00:00:00Z"}),
            ("my_balances", here),
            ("approvals_waiting", {}),
            ("propose_booking", propose),  # on the booking itself: its check names the conflict
            ("propose_cancellation", {"booking_id": booking}),
        ]
        assert {name for name, _ in calls} == {tool.name for tool in TOOLS}
        answers = {name: ok(w, name, args, user=ADMIN) for name, args in calls}
        assert booking in {b["id"] for b in answers["get_schedule"]["bookings"]}
        assert booking in {b["id"] for b in answers["my_bookings"]["bookings"]}
        assert answers["propose_booking"]["check"]["ok"] is False
        for answer in answers.values():
            clean(answer)
