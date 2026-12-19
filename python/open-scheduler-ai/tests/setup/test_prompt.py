"""The AI workspace setup's prompt (M9 spec §3.2): the format guide generated
from the library's input models, the example, the instructions, and the request a turn sends."""

import json
import os
import subprocess
import sys
from collections.abc import Mapping
from importlib.resources import files
from pathlib import Path
from typing import Any, cast

from pydantic import BaseModel

from open_scheduler.plugins import RuleKind, hookimpl
from open_scheduler.plugins.manager import Plugins
from open_scheduler.templates import SECTIONS, is_localized, is_unit
from open_scheduler_ai.setup import SETUP, format_guide, setup_request

FREE_VALUES = frozenset({"fields", "params", "settings", "host", "metadata"})
"""Keys whose values are the template author's own JSON (custom field values, a plugin rule's params, host view
settings): their keys aren't the format's."""


def keys_of(value: object, found: set[str] | None = None) -> set[str]:
    found = set() if found is None else found
    if isinstance(value, dict):
        if is_localized(cast(object, value)):
            return found
        for key, item in cast(dict[str, object], value).items():
            found.add(key)
            if key == "capacity_unit" and is_unit(item):
                found.update(("one", "other"))  # its languages aren't keys of the format; these are
            elif key not in FREE_VALUES:
                keys_of(item, found)
    elif isinstance(value, list):
        for item in cast(list[object], value):
            keys_of(item, found)
    return found


def pack(name: str) -> dict[str, Any]:
    return json.loads(files("open_scheduler_templates").joinpath(f"{name}.json").read_text())


def without_ids(value: object) -> object:
    if isinstance(value, dict):
        mapping = cast(dict[str, object], value)
        return {key: without_ids(item) for key, item in mapping.items() if key not in ("id", "external_id")}
    if isinstance(value, list):
        return [without_ids(item) for item in cast(list[object], value)]
    return value


class QuietParams(BaseModel):
    max_volume: int


class Quiet:
    OPEN_SCHEDULER_NAME = "acme"
    OPEN_SCHEDULER_REQUIRES = ">=0.1.0.dev0,<0.2"

    @hookimpl
    def rule_kinds(self) -> list[RuleKind]:
        return [RuleKind("acme.quiet", QuietParams, lambda check: [])]


def plugins(*extra: object) -> Plugins:
    return Plugins(list(extra), load_entry_points=False)


def run_with_seed(seed: int) -> str:
    code = "import sys; from open_scheduler_ai.setup import format_guide; sys.stdout.write(format_guide(None))"
    env = {**os.environ, "PYTHONHASHSEED": str(seed)}
    return subprocess.run([sys.executable, "-c", code], env=env, capture_output=True, text=True, check=True).stdout


def test_the_committed_guide_is_current() -> None:
    assert (SETUP / "guide.md").read_text() == format_guide(None)


def test_the_guide_names_every_section_rule_kind_and_field_type() -> None:
    guide = format_guide(None)
    for name in (*SECTIONS, "notice", "allowed_users", "concurrent", "duration", "working_time", "overlap"):
        assert f"`{name}`" in guide, name
    for name in ("text", "number", "select", "principals", "date", "half_day", "booking.approve", "member"):
        assert f"`{name}`" in guide, name
    for name in ("resource", "resource_types", "resources", "unique"):  # M10 spec §3.4–3.7
        assert f"`{name}`" in guide, name
    for api_only in ("workspace_id", "parent_id", "resource_id", "booking_type_id", "_ids"):
        assert api_only not in guide, api_only  # the template's keys, not the API's


def test_every_key_the_packs_use_is_in_the_guide() -> None:
    guide = format_guide(None)
    for name in ("vacation", "equipment", "staffing"):
        for key in sorted(keys_of(pack(name))):
            assert f"`{key}`" in guide, (name, key)


def test_the_guide_is_the_same_under_another_hash_seed() -> None:
    assert run_with_seed(1) == run_with_seed(2) == format_guide(None)


def test_an_installed_plugins_rule_kind_is_appended() -> None:
    guide = format_guide(plugins(Quiet()))
    assert guide.startswith(format_guide(None))
    assert "`acme.quiet`" in guide and "`max_volume`" in guide


def test_the_example_is_the_equipment_pack_without_samples_or_ids() -> None:
    expected = pack("equipment")
    expected.pop("bookings", None)
    text = (SETUP / "example.json").read_text()
    assert json.loads(text) == without_ids(expected)
    assert '"external_id"' not in text and '"id"' not in text


def test_the_request_holds_the_description_locale_and_samples_and_nothing_else() -> None:
    request = setup_request("A lab with three microscopes", "de", True, [], plugins=plugins(), deadline=180)
    assert request.max_output_tokens == 32_000 and request.stream and request.schema is None
    assert request.deadline == 180 and request.effort == "high"
    assert [m.role for m in request.messages] == ["user"]
    text = request.messages[0].text
    assert "A lab with three microscopes" in text and "`de`" in text and "`bookings`" in text
    assert request.system.index("# Instructions") < request.system.index("# The template format")
    assert request.system.index("# The template format") < request.system.index("```json")
    assert len(request.system) < 120_000  # about 30,000 tokens


def test_without_samples_the_request_asks_for_none() -> None:
    text = setup_request("d", "en", False, [], plugins=plugins(), deadline=180).messages[0].text
    assert "no `bookings`" in text


def test_a_repair_sends_the_last_answer_and_at_most_fifty_errors() -> None:
    errors: list[Mapping[str, Any]] = [
        {"code": "value.invalid", "path": ["template", "x", i], "params": {}} for i in range(80)
    ]
    first = ({"template": {"a": 1}, "summary": "s"}, errors[:1])
    last = ({"template": {"b": 2}, "summary": "s"}, errors)
    request = setup_request("d", "en", False, [first, last], plugins=plugins(), deadline=180)
    assert [m.role for m in request.messages] == ["user", "assistant", "user"]  # only the last turn is replayed
    assert '"b"' in request.messages[1].text and '"a"' not in request.messages[1].text
    assert request.messages[2].text.count("value.invalid") == 50
    assert "whole corrected document" in request.messages[2].text


def test_a_repair_after_an_answer_that_wasnt_json_is_one_user_message() -> None:
    history: list[tuple[None, list[Mapping[str, Any]]]] = [
        (None, [{"code": "ai.bad_answer", "path": [], "params": {}}])
    ]
    request = setup_request("d", "en", False, history, plugins=plugins(), deadline=180)
    assert [m.role for m in request.messages] == ["user"]
    assert "wasn't one JSON object" in request.messages[0].text and "d" in request.messages[0].text


def test_the_setup_files_ship_in_the_package() -> None:
    assert isinstance(SETUP, Path) and {"guide.md", "example.json", "instructions.md"} <= {
        p.name for p in SETUP.iterdir()
    }
