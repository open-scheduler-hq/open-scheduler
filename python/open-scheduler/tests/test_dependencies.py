"""The floors `pyproject.toml` declares hold the APIs the library uses: a host may install the oldest version a floor
allows (review of M4 part A, I1: plugin routes needed a newer FastAPI than the floor, so `open_scheduler.api` didn't
import on the versions in between)."""

import tomllib
from pathlib import Path

from packaging.requirements import Requirement
from packaging.version import Version

PYPROJECT = Path(__file__).resolve().parents[1] / "pyproject.toml"


def floor(name: str, *, extra: str | None = None) -> Version:
    """The lowest version of `name` that the library's dependencies (or those of its `extra`) allow."""
    project = tomllib.loads(PYPROJECT.read_text(encoding="utf-8"))["project"]
    declared = project["dependencies"] if extra is None else project["optional-dependencies"][extra]
    [requirement] = [Requirement(text) for text in declared if Requirement(text).name.lower() == name]
    [lowest] = [Version(spec.version) for spec in requirement.specifier if spec.operator == ">="]
    return lowest


def test_fastapi_floor_has_what_plugin_routes_use() -> None:
    """`fastapi.routing.iter_route_contexts`, which walks routers included into a plugin's, came with FastAPI 0.138."""
    assert floor("fastapi") >= Version("0.138")


def test_pyjwt_floor_checks_the_issuer_exactly() -> None:
    """PyJWT 2.10.0 compares `iss` with the expected issuer as a substring (`"acm"` passes for `"acme"`); 2.10.1 fixed
    it (review of the M6 part A plan, C1). The library also compares the issuer itself."""
    assert floor("pyjwt", extra="jwt") >= Version("2.10.1")


def test_the_server_extra_is_uvicorn_under_a_bsd_license() -> None:
    """The engine's server (M6 spec §3.8): BSD-3, a license the project may depend on."""
    from importlib.metadata import metadata

    assert floor("uvicorn", extra="server") >= Version("0.34")
    found = metadata("uvicorn")
    licenses = [
        *found.get_all("License-Expression", []),
        *found.get_all("License", []),
        *found.get_all("Classifier", []),
    ]
    assert any("BSD" in text for text in licenses), licenses


def test_no_license_classifier_beside_the_license_expression() -> None:
    """PEP 639: a package with a `License-Expression` may not also carry a `License ::` classifier, and PyPI may
    refuse such an upload. All four packages declare `license = "MIT"`, so none keeps the classifier."""
    for name in ("open-scheduler", "open-scheduler-app", "open-scheduler-templates", "open-scheduler-ai"):
        pyproject = PYPROJECT.parents[1] / name / "pyproject.toml"
        project = tomllib.loads(pyproject.read_text(encoding="utf-8"))["project"]
        assert project["license"] == "MIT", name
        assert not [text for text in project.get("classifiers", []) if text.startswith("License ::")], name
