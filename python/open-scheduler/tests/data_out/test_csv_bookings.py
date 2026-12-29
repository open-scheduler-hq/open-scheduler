"""The `csv` plugin's bookings export (M4 spec §11.1–§11.3): one row per booking and resource, the rows a list read
gives the user, titled in their language or by stable keys, refused past the row limit before anything is sent."""

import uuid
from collections.abc import Callable, Collection, Mapping
from typing import Any

import httpx2 as httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event

from open_scheduler.api import create_app
from open_scheduler.data_out.csv_plugin import CsvPlugin
from open_scheduler.hooks import AuthCheck, User
from open_scheduler.storage import Database

from ..api.build import at, call, create, error_items, problem
from .build import WEEK, export, minute, records, table, week
from .conftest import HeaderHooks

KEYS = [
    "booking_id",
    "workspace",
    "type",
    "status",
    "start",
    "end",
    "hours",
    "resource",
    "resource_type",
    "amount",
    "unit",
    "booked_for",
    "created_by",
    "description",
    "series_id",
    "created_at",
    "updated_at",
    "tentative",
    "booked_for_id",
    "created_by_id",
    "field.project",
    "field.hours",
    "field.phase",
    "field.note",
]
TITLES = [
    "Booking ID",
    "Workspace",
    "Booking type",
    "Status",
    "Start",
    "End",
    "Hours",
    "Resource",
    "Resource type",
    "Amount",
    "Unit",
    "Booked for",
    "Created by",
    "Description",
    "Series",
    "Created",
    "Updated",
    "Tentative",
    "Booked for (ID)",
    "Created by (ID)",
    "Project",
    "Planned hours",
    "Phase",
    "Note",
]
GERMAN = [
    "Buchungs-ID",
    "Arbeitsbereich",
    "Buchungsart",
    "Status",
    "Beginn",
    "Ende",
    "Stunden",
    "Ressource",
    "Ressourcentyp",
    "Menge",
    "Einheit",
    "Gebucht für",
    "Erstellt von",
    "Beschreibung",
    "Serie",
    "Erstellt am",
    "Geändert am",
    "Vorläufig",
    "Gebucht für (ID)",
    "Erstellt von (ID)",
    "Project",
    "Planned hours",
    "Phase",
    "Note",
]


def test_one_row_per_booking_and_resource_titled_in_english(client: TestClient) -> None:
    w = week(client)
    header, *_ = table(export(client, w))
    assert header == TITLES  # `project`, shared, is titled by Allocation, the first type by name
    rows = records(export(client, w))
    allocated_for = "Alice Liddell" if w.allocation["booked_for"] == "alice" else w.allocation["booked_for"] or ""
    assert rows == [
        {
            "Booking ID": w.early["id"],
            "Workspace": "Lab",
            "Booking type": "Booking",
            "Status": "Confirmed",
            "Start": "2026-12-14 09:00",
            "End": "2026-12-14 11:30",
            "Hours": "2.5",
            "Resource": "Microscope",
            "Resource type": "Lab device",
            "Amount": "1",  # the whole capacity: it gave no amount
            "Unit": "units",
            "Booked for": "Alice Liddell",  # the name of alice's person row
            "Created by": "Alice Liddell",
            "Description": 'Cells, "fixed"',
            "Series": "",
            "Created": minute(w.early["created_at"]),
            "Updated": minute(w.early["updated_at"]),
            "Tentative": "false",
            "Booked for (ID)": "alice",  # to join by: a name may change, and two people may have one
            "Created by (ID)": "alice",
            "Project": "'=cmd",  # guarded: a spreadsheet would run it
            "Planned hours": "",
            "Phase": "",
            "Note": "",
        },
        *[
            {
                "Booking ID": w.allocation["id"],
                "Workspace": "Lab",
                "Booking type": "Allocation",
                "Status": "Confirmed",
                "Start": "2026-12-14 13:00",
                "End": "2026-12-14 15:00",
                "Hours": "2",
                "Resource": resource,
                "Resource type": "Lab device",
                "Amount": "1",
                "Unit": "units",
                "Booked for": allocated_for,
                "Created by": "Alice Liddell",
                "Description": "",
                "Series": "",
                "Created": minute(w.allocation["created_at"]),
                "Updated": minute(w.allocation["updated_at"]),
                "Tentative": "true",
                "Booked for (ID)": w.allocation["booked_for"] or "",
                "Created by (ID)": "alice",
                "Project": "P-1",
                "Planned hours": "7.5",
                "Phase": "Analysis",  # the option's label
                "Note": "secret",
            }
            for resource in ("Microscope", "Camera")
        ],
    ]


def people(row: dict[str, str]) -> list[str]:
    return [row["booked_for"], row["created_by"], row["booked_for_id"], row["created_by_id"]]


def test_people_are_named_by_the_host_in_one_go_and_by_their_id_only_where_it_has_no_name(db: Database) -> None:
    """The people the list read names (`include=users`): whoever sees the booking sees them. A person row's name comes
    first, as for whom a booking is for since M4."""

    class Directory(HeaderHooks):
        def __init__(self) -> None:
            super().__init__()
            self.asked: list[list[str]] = []

        def get_users(self, tenant_id: str, user_ids: Collection[str]) -> Mapping[str, User]:
            self.asked.append(sorted(user_ids))
            known = {"bob": "Bob Ross", "nameless": ""}
            return {id: User(id=id, display_name=known[id]) for id in user_ids if id in known}

    hooks = Directory()
    client = TestClient(create_app(db, hooks=hooks, run_jobs=False), headers={"X-User": "bob"})
    w = week(client)
    for hour, whose in ((16, "nameless"), (17, "gone"), (18, "bob")):
        allocation = {"booking_type_id": w.lab.booking_type, "resources": [{"resource_id": w.lab.resource}]}
        create(client, "/bookings", {**allocation, "start": at(hour), "end": at(hour + 1), "booked_for": whose})
    hooks.asked.clear()
    rows = records(export(client, w, headers="keys"))
    assert hooks.asked == [["bob", "gone", "nameless"]]  # alice has a person row
    assert [people(row) for row in rows if row["type"] == "Booking"] == [
        ["Alice Liddell", "Bob Ross", "alice", "bob"],
        ["nameless", "Bob Ross", "nameless", "bob"],
        ["gone", "Bob Ross", "gone", "bob"],
        ["Bob Ross", "Bob Ross", "bob", "bob"],
    ]


def test_keys_give_stable_column_names_raw_values_and_no_guard(client: TestClient) -> None:
    w = week(client)
    header, first, second, _ = table(export(client, w, headers="keys"))
    assert header == KEYS
    assert first[KEYS.index("status")] == "confirmed"
    assert first[KEYS.index("field.project")] == "=cmd"
    assert second[KEYS.index("field.phase")] == "a"
    assert table(export(client, w, headers="keys", guard="true"))[1][KEYS.index("field.project")] == "'=cmd"


def project(response: Any) -> str:
    """The first row's project, under its key or its title."""
    header, first, *_ = table(response)
    return first[header.index("field.project" if "field.project" in header else "Project")]


@pytest.mark.parametrize("asked", [{"guard": "false"}, {"headers": "keys"}, {"headers": "keys", "guard": "false"}])
@pytest.mark.parametrize(
    "browser",
    [
        {"Cookie": "session=s"},
        {"Sec-Fetch-Site": "cross-site"},
        {"Sec-Fetch-Site": "same-site"},
        {"Sec-Fetch-Site": "none"},
    ],
    ids=["cookie", "cross-site", "same-site", "none"],
)
def test_the_guard_stays_on_for_a_request_a_browser_may_send_by_itself(
    client: TestClient, asked: dict[str, str], browser: dict[str, str]
) -> None:
    """A link can make a signed-in browser fetch a GET with its cookies: the guard comes off only for a request without
    cookies that no other site started (nor a link from outside the browser), as programs send them."""
    w = week(client)
    assert project(export(client, w, **asked)) == "=cmd"
    assert (
        project(
            client.get(
                "/v1/plugins/csv/bookings", params={"workspace_id": w.lab.workspace, **WEEK, **asked}, headers=browser
            )
        )
        == "'=cmd"
    )
    same_origin = {"Sec-Fetch-Site": "same-origin"}
    assert (
        project(
            client.get(
                "/v1/plugins/csv/bookings",
                params={"workspace_id": w.lab.workspace, **WEEK, **asked},
                headers=same_origin,
            )
        )
        == "=cmd"
    )


def test_german_titles_and_statuses(client: TestClient) -> None:
    w = week(client)
    create(
        client,
        "/bookings",
        {
            "booking_type_id": w.lab.booking_type,
            "start": at(16),
            "end": at(17),
            "resources": [{"resource_id": w.camera, "amount": 1}],
        },
    )
    header, *rows = table(export(client, w, locale="de"))
    assert header == GERMAN
    assert {row[3] for row in rows} == {"Bestätigt"}
    assert [row[0] for row in table(export(client, w, locale="de-AT"))] == [row[0] for row in [header, *rows]]
    assert table(export(client, w, locale="fr"))[0] == TITLES  # a language without texts: English


def test_times_are_in_the_workspace_zone_or_the_one_asked_for(client: TestClient) -> None:
    w = week(client, zone="Europe/Berlin")
    first = records(export(client, w))[0]
    assert (first["Start"], first["End"]) == ("2026-12-14 10:00", "2026-12-14 12:30")
    assert first["Created"] == minute(w.early["created_at"], "Europe/Berlin")
    new_york = records(export(client, w, time_zone="America/New_York"))[0]
    assert (new_york["Start"], new_york["End"]) == ("2026-12-14 04:00", "2026-12-14 06:30")


def test_semicolons_and_decimal_commas(client: TestClient) -> None:
    w = week(client)
    rows = table(export(client, w, delimiter="semicolon"), delimiter=";")
    assert rows[1][KEYS.index("hours")] == "2,5"
    assert rows[2][KEYS.index("field.hours")] == "7,5"
    assert table(export(client, w, delimiter="semicolon", decimal="point"), delimiter=";")[1][6] == "2.5"


def test_status_type_and_resource_filter_the_rows(client: TestClient) -> None:
    w = week(client)
    requested = create(
        client,
        "/booking-types",
        {"workspace_id": w.lab.workspace, "name": "Loan", "approval": "required"},
    )["id"]
    create(
        client,
        "/bookings",
        {"booking_type_id": requested, "start": at(16), "end": at(17), "resources": [{"resource_id": w.camera}]},
    )

    def ids(**params: object) -> list[str]:
        return [row["booking_id"] for row in records(export(client, w, headers="keys", **params))]

    assert len(ids()) == 4
    assert ids(status="confirmed") == [w.early["id"], w.allocation["id"], w.allocation["id"]]
    assert len(ids(status=["requested", "declined"])) == 1
    assert ids(booking_type_id=w.allocation_type) == [w.allocation["id"]] * 2
    camera = records(export(client, w, headers="keys", resource_id=w.camera, status="confirmed"))
    assert [(row["booking_id"], row["resource"]) for row in camera] == [(w.allocation["id"], "Camera")]
    assert len(ids(resource_id=[w.camera, w.lab.resource])) == 4


def test_more_resources_than_an_address_holds_go_in_a_body(client: TestClient) -> None:
    """`POST` is the same file as `GET` with its `resource_id`s: a page's hundreds of items are too long for a URL."""
    w = week(client)
    path = "/v1/plugins/csv/bookings"
    window = {"workspace_id": w.lab.workspace, **WEEK}

    def posted(*resources: str, **params: Any) -> httpx.Response:
        return client.post(path, params={**window, **params}, json={"resource_ids": list(resources)})

    asked = {"headers": "keys", "status": "confirmed"}
    camera = posted(w.camera, **asked)
    assert [(row["booking_id"], row["resource"]) for row in records(camera)] == [(w.allocation["id"], "Camera")]
    gone = [str(uuid.uuid4()) for _ in range(2_000)]  # 98,000 characters of a query: unknown ones have no rows
    both = [w.camera, w.lab.resource]
    assert posted(*gone, *both).content == export(client, w, resource_id=both).content
    named = export(client, w, locale="de").headers["content-disposition"]
    assert posted(*both, locale="de").headers["content-disposition"] == named
    # The formula guard stays on for a browser's cookies here too.
    browser = {"Cookie": "session=s"}
    answer = client.post(path, params={**window, "guard": "false"}, json={"resource_ids": both}, headers=browser)
    assert project(answer) == "'=cmd"


def test_a_body_names_at_least_one_resource(client: TestClient) -> None:
    w = week(client)
    path = "/v1/plugins/csv/bookings"
    params = {"workspace_id": w.lab.workspace, **WEEK}
    # None could be read as "all of them" as well as "nothing": it's refused.
    assert error_items(client.post(path, params=params, json={"resource_ids": []})) == [
        ("value.invalid", ["resource_ids"])
    ]
    too_many = [str(uuid.UUID(int=n)) for n in range(10_001)]
    assert error_items(client.post(path, params=params, json={"resource_ids": too_many})) == [
        ("value.invalid", ["resource_ids"])
    ]
    assert error_items(client.post(path, params=params, json={"resource_ids": [w.camera], "status": "x"})) == [
        ("value.invalid", ["status"])
    ]


def test_rows_are_in_order_of_start_whatever_order_the_bookings_were_made_in(client: TestClient) -> None:
    w = week(client)
    made = [
        create(
            client,
            "/bookings",
            {
                "booking_type_id": w.lab.booking_type,
                "start": at(hour, day=day),
                "end": at(hour + 1, day=day),
                "resources": [{"resource_id": w.camera}],
            },
        )["id"]
        for day, hour in ((16, 10), (14, 7))  # the later one first
    ]
    rows = [(row["booking_id"], row["resource"]) for row in records(export(client, w, headers="keys"))]
    assert rows == [
        (made[1], "Camera"),  # Dec 14, 07:00
        (w.early["id"], "Microscope"),  # 09:00
        (w.allocation["id"], "Microscope"),  # 13:00, its rows in the booking's order
        (w.allocation["id"], "Camera"),
        (made[0], "Camera"),  # Dec 16
    ]


def test_the_window_follows_the_list_rules(client: TestClient) -> None:
    w = week(client)
    path = "/v1/plugins/csv/bookings"
    assert error_items(client.get(path, params={"workspace_id": w.lab.workspace, "to": WEEK["to"]})) == [
        ("value.invalid", ["from"])
    ]
    assert error_items(client.get(path, params={"workspace_id": w.lab.workspace, "from": WEEK["from"]})) == [
        ("value.invalid", ["to"])
    ]
    too_long = {"workspace_id": w.lab.workspace, "from": "2026-01-01T00:00:00Z", "to": "2027-02-06T00:00:00Z"}
    assert error_items(client.get(path, params=too_long)) == [("time.window_too_large", ["to"])]
    naive = {"workspace_id": w.lab.workspace, "from": "2026-12-14T00:00:00", "to": WEEK["to"]}
    assert [code for code, _ in error_items(client.get(path, params=naive))] == ["time.missing_offset"]


def test_unknown_choices_are_refused_at_their_parameter(client: TestClient) -> None:
    w = week(client)
    for params, where in (
        ({"headers": "titles"}, "headers"),
        ({"delimiter": "tab"}, "delimiter"),
        ({"decimal": "dot"}, "decimal"),
        ({"guard": "maybe"}, "guard"),
        ({"status": "lost"}, "status"),
    ):
        items = error_items(export(client, w, **params))
        assert [(code, path[0]) for code, path in items] == [("value.invalid", where)], params
    assert error_items(export(client, w, time_zone="Mars/Olympus")) == [("time.unknown_zone", ["time_zone"])]


def test_a_viewer_gets_what_a_list_read_gives_them(client: TestClient, hooks: HeaderHooks) -> None:
    w = week(client)
    sick = create(
        client, "/booking-types", {"workspace_id": w.lab.workspace, "name": "Sick leave", "privacy": "private"}
    )
    create(
        client,
        "/bookings",
        {"booking_type_id": sick["id"], "start": at(16), "end": at(17), "resources": [{"resource_id": w.camera}]},
    )

    def private_to_bob(check: AuthCheck) -> bool:
        if check.user.id != "bob":
            return False
        private = check.booking is not None and check.booking.private
        return check.action == "booking.view_private" or (check.action == "booking.view" and private)

    hooks.refuse = private_to_bob
    bob = TestClient(client.app, headers={"X-User": "bob"})
    assert [row["type"] for row in records(export(client, w, headers="keys"))] == [
        "Booking",
        "Allocation",
        "Allocation",
        "Sick leave",
    ]
    seen = records(export(bob, w, headers="keys"))
    assert [row["type"] for row in seen] == ["Booking", "Allocation", "Allocation"]
    assert {row["field.note"] for row in seen} == {""}  # private: left out, as the list leaves it out
    assert {row["field.project"] for row in seen} == {"=cmd", "P-1"}


def test_past_the_row_limit_nothing_is_sent(db: Database, hooks: HeaderHooks) -> None:
    app = create_app(db, hooks, plugins=[CsvPlugin(max_rows=3)], load_entry_points=False, run_jobs=False)
    with TestClient(app, headers={"X-User": "alice"}) as limited:
        w = week(limited)
        assert len(records(export(limited, w))) == 3
        create(
            limited,
            "/bookings",
            {
                "booking_type_id": w.lab.booking_type,
                "start": at(16),
                "end": at(17),
                "resources": [{"resource_id": w.camera}],
            },
        )
        body = problem(export(limited, w), 422, "validation_failed")
        assert body["errors"] == [{"code": "csv.too_many_rows", "path": [], "params": {"max": 3}, "overridable": False}]


def test_the_limit_is_at_least_one_row() -> None:
    assert CsvPlugin().max_rows == 50_000
    with pytest.raises(ValueError, match="max_rows"):
        CsvPlugin(max_rows=0)


def test_the_file_is_a_named_csv_attachment(client: TestClient) -> None:
    w = week(client)
    response = export(client, w)
    table(response)
    assert response.headers["content-disposition"] == (
        'attachment; filename="Lab bookings 2026-12-14 2026-12-20.csv"; '
        "filename*=UTF-8''Lab%20bookings%202026-12-14%202026-12-20.csv"
    )
    german = export(client, w, locale="de", time_zone="America/New_York")
    assert german.headers["content-disposition"].startswith(
        'attachment; filename="Lab Buchungen 2026-12-13 2026-12-20.csv"'
    )


def test_signed_out_unknown_and_forbidden(client: TestClient, hooks: HeaderHooks) -> None:
    w = week(client)
    assert export(TestClient(client.app), w).status_code == 401
    problem(
        client.get("/v1/plugins/csv/bookings", params={"workspace_id": str(uuid.uuid4()), **WEEK}), 404, "not_found"
    )
    hooks.deny = {"workspace.view"}
    problem(export(client, w), 403, "forbidden")


def test_another_tenant_s_workspace_is_not_found(client: TestClient) -> None:
    w = week(client)
    globex = TestClient(client.app, headers={"X-User": "alice", "X-Tenant": "globex"})
    problem(export(globex, w), 404, "not_found")


def queries(db: Database, read: Callable[[], object]) -> int:
    """How many statements `read` runs."""
    count = 0

    def add(*_: object) -> None:
        nonlocal count
        count += 1

    event.listen(db.engine, "before_cursor_execute", add)
    try:
        read()
    finally:
        event.remove(db.engine, "before_cursor_execute", add)
    return count


def test_an_export_of_many_people_and_types_asks_no_more_often(client: TestClient, db: Database) -> None:
    """Names and types are read together: one at a time, a year of hundreds of people took thousands of queries."""
    place = create(client, "/workspaces", {"name": "Team"})["id"]
    person = create(client, "/resource-types", {"name": "Person"})["id"]

    def grow(first: int, last: int) -> None:
        for n in range(first, last):
            who = {"resource_type_id": person, "name": f"Person {n}", "user_id": f"user-{n}"}
            resource = create(client, "/resources", who)["id"]
            create(client, f"/workspaces/{place}/nodes", {"resource_id": resource})
            kind = create(client, "/booking-types", {"workspace_id": place, "name": f"Project {n}"})["id"]
            create(
                client,
                "/bookings",
                {
                    "booking_type_id": kind,
                    "start": at(9),
                    "end": at(10),
                    "resources": [{"resource_id": resource}],
                    "booked_for": f"user-{n}",
                },
            )

    def rows(path: str, **params: Any) -> list[dict[str, str]]:
        return records(client.get(f"/v1/plugins/csv/{path}", params={"workspace_id": place, **params}))

    grow(0, 2)
    quota = {"workspace_id": place, "name": "Days", "unit": "days", "per": "resource", "period": "year"}
    types = [
        t["id"] for t in call(client, "GET", "/booking-types", status=200, params={"workspace_id": place})["items"]
    ]
    days = create(client, "/quotas", {**quota, "booking_type_ids": types, "allowance": 5})["id"]
    mine = create(client, "/quotas", {**quota, "per": "user", "booking_type_ids": types, "allowance": 5})["id"]
    reads: list[Callable[[], object]] = [
        lambda: rows("bookings", **WEEK),
        lambda: rows("resources"),
        lambda: rows("balances", quota_id=days),
        lambda: rows("balances", quota_id=mine, **{"subject": [f"user-{n}" for n in range(people)]}),
        lambda: call(client, "GET", "/bookings", status=200, params={"workspace_id": place, **WEEK}),
    ]
    people = 2
    few = [queries(db, read) for read in reads]
    grow(2, 12)
    people = 12
    assert [queries(db, read) for read in reads] == few
    assert {(row["Resource"], row["Booked for"]) for row in rows("bookings", **WEEK)} == {
        (f"Person {n}", f"Person {n}") for n in range(12)
    }
    assert [row["Name"] for row in rows("resources")] == [f"Person {n}" for n in range(12)]
