"""`GET /v1/event-types` (M7 part H1 plan, decision 11): the event log's kinds, each with the actions its writes
append, for any signed-in user: what webhooks' and plugins' patterns can name (`<kind>.*`, `<kind>.<action>`). The
library's vocabulary, no tenant data: every tenant gets the same answer."""

from fastapi.testclient import TestClient

from open_scheduler.schemas import EVENT_ACTIONS

from .build import call, problem


def test_every_kind_is_listed_with_its_actions_in_order(client: TestClient) -> None:
    listed = call(client, "GET", "/event-types", status=200)
    assert listed == [{"kind": kind, "actions": list(actions)} for kind, actions in EVENT_ACTIONS.items()]
    assert {
        "kind": "booking",
        "actions": [
            *("created", "updated", "deleted", "approved", "declined", "cancelled", "stage_approved"),
            *("checked_out", "returned", "overdue"),
        ],
    } in listed
    assert {"kind": "role_assignment", "actions": ["created", "deleted"]} in listed
    assert {"kind": "approval_substitute", "actions": ["created", "deleted"]} in listed  # M8 spec §3.3


def test_the_event_types_need_a_signed_in_user(client: TestClient) -> None:
    problem(client.get("/v1/event-types", headers={"X-User": ""}), 401, "unauthenticated")
