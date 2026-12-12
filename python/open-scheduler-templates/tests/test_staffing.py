"""`templates.staffing` (M8 spec §8.3; part G plan, Task 4): projects as tentative-capable types with clients as
categories and budgets as part F makes them, open roles, and a person over capacity."""

from datetime import datetime
from typing import Any

import pytest

from open_scheduler.storage import Database

from .helpers import CLOCKS, LOCALES, apply, bookings, call, client_at, without_ids


@pytest.mark.parametrize("when", CLOCKS)
@pytest.mark.parametrize("locale", LOCALES)
def test_the_samples_stay_within_every_budget(db: Database, when: datetime, locale: str) -> None:
    """A fresh workspace's budgets aren't overrun by its own samples: no `quota.exceeded`, none below zero."""
    with client_at(db, when) as client:
        made = apply(client, "staffing", locale=locale)
        assert [w for w in made["warnings"] if w["code"] == "quota.exceeded"] == []
        params = {"workspace_id": made["workspace"]["id"]}
        for quota in call(client, "GET", "/quotas", status=200, params=params)["items"]:
            balance = call(client, "GET", f"/quotas/{quota['id']}/balances", status=200)["items"][0]
            assert balance["remaining"] >= 0, (quota["name"], balance)


@pytest.mark.parametrize("locale", LOCALES)
def test_it_applies_with_no_parameters(db: Database, locale: str) -> None:
    with client_at(db) as client:
        made = apply(client, "staffing", locale=locale)
        workspace = made["workspace"]
        assert workspace["name"] == ("Projektplanung" if locale == "de" else "Project staffing")
        person = call(client, "GET", f"/resource-types/{made['refs']['person']}", status=200)
        # In both languages whatever it was applied in, so each reader gets their own.
        assert (person["capacity_unit"], person["capacity_unit_texts"]) == (
            "h/day",
            {"en": {"one": None, "other": "h/day"}, "de": {"one": None, "other": "Std./Tag"}},
        )
        views = workspace["views"]
        assert (views["default"], views["range"], views["group_by"], views["utilization"]) == (
            "timeline",
            "month",
            "tree",
            "percent",
        )
        params = {"workspace_id": workspace["id"]}
        types = call(client, "GET", "/booking-types", status=200, params=params)["items"]
        projects = [t for t in types if t["tentative"]]
        assert sorted(t["category"] for t in projects) == ["Acme Corp", "Acme Corp", "Globex"]
        assert {(t["default_amount"], t["on_conflict"]) for t in projects} == {(4, "warn")}
        budgets = call(client, "GET", "/quotas", status=200, params=params)["items"]
        assert sorted(q["allowance"] for q in budgets) == [300, 400, 400]
        for quota in budgets:  # the app's `isBudget` (part F)
            assert (quota["per"], quota["unit"], quota["weight"], quota["period"]) == (
                "workspace",
                "working_hours",
                "share",
                "none",
            )
            assert len(quota["booking_type_ids"]) == 1
        tree = call(client, "GET", f"/workspaces/{workspace['id']}/nodes", status=200)
        groups = [n for n in tree if n["resource_id"] is None]
        assert sorted(sum(1 for n in tree if n["parent_id"] == g["id"]) for g in groups) == [2, 4, 4]
        for key in ("open_developer", "open_designer"):
            role = call(client, "GET", f"/resources/{made['refs'][key]}", status=200)
            assert (role["user_id"], role["external_id"]) == (None, f"templates.staffing.{key}")
        found = bookings(client, workspace["id"])
        assert sum(1 for b in found if b["tentative"]) == 3


def test_a_person_is_over_capacity(db: Database) -> None:
    with client_at(db) as client:
        made = apply(client, "staffing")
        params = {"from": "2027-03-15T00:00:00Z", "to": "2027-03-20T00:00:00Z"}
        read = call(client, "GET", f"/workspaces/{made['workspace']['id']}/utilization", status=200, params=params)
        (anna,) = [r for r in read["resources"] if r["resource_id"] == made["refs"]["anna"]]
        assert max(v["ratio"] or 0 for v in anna["values"]) > 1


def test_parameters_set_the_hours(db: Database) -> None:
    with client_at(db) as client:
        made = apply(client, "staffing", parameters={"hours_per_day": 6, "default_allocation": 3})
        assert call(client, "GET", f"/resources/{made['refs']['ben']}", status=200)["capacity"] == 6
        mobile = call(client, "GET", f"/booking-types/{made['refs']['mobile']}", status=200)
        assert mobile["default_amount"] == 3


@pytest.mark.parametrize("locale", LOCALES)
@pytest.mark.parametrize("clock", CLOCKS, ids=lambda c: f"{c:%a-%Y-%m-%d}")
def test_no_sample_is_left_out(db: Database, clock: datetime, locale: str) -> None:
    with client_at(db, clock) as client:
        made = apply(client, "staffing", locale=locale)
        assert len(bookings(client, made["workspace"]["id"], clock)) == 15


def test_an_export_applies_back_and_exports_the_same(db: Database) -> None:
    with client_at(db) as client:
        made = apply(client, "staffing")
        path = f"/workspaces/{made['workspace']['id']}/template"
        exported: Any = call(client, "GET", path, status=200, params={"resources": "true"})
        again = call(client, "POST", "/templates/apply", {"template": exported}, status=201)
        second = call(
            client, "GET", f"/workspaces/{again['workspace']['id']}/template", status=200, params={"resources": "true"}
        )
        assert without_ids(second) == without_ids(exported)
