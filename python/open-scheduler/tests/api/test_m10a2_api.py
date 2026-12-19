"""M10's engine features over HTTP (M10 spec §3.4–3.9): unique and `resource` fields, the resource types a booking type
books, rules limited to resources, and resources active until a date."""

import uuid

from fastapi.testclient import TestClient

from .build import at, call, create, error_items, lab


def test_a_unique_field_refuses_a_value_another_resource_holds(client: TestClient) -> None:
    serial = {"key": "serial", "label": "Serial", "type": "text", "unique": True}
    kind = create(client, "/resource-types", {"name": "Instrument", "field_defs": [serial]})["id"]
    create(client, "/resources", {"resource_type_id": kind, "name": "One", "fields": {"serial": "SN-1"}})
    response = client.post(
        "/v1/resources", json={"resource_type_id": kind, "name": "Two", "fields": {"serial": "sn-1"}}
    )
    assert error_items(response) == [("field.not_unique", ["fields", "serial"])]


def test_a_resource_field_names_a_resource_of_the_tenant(client: TestClient) -> None:
    lead = {"key": "lead", "label": "Lead", "type": "resource"}
    kind = create(client, "/resource-types", {"name": "Member", "field_defs": [lead]})["id"]
    ann = create(client, "/resources", {"resource_type_id": kind, "name": "Ann"})["id"]
    lea = create(client, "/resources", {"resource_type_id": kind, "name": "Lea", "fields": {"lead": ann}})
    assert lea["fields"] == {"lead": ann}
    unknown = str(uuid.uuid4())
    response = client.post("/v1/resources", json={"resource_type_id": kind, "name": "Ben", "fields": {"lead": unknown}})
    assert error_items(response) == [("reference.not_found", ["fields", "lead"])]


def test_a_booking_type_books_its_resource_types_only(client: TestClient) -> None:
    room = lab(client, "Rooms")
    other = create(client, "/resource-types", {"name": "Device"})["id"]
    call(client, "PATCH", f"/booking-types/{room.booking_type}", {"resource_type_ids": [other]}, status=200)
    body = {
        "booking_type_id": room.booking_type,
        "start": at(9),
        "end": at(10),
        "resources": [{"resource_id": room.resource}],
    }
    assert error_items(client.post("/v1/bookings", json=body)) == [
        ("booking.resource_type", ["resources", 0, "resource_id"])
    ]


def test_two_limited_rules_of_a_kind_may_not_share_a_resource(client: TestClient) -> None:
    room = lab(client)
    rules = [
        {"kind": "notice", "min": "PT1H", "resource_ids": [room.resource]},
        {"kind": "notice", "min": "PT2H", "resource_ids": [room.resource]},
    ]
    response = client.patch(f"/v1/booking-types/{room.booking_type}", json={"rules": rules})
    assert error_items(response) == [("value.invalid", ["rules", 1, "resource_ids"])]


def test_the_timeline_leaves_out_a_retired_resource_unless_asked(client: TestClient) -> None:
    room = lab(client)
    call(client, "PATCH", f"/resources/{room.resource}", {"active_until": "2026-12-14"}, status=200)
    later = {"from": at(0, day=17), "to": at(0, day=18)}

    def shown(**params: str) -> list[str]:
        view = call(client, "GET", f"/workspaces/{room.workspace}/timeline", params={**later, **params}, status=200)
        return [r["id"] for r in view["resources"]]

    assert shown() == []
    assert shown(include_inactive="true") == [room.resource]
    assert call(client, "GET", f"/resources/{room.resource}", status=200)["active_until"] == "2026-12-14"
