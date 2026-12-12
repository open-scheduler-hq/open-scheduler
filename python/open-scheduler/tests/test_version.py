"""Python and npm packages always carry the same version (CLAUDE.md §4.10)."""

import json
import re
import tomllib
from pathlib import Path

import open_scheduler

REPO = Path(__file__).resolve().parents[3]


def pep440_to_semver(version: str) -> str:
    """Map a PEP 440 version to the npm (semver) spelling: 1.2.0.dev3 -> 1.2.0-dev.3, 1.2.0 -> 1.2.0."""
    match = re.fullmatch(r"(\d+\.\d+\.\d+)(?:\.?(dev|a|b|rc)(\d+))?", version)
    assert match, f"unsupported version format: {version}"
    base, tag, number = match.groups()
    return base if tag is None else f"{base}-{tag}.{number}"


def test_python_version_is_the_current_release() -> None:
    """The version is spelt in each manifest; `scripts/bump_version.py` changes them all, and the tests read it."""
    project = tomllib.loads((REPO / "python/open-scheduler/pyproject.toml").read_text())["project"]
    assert open_scheduler.__version__ == project["version"]


def test_every_npm_package_has_the_same_version() -> None:
    expected = pep440_to_semver(open_scheduler.__version__)
    package_files = sorted(REPO.glob("js/*/package.json"))
    for package_file in package_files:
        package = json.loads(package_file.read_text())
        if package.get("private") and package["name"].startswith("@open-scheduler/") is False:
            continue  # workspace helpers (e2e) are not published
        assert package["version"] == expected, package_file


def test_semver_mapping() -> None:
    assert pep440_to_semver("1.2.0.dev3") == "1.2.0-dev.3"
    assert pep440_to_semver("1.2.3") == "1.2.3"
    assert pep440_to_semver("1.2.3rc1") == "1.2.3-rc.1"
