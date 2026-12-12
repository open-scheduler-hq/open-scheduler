"""A resource type's capacity unit in more than one language, each with an optional singular."""

from typing import Any

import pytest
from pydantic import ValidationError

from open_scheduler.hooks import User
from open_scheduler.schemas import ResourceTypeIn, ResourceTypeOut, ResourceTypePatch, UnitText
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.validation import body_issues

SEATS: dict[str, Any] = {"en": {"one": "seat", "other": "seats"}, "de": {"one": "Platz", "other": "Plätze"}}


def texts(read: ResourceTypeOut) -> dict[str, dict[str, str | None]]:
    return {tag: {"one": text.one, "other": text.other} for tag, text in read.capacity_unit_texts.items()}


def make(s: SchedulerSession, **more: Any) -> ResourceTypeOut:
    return s.resource_types.create(ResourceTypeIn.model_validate({"name": "Room", **more}))


def change(s: SchedulerSession, read: ResourceTypeOut, unit: Any) -> ResourceTypeOut:
    return s.resource_types.update(read.id, ResourceTypePatch.model_validate({"capacity_unit": unit}))


def test_a_plain_string_means_itself_in_every_language(s: SchedulerSession) -> None:
    made = make(s, capacity_unit="seats")
    assert (made.capacity_unit, made.capacity_unit_texts) == ("seats", {})
    assert make(s, capacity_unit="units").capacity_unit_texts == {}  # also what the default reads in English


def test_the_default_unit_is_in_english_and_german(s: SchedulerSession) -> None:
    made = make(s)
    assert made.capacity_unit == "units"
    assert texts(made) == {"en": {"one": "unit", "other": "units"}, "de": {"one": None, "other": "Stück"}}


def test_a_unit_by_language_with_and_without_a_singular(s: SchedulerSession) -> None:
    made = make(s, capacity_unit=SEATS)
    assert (made.capacity_unit, texts(made)) == ("seats", SEATS)
    assert s.resource_types.get(made.id) == made
    plain = make(s, capacity_unit={"de": "Stück", "en": {"other": "pieces", "one": "piece"}})
    assert plain.capacity_unit == "pieces"  # English, wherever it stands
    assert plain.capacity_unit_texts["de"] == s.resource_types.get(plain.id).capacity_unit_texts["de"]
    assert plain.capacity_unit_texts["de"].one is None
    french = make(s, capacity_unit={"fr": "places", "it": "posti"})
    assert french.capacity_unit == "places"  # without English, the first


def test_a_unit_reads_in_the_readers_language_or_as_the_one_text_there_is(s: SchedulerSession) -> None:
    seats = make(s, capacity_unit=SEATS)
    assert seats.unit_label("de-DE") == "Plätze"
    assert seats.unit_label("en") == seats.unit_label("fr") == "seats"
    assert make(s, capacity_unit="%").unit_label("de") == "%"
    assert make(s, capacity_unit={"de": "Plätze"}).unit_label("en") == "Plätze"


def test_an_update_replaces_the_unit_and_its_languages(s: SchedulerSession) -> None:
    made = make(s, capacity_unit="seats")
    both = change(s, made, SEATS)
    assert (both.capacity_unit, texts(both)) == ("seats", SEATS)
    assert change(s, both, "seats") == both  # what a reader of `capacity_unit` sends back keeps the languages
    english = change(s, both, {"en": "seats"})
    assert (english.capacity_unit, texts(english)) == ("seats", {"en": {"one": None, "other": "seats"}})
    other = change(s, both, "%")
    assert (other.capacity_unit, other.capacity_unit_texts) == ("%", {})


@pytest.mark.parametrize(
    ("unit", "path"),
    [
        ("", ["capacity_unit"]),
        ("x" * 21, ["capacity_unit"]),
        (5, ["capacity_unit"]),
        ({}, ["capacity_unit"]),
        ({"en": ""}, ["capacity_unit", "en", "other"]),
        ({"en": {"other": "", "one": "unit"}}, ["capacity_unit", "en", "other"]),
        ({"en": {"one": "unit"}}, ["capacity_unit", "en", "other"]),
        ({"en": {"other": "units", "one": "x" * 21}}, ["capacity_unit", "en", "one"]),
        ({"en": {"other": "units", "few": "units"}}, ["capacity_unit", "en", "few"]),
        ({"en": "a\x00b"}, ["capacity_unit", "en", "other"]),
    ],
)
def test_a_wrong_unit_is_refused_where_it_is_wrong(unit: object, path: list[str]) -> None:
    body = {"name": "Room", "capacity_unit": unit}
    with pytest.raises(ValidationError) as error:
        ResourceTypeIn.model_validate(body)
    assert [list(issue.path) for issue in body_issues(error.value, body)] == [path]


def test_a_wrong_language_is_refused() -> None:
    with pytest.raises(ValidationError):
        ResourceTypeIn.model_validate({"name": "Room", "capacity_unit": {"english": "seats"}})
    with pytest.raises(ValidationError):
        ResourceTypePatch.model_validate({"capacity_unit": None})


def test_python_callers_may_pass_unit_texts(s: SchedulerSession) -> None:
    unit = {"en": UnitText(one="seat", other="seats"), "de": "Plätze"}
    made = s.resource_types.create(ResourceTypeIn(name="Room", capacity_unit=unit))
    assert texts(made)["en"] == {"one": "seat", "other": "seats"}


def test_an_export_keeps_the_languages_and_applies_back(scheduler: Scheduler) -> None:
    """Exported as a template takes it: the short form where there is no singular, a plain string as itself (also one
    that says "units"), the default left out."""
    from open_scheduler.schemas import NodeIn, ResourceIn, TemplateApplyIn, WorkspaceIn

    units: list[Any] = [{"en": {"one": "seat", "other": "seats"}, "de": "Plätze"}, "units", "h/day", None]
    with scheduler.session("acme", User(id="alice")) as s:
        workspace = s.workspaces.create(WorkspaceIn(name="Rooms"))
        for number, unit in enumerate(units):
            made = make(s, **({} if unit is None else {"capacity_unit": unit}))
            placed = s.resources.create(ResourceIn(resource_type_id=made.id, name=f"Room {number}"))
            s.nodes.create(workspace.id, NodeIn(resource_id=placed.id))
        document = s.templates.export(workspace.id, resources=True)
        assert [kind.get("capacity_unit") for kind in document["resource_types"]] == units
        german = s.templates.export(workspace.id, locale="de")
        assert [kind.get("capacity_unit") for kind in german["resource_types"]] == [
            units[0],
            {"de": "units"},
            {"de": "h/day"},
            None,
        ]
    with scheduler.session("other", User(id="alice")) as s:
        applied = s.templates.apply(TemplateApplyIn(template=document, locale="de"))
        again = s.templates.export(applied.workspace.id, resources=True)
        assert [kind.get("capacity_unit") for kind in again["resource_types"]] == units
