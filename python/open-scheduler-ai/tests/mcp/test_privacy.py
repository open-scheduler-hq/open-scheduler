"""Privacy through MCP (M9 spec §2.8, §5.3; part D plan, Review Focus 2): the organization's admin, who may see every
private booking, still gets a private type's bookings in the private shape from every tool; another workspace sees
them as load only; a quota counting the type is left out; nothing names the type, its description or its fields."""

import json
from typing import Any

from open_scheduler.storage import Database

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
    """Review M9D I4: a quota of vacation and sick days counts health data; `propose_booking`'s check leaves its usage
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
