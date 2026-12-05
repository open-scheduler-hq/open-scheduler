"""Template packs (M4 spec §13.4): plugins add workspace templates through `templates()`, as a document or the path of a
JSON file. Each is checked at startup, for its name, structure, refs and parameters; anything wrong stops startup with
a `PluginError` naming the plugin and the template."""

import copy
from pathlib import Path
from typing import Any

import pytest

from open_scheduler.plugins import PluginError, Plugins, Template, hookimpl
from open_scheduler.templates import MAX_BYTES

from .kinds import KINDS

DOCUMENT: dict[str, Any] = {
    "format": 1,
    "name": {"en": "Meeting rooms", "de": "Besprechungsräume"},
    "parameters": [{"key": "seats", "label": {"en": "Seats", "de": "Plätze"}, "type": "number"}],
    "workspace": {"name": "Rooms"},
    "resource_types": [{"ref": "room", "name": "Room"}],
    "resources": [{"ref": "a", "type": {"$ref": "room"}, "name": "A", "capacity": {"$param": "seats"}}],
}


class Packs:
    """A plugin named `rooms` whose `templates()` returns what it was given."""

    OPEN_SCHEDULER_NAME = "rooms"
    OPEN_SCHEDULER_REQUIRES = ">=0.1.0.dev0,<0.2"

    def __init__(self, templates: object) -> None:
        self._templates = templates

    @hookimpl
    def templates(self) -> object:
        return self._templates


def registry(*plugins: object) -> Plugins:
    return Plugins(plugins, load_entry_points=False)


def refused(templates: object, match: str, *others: object) -> None:
    with pytest.raises(PluginError, match=match):
        registry(Packs(templates), *others)


def test_templates_are_kept_by_name_as_json_copies(tmp_path: Path) -> None:
    file = tmp_path / "desks.json"
    file.write_text('{"format": 1, "name": "Desks", "workspace": {"name": "Desks"}}', encoding="utf-8")
    plugins = registry(Packs([Template("rooms.meeting", DOCUMENT), Template("rooms.desks", file)]))
    assert plugins.templates == {
        "rooms.meeting": DOCUMENT,
        "rooms.desks": {"format": 1, "name": "Desks", "workspace": {"name": "Desks"}},
    }
    assert [(plugin, t.name) for plugin, t in plugins.template_declarations] == [
        ("rooms", "rooms.meeting"),
        ("rooms", "rooms.desks"),
    ]
    assert registry().templates == {}


def test_a_document_changed_after_startup_doesnt_change_the_kept_copy() -> None:
    document = copy.deepcopy(DOCUMENT)
    plugins = registry(Packs([Template("rooms.meeting", document)]))
    document["workspace"]["name"] = "Changed"
    document["resources"].clear()
    assert plugins.templates["rooms.meeting"] == DOCUMENT


def test_the_hook_returns_a_list_of_templates() -> None:
    refused({"rooms.meeting": DOCUMENT}, r"plugin 'rooms': templates\(\) must return a list of Template")
    refused([DOCUMENT], r"plugin 'rooms': templates\(\) must return a list of Template")


def test_a_templates_name_is_in_its_plugins_namespace_and_comes_once() -> None:
    elsewhere = [Template("other.meeting", DOCUMENT)]
    refused(elsewhere, r"plugin 'rooms': the template 'other\.meeting' must be named rooms\.")
    refused([Template("rooms.Meeting", DOCUMENT)], r"the template 'rooms\.Meeting' must be named rooms\.")
    twice = [Template("rooms.meeting", DOCUMENT), Template("rooms.meeting", DOCUMENT)]
    refused(twice, r"plugin 'rooms': the template name 'rooms\.meeting' comes twice")


def test_a_path_must_be_a_file_of_utf8_json_of_at_most_1_mib(tmp_path: Path) -> None:
    gone = [Template("rooms.gone", tmp_path / "gone.json")]
    refused(gone, r"plugin 'rooms': the template 'rooms\.gone'.*isn't a file")
    refused([Template("rooms.dir", tmp_path)], r"the template 'rooms\.dir'.*isn't a file")
    latin = tmp_path / "latin.json"
    latin.write_bytes('{"name": "Räume"}'.encode("latin-1"))
    refused([Template("rooms.latin", latin)], r"the template 'rooms\.latin'.*isn't UTF-8 JSON")
    broken = tmp_path / "broken.json"
    broken.write_text('{"format": 1,', encoding="utf-8")
    refused([Template("rooms.broken", broken)], r"the template 'rooms\.broken'.*isn't UTF-8 JSON")
    big = tmp_path / "big.json"
    big.write_bytes(b" " * (MAX_BYTES + 1))
    refused([Template("rooms.big", big)], rf"the template 'rooms\.big'.*larger than {MAX_BYTES} bytes")


@pytest.mark.parametrize("value", [{1, 2}, float("nan"), b"bytes", object()])
def test_a_document_must_hold_only_what_json_can(value: object) -> None:
    document = {**DOCUMENT, "workspace": {"name": "Rooms", "metadata": {"x": value}}}
    refused([Template("rooms.odd", document)], r"plugin 'rooms': the template 'rooms\.odd' holds a value JSON can't")


def test_a_document_with_issues_is_refused_naming_the_first_paths() -> None:
    document = {**DOCUMENT, "format": 2, "colour": "red"}
    del document["workspace"]
    with pytest.raises(PluginError) as caught:
        registry(Packs([Template("rooms.bad", document)]))
    message = str(caught.value)
    assert message.startswith("plugin 'rooms': the template 'rooms.bad' isn't valid: ")
    assert "template.format: value.invalid (unknown_format)" in message
    assert "template.colour: value.invalid (extra_forbidden)" in message
    assert "template.workspace: value.invalid (missing)" in message


def test_only_the_first_five_issues_are_named() -> None:
    document = {**DOCUMENT, **{f"extra_{n}": n for n in range(8)}}
    with pytest.raises(PluginError) as caught:
        registry(Packs([Template("rooms.bad", document)]))
    assert str(caught.value).count("extra_forbidden") == 5
    assert "and 3 more" in str(caught.value)


def test_parameters_may_use_the_active_plugins_field_types() -> None:
    parameter = {"key": "code", "label": "Code", "type": "kinds.code"}
    document = {**DOCUMENT, "parameters": [parameter]}
    del document["resources"]
    plugins = registry(Packs([Template("rooms.coded", document)]), KINDS)
    assert plugins.templates["rooms.coded"]["parameters"] == [parameter]
    refused([Template("rooms.coded", document)], r"template\.parameters\.0\.type: field\.unknown_type")
