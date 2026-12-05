"""Making a template's substitutions (M4 spec §13.1): `$param`, localized text, `$relative` and `$ref`, item by item,
into the API's input shapes."""

import uuid
from datetime import UTC, date, datetime
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from hypothesis import given
from hypothesis import strategies as st

from open_scheduler.errors import ValidationFailed
from open_scheduler.templates import Substitution, relative_time

BERLIN = ZoneInfo("Europe/Berlin")
ST_JOHNS = ZoneInfo("America/St_Johns")
ROOM = uuid.UUID("5f0c0d7e-1111-4222-8333-944455556666")


def substitution(**changes: Any) -> Substitution:
    values: dict[str, Any] = {
        "locale": "de-AT",
        "parameters": {"seats": 12, "site": "Erlangen"},
        "today": date(2027, 3, 27),
        "zone": BERLIN,
        "refs": {"room": ROOM},
        "known": frozenset({"room", "later"}),
    }
    values.update(changes)
    return Substitution(**values)


def test_params_become_their_values() -> None:
    made = substitution().item(
        {"name": {"$param": "site"}, "capacity": {"$param": "seats"}}, ("template", "resources", 0)
    )
    assert made == {"name": "Erlangen", "capacity": 12}


def test_a_param_not_given_leaves_its_property_and_list_element_out() -> None:
    value = {"name": "Room", "capacity": {"$param": "missing"}, "tags": ["a", {"$param": "missing"}, "b"]}
    assert substitution(parameters={"missing": None}).item(value, ("template", "resources", 0)) == {
        "name": "Room",
        "tags": ["a", "b"],
    }
    assert substitution(parameters={}).item(value, ("template", "resources", 0)) == {"name": "Room", "tags": ["a", "b"]}


def test_a_params_value_is_kept_as_given_even_when_it_looks_like_a_substitution() -> None:
    sneaky = {"$ref": "room", "label": {"en": "x"}}
    made = substitution(parameters={"extra": sneaky}).item(
        {"fields": {"x": {"$param": "extra"}}}, ("template", "resources", 0)
    )
    assert made == {"fields": {"x": {"$ref": "room", "label": {"en": "x"}}}}


def test_localized_text_at_text_keys_becomes_the_pick() -> None:
    value = {
        "name": {"en": "Room", "de": "Raum"},
        "description": {"en": "Big", "de-AT": "Groß"},
        "field_defs": [
            {
                "key": "kind",
                "label": {"fr": "Genre"},
                "type": "select",
                "options": [{"value": "a", "label": {"en": "A"}}],
            }
        ],
        "fields": {"name": {"en": "kept", "de": "as a value"}},
    }
    assert substitution().item(value, ("template", "resource_types", 0)) == {
        "name": "Raum",
        "description": "Groß",
        "field_defs": [{"key": "kind", "label": "Genre", "type": "select", "options": [{"value": "a", "label": "A"}]}],
        "fields": {"name": {"en": "kept", "de": "as a value"}},
    }


def test_a_ref_becomes_its_id() -> None:
    made = substitution().item(
        {"type": {"$ref": "room"}, "resources": [{"$ref": "room"}], "fields": {"room": {"$ref": "room"}}},
        ("template", "bookings", 0),
    )
    assert made == {"type": str(ROOM), "resources": [str(ROOM)], "fields": {"room": str(ROOM)}}


def test_a_ref_to_an_item_not_made_yet_is_ref_order() -> None:
    with pytest.raises(ValidationFailed) as caught:
        substitution().item({"name": "B", "parent": {"$ref": "later"}}, ("template", "calendars", 1))
    (issue,) = caught.value.issues
    assert (issue.code, issue.path, issue.params) == (
        "value.invalid",
        ("template", "calendars", 1, "parent"),
        {"reason": "ref_order"},
    )


def test_metadata_is_copied_as_it_is() -> None:
    metadata = {"a": {"$param": "seats"}, "name": {"en": "x"}, "when": {"$relative": {"days": 1}}}
    made = substitution().item({"name": "Room", "metadata": metadata}, ("template", "resources", 0))
    assert made == {"name": "Room", "metadata": metadata}
    assert made["metadata"] is not metadata


def test_relative_times_become_utc_iso_times() -> None:
    made = substitution(today=date(2027, 1, 15)).item(
        {"start": {"$relative": {"days": 1, "time": "09:30"}}, "end": {"$relative": {"days": 2}}},
        ("template", "bookings", 0),
    )
    assert made == {"start": "2027-01-16T08:30:00+00:00", "end": "2027-01-16T23:00:00+00:00"}


def test_a_relative_time_in_a_gap_is_when_the_clocks_jump_and_a_repeated_one_the_first() -> None:
    assert relative_time({"days": 1, "time": "02:30"}, date(2027, 3, 27), BERLIN) == datetime(
        2027, 3, 28, 1, 0, tzinfo=UTC
    )
    assert relative_time({"days": 0, "time": "02:30"}, date(2027, 10, 31), BERLIN) == datetime(
        2027, 10, 31, 0, 30, tzinfo=UTC
    )


def test_24_00_is_the_next_days_midnight() -> None:
    assert relative_time({"days": 0, "time": "24:00"}, date(2027, 1, 15), BERLIN) == datetime(
        2027, 1, 15, 23, 0, tzinfo=UTC
    )
    assert relative_time({"days": 0, "time": "24:00"}, date(2027, 1, 15), ST_JOHNS) == datetime(
        2027, 1, 16, 3, 30, tzinfo=UTC
    )
    assert relative_time({"days": -1}, date(2027, 7, 1), ST_JOHNS) == datetime(2027, 6, 30, 2, 30, tzinfo=UTC)


TAGS = st.sampled_from(["en", "de", "de-AT", "de_CH", "fr", "pt-BR", "zh-Hant-TW", "it"])


@given(
    st.dictionaries(TAGS, st.text(max_size=8), min_size=1, max_size=6),
    st.sampled_from(["en", "de-AT", "fr", "ja", "DE", "pt-br"]),
)
def test_the_pick_is_one_of_the_given_texts(texts: dict[str, str], locale: str) -> None:
    made = substitution(locale=locale).item({"name": texts}, ("template", "resource_types", 0))
    assert made["name"] in texts.values()
