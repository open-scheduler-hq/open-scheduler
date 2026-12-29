"""Quotas, grants, allowances, balances and recomputing over HTTP (M2 spec §6.6)."""

from typing import Any

from fastapi.testclient import TestClient

from .build import Lab, booking_body, call, create, error_items, problem


def office(client: TestClient) -> Lab:
    """A Berlin workspace whose one person works Monday to Friday, 09:00–17:00."""
    workspace = create(client, "/workspaces", {"name": "Team", "time_zone": "Europe/Berlin"})["id"]
    hours = [{"start": "09:00", "end": "17:00"}]
    days = {day: hours for day in ("mon", "tue", "wed", "thu", "fri")}
    calendar = create(client, "/calendars", {"name": "Office", "time_zone": "Europe/Berlin", "weeks": [{"days": days}]})
    person = create(client, "/resource-types", {"name": "Person", "calendar_id": calendar["id"]})["id"]
    alice = create(client, "/resources", {"resource_type_id": person, "name": "Alice"})["id"]
    create(client, f"/workspaces/{workspace}/nodes", {"resource_id": alice})
    vacation = create(client, "/booking-types", {"workspace_id": workspace, "name": "Vacation", "blocks": "everywhere"})
    return Lab(workspace, person, alice, vacation["id"])


def annual_leave(client: TestClient, team: Lab, **extra: Any) -> dict[str, Any]:
    body = {
        "workspace_id": team.workspace,
        "name": "Annual leave",
        "booking_type_ids": [team.booking_type],
        "unit": "days",
        "per": "resource",
        "period": "year",
        "allowance": 25,
        **extra,
    }
    return create(client, "/quotas", body)


def days(first: str, last_exclusive: str) -> tuple[str, str]:
    """Berlin midnights in winter, as UTC."""
    return f"{first}T00:00:00+01:00", f"{last_exclusive}T00:00:00+01:00"


def test_quotas_are_created_read_listed_patched_and_deleted(client: TestClient) -> None:
    team = office(client)
    quota = annual_leave(client, team, external_id="leave")
    assert (quota["allowance"], quota["year_start_month"], quota["on_exceed"]) == (25, 1, "reject")
    assert call(client, "GET", f"/quotas/{quota['id']}", status=200) == quota
    listed = call(client, "GET", "/quotas", status=200, params={"workspace_id": team.workspace})
    assert [q["id"] for q in listed["items"]] == [quota["id"]]
    by_external = call(
        client, "GET", "/quotas", status=200, params={"workspace_id": team.workspace, "external_id": "x"}
    )
    assert by_external["items"] == []
    changed = call(client, "PATCH", f"/quotas/{quota['id']}", {"allowance": 30, "year_start_month": 4}, status=200)
    assert (changed["allowance"], changed["year_start_month"]) == (30, 4)
    assert error_items(client.patch(f"/v1/quotas/{quota['id']}", json={"unit": "hours"})) == [
        ("value.invalid", ["unit"])
    ]
    assert error_items(client.patch(f"/v1/quotas/{quota['id']}", json={"year_start_month": True})) == [
        ("value.invalid", ["year_start_month"])
    ]
    call(client, "DELETE", f"/quotas/{quota['id']}", status=204)
    problem(client.get(f"/v1/quotas/{quota['id']}"), 404, "not_found")


def test_grants_and_allowances(client: TestClient) -> None:
    team = office(client)
    quota = annual_leave(client, team)["id"]
    grant = create(
        client,
        f"/quotas/{quota}/grants",
        {
            "subject": team.resource,
            "amount": 3,
            "valid_from": "2027-01-01",
            "valid_until": "2027-03-31",
            "note": "2026",
        },
    )
    assert (grant["amount"], grant["valid_until"], grant["note"]) == (3, "2027-03-31", "2026")
    assert call(client, "GET", f"/quota-grants/{grant['id']}", status=200) == grant
    listed = call(client, "GET", f"/quotas/{quota}/grants", status=200, params={"subject": team.resource})
    assert [g["id"] for g in listed["items"]] == [grant["id"]]
    changed = call(client, "PATCH", f"/quota-grants/{grant['id']}", {"amount": -2.5}, status=200)
    assert changed["amount"] == -2.5
    response = client.post(
        f"/v1/quotas/{quota}/grants", json={"subject": "nobody", "amount": 1, "valid_from": "2027-01-01"}
    )
    assert error_items(response) == [("reference.not_found", ["subject"])]
    call(client, "DELETE", f"/quota-grants/{grant['id']}", status=204)

    allowance = create(
        client, f"/quotas/{quota}/allowances", {"subject": team.resource, "amount": 15, "valid_from": "2027-01-01"}
    )
    assert call(client, "GET", f"/quota-allowances/{allowance['id']}", status=200) == allowance
    assert len(call(client, "GET", f"/quotas/{quota}/allowances", status=200)["items"]) == 1
    assert call(client, "PATCH", f"/quota-allowances/{allowance['id']}", {"amount": 16}, status=200)["amount"] == 16
    duplicate = client.post(
        f"/v1/quotas/{quota}/allowances", json={"subject": team.resource, "amount": 1, "valid_from": "2027-01-01"}
    )
    assert error_items(duplicate) == [("value.invalid", ["valid_from"])]
    call(client, "DELETE", f"/quota-allowances/{allowance['id']}", status=204)


def test_a_booking_beyond_the_quota_is_422_with_its_params(client: TestClient) -> None:
    team = office(client)
    quota = annual_leave(client, team, allowance=2)["id"]
    start, end = days("2027-01-04", "2027-01-06")
    create(client, "/bookings", booking_body(team, start, end))
    start, end = days("2027-01-06", "2027-01-07")
    refused = problem(client.post("/v1/bookings", json=booking_body(team, start, end)), 422, "validation_failed")
    [item] = refused["errors"]
    assert (item["code"], item["path"]) == ("quota.exceeded", ["resources", 0])
    assert item["params"] == {
        "quota_id": quota,
        "name": "Annual leave",
        "subject": team.resource,
        "unit": "days",
        "period_start": "2027-01-01",
        "period_end": "2027-12-31",
        "available": 2,
        "used": 3,
        "resource_id": team.resource,
        "resource_name": "Alice",
    }


def test_balances_and_recompute(client: TestClient) -> None:
    team = office(client)
    quota = annual_leave(client, team)["id"]
    start, end = days("2027-01-04", "2027-01-09")
    create(client, "/bookings", booking_body(team, start, end))
    balances = call(client, "GET", f"/quotas/{quota}/balances", status=200, params={"date": "2027-02-01"})
    assert balances["items"] == [
        {
            "subject": team.resource,
            "subject_name": None,
            "period_start": "2027-01-01",
            "period_end": "2027-12-31",
            "allowance": 25,
            "allowance_full": 25,
            "granted": 0,
            "deducted": 0,
            "used": 5,
            "requested": 0,
            "remaining": 20,
            "expiring": [],
            "carried_over": 0,
            "used_past": 0,
            "used_future": 5,  # the booking is still ahead
        }
    ]
    params = {"subject": [team.resource], "date": "2027-02-01", "limit": 1}
    assert len(call(client, "GET", f"/quotas/{quota}/balances", status=200, params=params)["items"]) == 1
    bad = client.get(f"/v1/quotas/{quota}/balances", params={"date": "2027-02-31"})
    assert error_items(bad) == [("value.invalid", ["date"])]
    done = call(
        client, "POST", f"/quotas/{quota}/recompute", {"subject": team.resource, "from": "2027-01-06"}, status=200
    )
    assert done == {"bookings": 1}
    assert call(client, "POST", f"/quotas/{quota}/recompute", status=200) == {"bookings": 1}


def test_a_dry_run_answers_the_usage(client: TestClient) -> None:
    team = office(client)
    quota = annual_leave(client, team)["id"]
    start, end = days("2027-12-30", "2028-01-06")
    response = client.post("/v1/bookings", params={"dry_run": "true"}, json=booking_body(team, start, end))
    assert response.status_code == 200, response.text
    assert [(u["quota_id"], u["period_start"], u["amount"]) for u in response.json()["usage"]] == [
        (quota, "2027-01-01", 2),
        (quota, "2028-01-01", 3),
    ]


def test_a_dry_run_says_what_the_booking_leaves(client: TestClient) -> None:
    """`remaining`: the subject's balance in the period after the write, as the balances would answer (M5 spec §3.5);
    an edit counts the stored booking once."""
    team = office(client)
    annual_leave(client, team)
    first, last = days("2027-01-04", "2027-01-07")  # Monday to Wednesday
    stored = create(client, "/bookings", booking_body(team, first, last))
    first, last = days("2027-01-11", "2027-01-13")
    dry = call(client, "POST", "/bookings", booking_body(team, first, last), status=200, params={"dry_run": "true"})
    assert [(u["amount"], u["remaining"]) for u in dry["usage"]] == [(2, 20)]
    first, last = days("2027-01-18", "2027-01-21")  # the stored three days, a fortnight later
    path, dry_run = f"/bookings/{stored['id']}", {"dry_run": "true"}
    moved = call(client, "PATCH", path, {"start": first, "end": last}, status=200, params=dry_run)
    assert [(u["amount"], u["remaining"]) for u in moved["usage"]] == [(3, 22)]
    first, last = days("2027-12-30", "2028-01-04")
    across = call(client, "POST", "/bookings", booking_body(team, first, last), status=200, params={"dry_run": "true"})
    assert [(u["period_start"], u["amount"], u["remaining"]) for u in across["usage"]] == [
        ("2027-01-01", 2, 20),
        ("2028-01-01", 1, 24),
    ]


def test_quota_dates_outside_the_years_2_to_9998_are_invalid(client: TestClient) -> None:
    """Periods and buckets are computed past their ends, which the years 1 and 9999 can't always hold: like booking
    times, quota dates stay within the years 2 to 9998, so a typo is a 422, never a 500 on every later booking."""
    team = office(client)
    quota = annual_leave(client, team, year_start_month=4)["id"]  # from April: 0001-02-01's year starts in the year 0
    for day in ("0001-02-01", "9999-01-01"):
        balances = client.get(f"/v1/quotas/{quota}/balances", params={"date": day})
        assert error_items(balances) == [("value.invalid", ["date"])], day
        assert balances.json()["errors"][0]["params"] == {"reason": "out_of_range"}
        grant = {"subject": team.resource, "amount": -1, "valid_from": day}
        assert error_items(client.post(f"/v1/quotas/{quota}/grants", json=grant)) == [("value.invalid", ["valid_from"])]
        allowance = {"subject": team.resource, "amount": 20, "valid_from": day}
        response = client.post(f"/v1/quotas/{quota}/allowances", json=allowance)
        assert error_items(response) == [("value.invalid", ["valid_from"])], day
        response = client.post(f"/v1/quotas/{quota}/recompute", json={"from": day})
        assert error_items(response) == [("value.invalid", ["from"])], day
    until = {"subject": team.resource, "amount": 1, "valid_from": "2026-01-01", "valid_until": "9999-01-01"}
    assert error_items(client.post(f"/v1/quotas/{quota}/grants", json=until)) == [("value.invalid", ["valid_until"])]
    grant = create(
        client, f"/quotas/{quota}/grants", {"subject": team.resource, "amount": 2, "valid_from": "2026-01-01"}
    )
    response = client.patch(f"/v1/quota-grants/{grant['id']}", json={"valid_until": "9999-01-01"})
    assert error_items(response) == [("value.invalid", ["valid_until"])]
    allowance = create(
        client, f"/quotas/{quota}/allowances", {"subject": team.resource, "amount": 20, "valid_from": "2026-01-01"}
    )
    response = client.patch(f"/v1/quota-allowances/{allowance['id']}", json={"valid_from": "9999-01-01"})
    assert error_items(response) == [("value.invalid", ["valid_from"])]

    # The first and the last dates work, and a deduction on the last one leaves bookings alone.
    create(client, f"/quotas/{quota}/grants", {"subject": team.resource, "amount": -1, "valid_from": "9998-12-31"})
    for day in ("0002-01-01", "9998-12-31"):
        call(client, "GET", f"/quotas/{quota}/balances", status=200, params={"date": day})
    call(client, "POST", "/bookings", booking_body(team, *days("2026-12-14", "2026-12-15")), status=201)


def test_the_settings_over_time_travel_as_json(client: TestClient) -> None:
    """M8 spec §4: `carry_over`'s cap and `pro_rate` come back as given, numbers as numbers; allowance rows say whether
    they're pro-rated; balances carry the full allowance; grants their `carried_from`."""
    team = office(client)
    quota = annual_leave(
        client,
        team,
        carry_over={"max": 5.5, "expires_after": "P3M"},
        pro_rate={"start_field": "joined", "part_time_days": 5},
        balances="own",
    )
    assert quota["carry_over"] == {"max": 5.5, "expires_after": "P3M"}
    assert quota["pro_rate"] == {
        "start_field": "joined",
        "end_field": None,
        "by": "full_months",
        "part_time_days": 5,
        "round": "half_or_more_up",
    }
    assert (quota["weight"], quota["balances"]) == ("time", "own")
    assert error_items(client.post("/v1/quotas", json={**quota_body(team), "carry_over": {"max": "5"}})) == [
        ("value.invalid", ["carry_over", "max"])
    ]
    row = create(
        client,
        f"/quotas/{quota['id']}/allowances",
        {"subject": team.resource, "amount": 20, "valid_from": "2027-01-01", "pro_rate": False},
    )
    assert row["pro_rate"] is False
    given = {"subject": team.resource, "amount": 2, "valid_from": "2027-01-01"}
    grant = create(client, f"/quotas/{quota['id']}/grants", given)
    assert grant["carried_from"] is None
    balances = call(client, "GET", f"/quotas/{quota['id']}/balances", status=200, params={"date": "2027-06-01"})
    [alice] = balances["items"]
    assert (alice["allowance"], alice["allowance_full"]) == (20, 20)


def quota_body(team: Lab) -> dict[str, Any]:
    return {
        "workspace_id": team.workspace,
        "name": "Other",
        "booking_type_ids": [team.booking_type],
        "unit": "days",
        "per": "resource",
        "period": "year",
    }
