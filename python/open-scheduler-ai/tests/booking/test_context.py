"""What the model is given for a booking (M9 spec §4.2, §2.8): the bookable
types and resources as the person, their own resource, at most 200 resources, today in the workspace's zone, and a
schema every provider holds."""

import json
import uuid
from datetime import UTC, datetime
from typing import Any, cast

import pytest
from pydantic import BaseModel

from open_scheduler.errors import Forbidden, NotFound
from open_scheduler.hooks import User
from open_scheduler.plugins import RuleKind, RuleViolation, hookimpl
from open_scheduler.schemas import BookingTypeIn, PluginRuleIn
from open_scheduler.storage import Database
from open_scheduler_ai.booking.context import MAX_RESOURCES, booking_context
from open_scheduler_ai.booking.prompt import ANSWER_SCHEMA, EXAMPLE_ANSWER, booking_request
from open_scheduler_ai.providers.base import conforms

from ..helpers import ADMIN
from .world import ANNA, World, world

NOW = datetime(2026, 12, 10, 9, 0, tzinfo=UTC)


def context(
    w: World,
    pack: str,
    user: str = ANNA,
    text: str = "",
    *,
    private_types: bool = False,
    now: datetime = NOW,
    locale: str = "en",
) -> Any:
    workspace = uuid.UUID(w.workspaces[pack]["id"])
    with w.env.scheduler.session("acme", User(id=user)) as session:
        return booking_context(session, workspace, text, private_types=private_types, now=now, locale=locale)


def test_a_member_sees_the_leave_types_and_no_other_users_person(db: Database) -> None:
    with world(db) as w:
        got = context(w, "vacation")
        assert [t.name for t in got.types] == ["Vacation", "Unpaid leave", "Training"]  # Sick leave is private
        assert {t.granularity for t in got.types} == {"half_day"}
        [own] = got.resources  # neither Ben's row nor a colleague's no one is linked to: their names stay here
        assert (own.name, own.yours, own.id) == ("Anna Schmidt", True, w.resources["vacation"]["Anna Schmidt"])
        assert got.own == own.id
        everyone = context(w, "vacation", user=ADMIN)
        assert len(everyone.resources) == 8 and everyone.own is None


def test_without_book_others_items_stay_and_other_peoples_rows_go(db: Database) -> None:
    """A row is a person's when its type has a row linked to someone in the workspace; the rest are items, which
    anyone who may book may book."""
    with world(db) as w:
        assert {r.name for r in context(w, "equipment").resources} == set(w.resources["equipment"])
        staffing = {r.name for r in context(w, "staffing").resources}
        everyone = {r.name for r in context(w, "staffing", user=ADMIN).resources}
        assert "Anna Schmidt" in staffing and "Ben Okafor" not in staffing and "Chiara Rossi" not in staffing
        assert {"Ben Okafor", "Chiara Rossi"} <= everyone


def test_a_type_of_people_keeps_its_rows_out_even_with_no_one_linked(db: Database) -> None:
    """The core's `people` flag (M3 spec §2.3) says whose rows are persons, before anyone is linked."""
    with world(db) as w:
        scope = w.resources["equipment"]["Confocal microscope"]
        kind = w.env.client.get(f"/v1/resources/{scope}").json()["resource_type_id"]
        assert w.env.client.patch(f"/v1/resource-types/{kind}", json={"people": True}).status_code == 200
        assert "Confocal microscope" not in {r.name for r in context(w, "equipment").resources}
        assert "Confocal microscope" in {r.name for r in context(w, "equipment", user=ADMIN).resources}


def test_a_private_type_is_sent_only_when_the_organization_includes_it(db: Database) -> None:
    with world(db) as w:
        assert "Sick leave" in [t.name for t in context(w, "vacation", private_types=True).types]


def test_a_resource_a_rule_refuses_is_marked_for_that_type(db: Database) -> None:
    with world(db) as w:
        scope = w.resources["equipment"]["Confocal microscope"]
        response = w.env.client.patch(
            f"/v1/resources/{scope}", json={"fields": {"qualified": [{"kind": "user", "id": "someone-else"}]}}
        )
        assert response.status_code == 200, response.text
        got = {r.name: r for r in context(w, "equipment").resources}
        assert got["Confocal microscope"].not_for == (w.types["equipment"]["Booking"],)
        assert got["Mass spectrometer"].not_for == ()


class NoParams(BaseModel):
    pass


class GatePlugin:
    """A rule kind that refuses everyone every resource it covers, and says so through `refused_resources`."""

    OPEN_SCHEDULER_NAME = "gate"
    OPEN_SCHEDULER_REQUIRES = ">=0.1.0.dev0,<0.2"

    @hookimpl
    def rule_kinds(self) -> list[RuleKind]:
        return [
            RuleKind(
                "gate.closed",
                NoParams,
                lambda check: [RuleViolation("gate.closed")],
                lambda check: check.resource_ids,
            )
        ]


def test_a_resource_a_plugin_rule_refuses_is_marked_for_that_type(db: Database) -> None:
    """A type with a plugin rule and no `allowed_users` rule is asked too (M10 spec §3.8)."""
    with world(db, plugins=[GatePlugin()]) as w:
        workspace = uuid.UUID(w.workspaces["equipment"]["id"])
        spectrometer = uuid.UUID(w.resources["equipment"]["Mass spectrometer"])
        closed = PluginRuleIn(kind="plugin", name="gate.closed", resource_ids=[spectrometer])
        with w.env.scheduler.session("acme", User(id=ADMIN)) as s:
            gated = s.booking_types.create(BookingTypeIn(workspace_id=workspace, name="Gated", rules=[closed]))
        got = {r.name: r for r in context(w, "equipment").resources}
        assert str(gated.id) in got["Mass spectrometer"].not_for
        assert str(gated.id) not in got["Confocal microscope"].not_for


def test_staffing_gives_day_types_with_tentative_and_a_default_amount_and_people_with_hours(db: Database) -> None:
    with world(db) as w:
        got = context(w, "staffing", user=ADMIN)
        relaunch = next(t for t in got.types if t.name == "Website relaunch")
        assert (relaunch.granularity, relaunch.tentative, relaunch.default_amount) == ("day", True, 4)
        anna = next(r for r in got.resources if r.name == "Anna Schmidt")
        assert (anna.capacity, anna.unit) == (8, "h/day")
        german = context(w, "staffing", user=ADMIN, locale="de-DE")
        assert next(r for r in german.resources if r.name == "Anna Schmidt").unit == "Std./Tag"
        laptops = next(r for r in context(w, "equipment", user=ADMIN).resources if r.name == "Laptops")
        assert laptops.capacity is not None and laptops.capacity > 1
        scope = next(r for r in context(w, "equipment", user=ADMIN).resources if r.name == "Confocal microscope")
        assert (scope.capacity, scope.unit) == (None, None)  # capacity 1, no amount to choose


def test_past_200_the_own_resource_then_name_matches_are_kept(db: Database) -> None:
    with world(db) as w:
        kind = w.env.client.post("/v1/resource-types", json={"name": "Scope"}).json()["id"]
        workspace = w.workspaces["equipment"]["id"]
        for n in range(1, 251):
            made = w.env.client.post("/v1/resources", json={"name": f"Microscope {n}", "resource_type_id": kind})
            assert made.status_code == 201, made.text
            node = w.env.client.post(f"/v1/workspaces/{workspace}/nodes", json={"resource_id": made.json()["id"]})
            assert node.status_code == 201, node.text
        got = context(w, "equipment", user=ADMIN, text="Microscope 237 tomorrow")
        assert len(got.resources) == MAX_RESOURCES
        assert got.resources[0].name == "Microscope 237"
        assert got.shortened == 250 + 6 - MAX_RESOURCES
        last = {r.name: r.id for r in got.resources}
        assert "Microscope 250" not in last  # ranked out by the text alone
        workspace_id = uuid.UUID(workspace)
        named = w.env.client.get("/v1/resources", params={"limit": 1000}).json()["items"]
        wanted = next(r["id"] for r in named if r["name"] == "Microscope 250")
        with w.env.scheduler.session("acme", User(id=ADMIN)) as session:
            kept = booking_context(session, workspace_id, "Microscope 237", private_types=False, now=NOW, keep=[wanted])
        assert kept.resources[0].id == wanted and len(kept.resources) == MAX_RESOURCES  # a tool names it (part D)


def test_today_is_the_workspaces_with_its_weekday_and_time(db: Database) -> None:
    with world(db) as w:
        got = context(w, "vacation", now=datetime(2026, 12, 10, 23, 30, tzinfo=UTC))
        request = booking_request(got, "tomorrow off", "de")
        [message] = request.messages
        facts = json.loads(message.text[: message.text.index("\n\n")])
        assert (facts["today"], facts["weekday"], facts["time"]) == ("2026-12-11", "Friday", "00:30")
        assert facts["locale"] == "de" and facts["workspace"] == {
            "name": "Vacation and absence",
            "time_zone": "Europe/Berlin",
        }
        assert message.text.count("tomorrow off") == 1 and "@" not in message.text
        assert (request.deadline, request.max_output_tokens, request.effort) == (30.0, 8000, "low")


def _objects(schema: object) -> list[dict[str, Any]]:
    """Every object schema inside `schema`, read back from its JSON so the walk is typed."""
    found: list[dict[str, Any]] = []

    def walk(item: Any) -> None:
        if isinstance(item, dict):
            node = cast(dict[str, Any], item)
            if node.get("type") == "object":
                found.append(node)
            for value in node.values():
                walk(value)
        elif isinstance(item, list):
            for value in cast(list[Any], item):
                walk(value)

    walk(json.loads(json.dumps(schema)))
    return found


def test_the_schema_keeps_to_what_every_provider_holds() -> None:
    text = json.dumps(ANSWER_SCHEMA)
    for keyword in ("minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems", "pattern", "format"):
        assert f'"{keyword}"' not in text, keyword
    for item in _objects(ANSWER_SCHEMA):
        assert item["additionalProperties"] is False
        assert sorted(item["required"]) == sorted(item["properties"])
    nothing: dict[str, Any] = {
        "booking_type": None,
        "resources": [],
        "start": None,
        "end": None,
        "start_half": None,
        "end_half": None,
        "repeat": None,
        "tentative": False,
        "description": None,
        "question": None,
        "choices": [],
    }
    assert conforms(nothing, ANSWER_SCHEMA)
    assert conforms(EXAMPLE_ANSWER, ANSWER_SCHEMA)


def test_a_viewer_and_another_tenants_workspace_are_refused(db: Database) -> None:
    with world(db) as w:
        workspace = uuid.UUID(w.workspaces["vacation"]["id"])
        w.env.hooks.denied.add("workspace.book")
        with pytest.raises(Forbidden):
            context(w, "vacation")
        w.env.hooks.denied.clear()
        with pytest.raises(NotFound), w.env.scheduler.session("globex", User(id=ADMIN)) as session:
            booking_context(session, workspace, "", private_types=False, now=NOW)


def test_a_prototype_is_never_offered(db: Database) -> None:
    """A prototype takes no bookings (M10 spec §3.6), so the model isn't told it may propose one."""
    with world(db) as w:
        workspace = uuid.UUID(w.workspaces["vacation"]["id"])
        with w.env.scheduler.session("acme", User(id=ADMIN)) as s:
            s.booking_types.create(BookingTypeIn(workspace_id=workspace, name="Pattern", kind="leave", prototype=True))
        assert "Pattern" not in [t.name for t in context(w, "vacation", user=ADMIN, private_types=True).types]
