"""The checks of a setup's answer (M9 spec §3.3), in order: one JSON object with a
template and a summary; no `id` or `external_id`; `check_document`; `describe`; a dry run as the person. Each failure
is `Failed` with the API's codes and paths, never an exception."""

import copy
import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest

from open_scheduler.hooks import User
from open_scheduler.service import SchedulerSession
from open_scheduler.storage import Database
from open_scheduler_ai.setup.checks import MAX_SUMMARY, Checked, Failed, check_answer
from open_scheduler_ai.testing import FakeProvider

from ..helpers import ADMIN, Env, client_for

LAB: dict[str, Any] = json.loads(
    (Path(__file__).parents[3] / "open-scheduler" / "tests" / "templates" / "lab.json").read_text()
)


def lab(**changes: Any) -> dict[str, Any]:
    document = copy.deepcopy(LAB)
    document.pop("bookings", None)
    document.update(changes)
    return document


@pytest.fixture
def env(db: Database) -> Iterator[Env]:
    with client_for(db, fake=FakeProvider()) as found:
        yield found


def check(env: Env, data: object, *, samples: bool = False) -> Checked | Failed:
    with env.scheduler.session("acme", User(id=ADMIN)) as person:
        return check_answer(data, person=person, locale="en", samples=samples)


def paths(found: Checked | Failed) -> list[tuple[str, list[Any], Any]]:
    assert isinstance(found, Failed)
    return [(e["code"], e["path"], e["params"].get("reason")) for e in found.errors]


def test_a_good_answer_passes_with_its_summary_and_warnings(env: Env) -> None:
    found = check(env, {"template": lab(), "summary": "  A lab.\nThree microscopes. ", "extra": 1})
    assert isinstance(found, Checked)
    assert (found.template, found.summary, found.warnings) == (lab(), "A lab.\nThree microscopes.", [])


def test_a_long_summary_is_cut_and_html_is_kept_as_text(env: Env) -> None:
    found = check(env, {"template": lab(), "summary": "<b>" + "x" * 2000})
    assert isinstance(found, Checked) and len(found.summary) == MAX_SUMMARY and found.summary.startswith("<b>x")


@pytest.mark.parametrize(
    ("data", "expected"),
    [
        ({"template": [], "summary": "s"}, [("value.invalid", ["template"], "dict_type")]),
        ({"template": "lab", "summary": "s"}, [("value.invalid", ["template"], "dict_type")]),
        ({"summary": "s"}, [("value.required", ["template"], None)]),
        ({"template": {}}, [("value.required", ["summary"], None)]),
        ({"template": {}, "summary": "  "}, [("value.required", ["summary"], None)]),
        ({"template": {}, "summary": 5}, [("value.invalid", ["summary"], "string_type")]),
    ],
)
def test_the_answers_shape(env: Env, data: dict[str, Any], expected: list[Any]) -> None:
    assert paths(check(env, data)) == expected


def test_ids_anywhere_an_item_matches_a_record_are_refused(env: Env) -> None:
    document = lab()
    document["resource_types"][0]["external_id"] = "products.instrument"
    document["resources"][1]["id"] = "0193b6d0-0000-7000-8000-000000000001"
    document["booking_types"][0]["external_id"] = "x"
    assert paths(check(env, {"template": document, "summary": "s"})) == [
        ("value.invalid", ["template", "resource_types", 0, "external_id"], "ai_ids"),
        ("value.invalid", ["template", "resources", 1, "id"], "ai_ids"),
        ("value.invalid", ["template", "booking_types", 0, "external_id"], "ai_ids"),
    ]


def test_people_the_model_named_on_resources_are_refused(env: Env) -> None:
    """A resource's `user_id` or a principals field (a qualified-users list) names people by
    ids the model made up, and the preview doesn't show them, so the admin would create them unseen."""
    document = lab()
    document["resources"][0]["user_id"] = "alice"
    document["resources"][1]["fields"] = {"qualified": [{"kind": "user", "id": "bob"}]}
    document["resources"][2]["fields"] = {"qualified": []}  # nobody named: fine
    assert paths(check(env, {"template": document, "summary": "s"})) == [
        ("value.invalid", ["template", "resources", 0, "user_id"], "ai_ids"),
        ("value.invalid", ["template", "resources", 1, "fields", "qualified"], "ai_ids"),
    ]


def test_groups_the_model_named_in_a_quota_are_refused(env: Env) -> None:
    """A quota per group (M8 spec §14.9) names the organization's groups by their ids, which only its admins know."""
    document = lab()
    kind = document["booking_types"][0]["ref"]
    made_up = {"name": "Hours", "booking_types": [{"$ref": kind}], "unit": "hours", "per": "group", "period": "week"}
    document["quotas"] = [{**made_up, "group_ids": ["lab-a"]}]
    assert paths(check(env, {"template": document, "summary": "s"})) == [
        ("value.invalid", ["template", "quotas", 0, "group_ids"], "ai_ids")
    ]
    document["quotas"] = [made_up]  # and without them it isn't a quota: the dry run says so, for another try
    [(code, path, reason)] = paths(check(env, {"template": document, "summary": "s"}))
    assert (code, path[-1], reason) in (("value.invalid", "group_ids", "groups_required"),)


def test_people_a_parameters_default_names_on_resources_are_refused(env: Env) -> None:
    """The same people through a parameter: its default is the model's too, and applying puts it in the field."""
    bob = {"kind": "user", "id": "bob"}
    document = lab()
    document["parameters"] = [
        *document.get("parameters", []),
        {"key": "people", "label": "People", "type": "principals", "default": [bob]},
        {"key": "who", "label": "Who", "type": "text", "default": "bob"},
    ]
    document["resources"][0]["fields"] = {"qualified": {"$param": "people"}}
    document["resources"][1]["fields"] = {"qualified": [{"kind": "user", "id": {"$param": "who"}}]}
    assert paths(check(env, {"template": document, "summary": "s"})) == [
        ("value.invalid", ["template", "resources", 0, "fields", "qualified"], "ai_ids"),
        ("value.invalid", ["template", "resources", 1, "fields", "qualified"], "ai_ids"),
    ]


def test_a_people_parameter_without_a_default_is_the_persons_to_fill_in(env: Env) -> None:
    document = lab()
    document["parameters"] = [
        *document.get("parameters", []),
        {"key": "people", "label": "People", "type": "principals"},
    ]
    document["resources"][0]["fields"] = {"qualified": {"$param": "people"}}
    assert isinstance(check(env, {"template": document, "summary": "s"}), Checked)


def test_a_principals_id_is_not_a_records_id(env: Env) -> None:
    document = lab(assignments=[{"preset": "viewer", "principal": {"kind": "group", "id": "lab-staff"}}])
    assert isinstance(check(env, {"template": document, "summary": "s"}), Checked)


def test_a_ref_to_nothing_and_a_param_naming_nothing_are_the_documents_errors(env: Env) -> None:
    document = lab(resources=[{"ref": "m1", "type": {"$ref": "nowhere"}, "name": {"$param": "nope"}}], tree=[])
    found = paths(check(env, {"template": document, "summary": "s"}))
    assert ("value.invalid", ["template", "resources", 0, "type"], "unknown_ref") in found
    assert any(path == ["template", "resources", 0, "name"] for _, path, _ in found)


def test_a_document_over_one_mib_is_refused(env: Env) -> None:
    document = lab(description="x" * 1_100_000)
    found = check(env, {"template": document, "summary": "s"})
    assert isinstance(found, Failed) and not found.final and found.errors


def test_a_dry_runs_conflict_is_repairable(env: Env) -> None:
    """A resource for a user another resource already is: the dry run's 409, at its place, for a repair."""
    kind = env.client.post("/v1/resource-types", json={"name": "Person"}).json()
    taken = {"name": "Someone", "resource_type_id": kind["id"], "user_id": "alice"}
    assert env.client.post("/v1/resources", json=taken).status_code == 201
    document = lab()
    document["resources"][0]["user_id"] = "alice"
    found = check(env, {"template": document, "summary": "s"})
    assert isinstance(found, Failed) and not found.final
    [failure] = found.errors
    assert failure["code"] != "ai.setup_failed" and failure["path"][:2] == ["template", "resources"]


def test_without_samples_bookings_are_dropped_before_the_checks(env: Env) -> None:
    document = copy.deepcopy(LAB)
    document["bookings"][0]["type"] = {"$ref": "nowhere"}  # would fail check_document
    found = check(env, {"template": document, "summary": "s"}, samples=False)
    assert isinstance(found, Checked) and "bookings" not in found.template


def test_a_dry_run_as_a_person_without_a_permission_is_final(env: Env) -> None:
    env.hooks.denied.add("role.assign")
    found = check(env, {"template": lab(), "summary": "s"})
    assert isinstance(found, Failed) and found.final and [e["code"] for e in found.errors] == ["forbidden"]


def test_checks_never_raise(env: Env) -> None:
    odd: dict[str, object] = {"parameters": [5, {"key": []}, {"default": 1}]}
    odd["resources"] = [{"fields": {"a": {"$param": []}}}]
    strange: tuple[object, ...] = (None, [], "x", 5, {"template": {"format": 2}, "summary": "s"}, {"template": {}})
    strange += ({"template": odd, "summary": "s"}, {"template": {**odd, "parameters": 5}, "summary": "s"})
    for data in strange:
        assert isinstance(check(env, data), Failed)


def test_the_session_is_the_persons(env: Env) -> None:
    with env.scheduler.session("acme", User(id=ADMIN)) as person:
        assert isinstance(person, SchedulerSession) and person.user.id == ADMIN
