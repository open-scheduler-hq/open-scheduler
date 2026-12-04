"""Every code the server can send has an English and a German message in `@open-scheduler/core` (spec §6.4).

The codes are collected from the source: `Issue(...)`, `Finding(...)`, `Violation(...)` and `PydanticCustomError(...)`
calls, `code=` keywords, `default_code` class attributes and the API's HTTP code table.
"""

import ast
import json
from collections.abc import Iterable
from pathlib import Path

import open_scheduler
from open_scheduler.plugins import builtin

PACKAGE = Path(open_scheduler.__file__).parent
MESSAGES = Path(__file__).resolve().parents[3] / "js" / "core" / "src" / "i18n"
CALLS = {"Issue", "Finding", "PydanticCustomError", "Violation"}
BUILT_IN_PLUGINS = {"data_out"}  # their texts come with them, from their `messages` hook (M4 spec §9.3)


def _strings(node: ast.expr) -> set[str]:
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return {node.value}
    if isinstance(node, ast.IfExp):
        return _strings(node.body) | _strings(node.orelse)
    return set()


def codes_in(paths: Iterable[Path]) -> set[str]:
    codes: set[str] = set()
    for path in paths:
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if isinstance(node, ast.Call):
                name = node.func.id if isinstance(node.func, ast.Name) else getattr(node.func, "attr", "")
                if name in CALLS and node.args:
                    codes |= _strings(node.args[0])
                for keyword in node.keywords:
                    if keyword.arg == "code":
                        codes |= _strings(keyword.value)
            elif isinstance(node, ast.Assign | ast.AnnAssign):
                targets = node.targets if isinstance(node, ast.Assign) else [node.target]
                names = {t.id for t in targets if isinstance(t, ast.Name)}
                if "default_code" in names and node.value is not None:
                    codes |= _strings(node.value)
                if "_HTTP_CODES" in names and isinstance(node.value, ast.Dict):
                    for value in node.value.values:
                        codes |= _strings(value)
    codes.discard("internal_error")  # the base class's placeholder; never sent (500s aren't problems in M1)
    return codes


def _in_plugins(path: Path) -> bool:
    return path.relative_to(PACKAGE).parts[0] in BUILT_IN_PLUGINS


def server_codes() -> set[str]:
    """The core's codes, without the built-in plugins'."""
    return codes_in(path for path in PACKAGE.rglob("*.py") if not _in_plugins(path))


def test_the_collector_finds_the_known_codes() -> None:
    codes = server_codes()
    assert {"booking.conflict", "booking.over_capacity", "field.required", "time.missing_offset"} <= codes
    assert {"node.in_use", "validation_failed", "method_not_allowed", "unsupported_media_type"} <= codes
    assert {"booking.misaligned", "booking.blocked", "calendar.in_use", "time.unknown_zone"} <= codes


def test_every_server_code_has_an_english_and_a_german_message() -> None:
    codes = server_codes()
    for locale in ("en", "de"):
        messages = json.loads((MESSAGES / f"{locale}.json").read_text(encoding="utf-8"))
        assert codes - messages.keys() == set(), f"add these codes to js/core/src/i18n/{locale}.json"


def test_the_built_in_plugins_bring_an_english_and_a_german_text_for_each_of_their_codes() -> None:
    codes = codes_in(path for path in PACKAGE.rglob("*.py") if _in_plugins(path)) - server_codes()  # the core's own
    assert {"csv.too_many_rows", "ics.private_not_allowed", "ics.too_many_feeds"} <= codes  # come with the core's texts
    plugins = [cls() for cls in builtin.BUILTIN_PLUGINS]
    for locale in ("en", "de"):
        texts = {key for plugin in plugins for key in plugin.messages().get(locale, {})}
        assert codes - texts == set(), f"add these codes to the built-in plugins' {locale} messages"
    assert "csv.too_many_rows" not in server_codes()
