"""Every package the app installs with the AI plugin has a license the project may depend on (M9 spec §2.1): the
lock's closure from `open-scheduler-app`, each package's license read from its installed metadata, else from a small
table for packages not installed on this platform. The same rule keeps psycopg's LGPL out of the default image."""

import re
import tomllib
from collections.abc import Mapping
from importlib.metadata import PackageNotFoundError, metadata
from pathlib import Path
from typing import Any, Final

import pytest

LOCK: Final = Path(__file__).resolve().parents[2] / "uv.lock"
ROOT: Final = "open-scheduler-app"
# MPL-2.0 is allowed for unmodified use (certifi). LGPL is left to extras the user installs themselves (psycopg).
ALLOWED: Final = re.compile(r"\b(MIT|BSD|Apache|ISC|PSF|Python Software Foundation|MPL-2\.0|Mozilla Public|Unlicense)")
# Packages the lock lists for other platforms only, with their licenses as their projects publish them.
NOT_INSTALLED_HERE: Final[Mapping[str, str]] = {
    "colorama": "BSD-3-Clause",
    "pywin32": "PSF-2.0",
    "tzdata": "Apache-2.0",
    "exceptiongroup": "MIT",
    "backports-asyncio-runner": "PSF-2.0",
    "httpx2-jsfetch": "BSD-3-Clause",  # httpx2's transport under Pyodide (emscripten) only
    "greenlet": "MIT AND PSF-2.0",  # SQLAlchemy 2.0's, on some platforms (`just test-lowest`); 2.1 asks for none
}


def closure(lock: Mapping[str, Any], root: str) -> set[str]:
    """The names of `root` and everything it installs, with the extras its dependencies ask for."""
    packages = {package["name"]: package for package in lock["package"]}
    seen: set[str] = set()
    todo: list[tuple[str, tuple[str, ...]]] = [(root, ())]
    while todo:
        name, extras = todo.pop()
        key = (name, extras)
        package = packages[name]
        if name in seen and not extras:
            continue
        seen.add(name)
        needs = list(package.get("dependencies", []))
        for extra in extras:
            needs.extend(package.get("optional-dependencies", {}).get(extra, []))
        for need in needs:
            todo.append((need["name"], tuple(need.get("extra", ()))))
        del key
    return seen


def license_of(name: str) -> str:
    try:
        found = metadata(name)
    except PackageNotFoundError:
        if name in NOT_INSTALLED_HERE:
            return NOT_INSTALLED_HERE[name]
        raise AssertionError(f"{name} isn't installed here and isn't in NOT_INSTALLED_HERE") from None
    texts = [
        *found.get_all("License-Expression", []),
        *(text.splitlines()[0] for text in found.get_all("License", []) if text),
        *(text for text in found.get_all("Classifier", []) if text.startswith("License ::")),
    ]
    return " | ".join(texts)


def unacceptable(names: set[str], licenses: Mapping[str, str]) -> list[str]:
    ours = {"open-scheduler", "open-scheduler-app", "open-scheduler-templates", "open-scheduler-ai"}
    found = names - ours
    return sorted(f"{name}: {licenses[name] or '(none)'}" for name in found if not ALLOWED.search(licenses[name]))


def test_the_apps_packages_have_allowed_licenses() -> None:
    lock = tomllib.loads(LOCK.read_text(encoding="utf-8"))
    names = closure(lock, ROOT)
    assert {"anthropic", "openai", "httpx2", "cryptography", "open-scheduler-ai"} <= names
    assert "psycopg" not in names  # LGPL: only through the postgres extra
    assert unacceptable(names, {name: license_of(name) for name in names}) == []


def test_a_copyleft_license_is_caught() -> None:
    names = {"left-pad", "openai"}
    assert unacceptable(names, {"left-pad": "GPL-3.0-only", "openai": "Apache-2.0"}) == ["left-pad: GPL-3.0-only"]


@pytest.mark.parametrize("text", ["MIT", "BSD-3-Clause", "Apache-2.0", "MPL-2.0", "PSF-2.0", "ISC"])
def test_permissive_licenses_pass(text: str) -> None:
    assert unacceptable({"x"}, {"x": text}) == []
