"""The release's version check (M6 spec §4.2): `scripts/check-release-tag.py` compares a tag
with every package's version, Python's and TypeScript's after normalizing (`1.2.0rc1` ↔ `1.2.0-rc.1`), since they
move together (`CLAUDE.md` §4.10)."""

import importlib.util
import json
import shutil
import subprocess
import sys
from pathlib import Path
from types import ModuleType

import pytest
from packaging.version import Version

REPO = Path(__file__).resolve().parents[3]
SCRIPT = REPO / "scripts" / "check-release-tag.py"
PACKAGES = ["python/open-scheduler/pyproject.toml", "js/core/package.json", "js/elements/package.json"]
CHART = "deploy/helm/open-scheduler/Chart.yaml"


def run(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run([sys.executable, str(SCRIPT), *args], capture_output=True, text=True, timeout=60, check=False)


def load() -> ModuleType:
    spec = importlib.util.spec_from_file_location("check_release_tag", SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def copy(tmp_path: Path) -> Path:
    """The manifests the check reads, copied, with the workspace root and a private package it leaves out."""
    for path in [*PACKAGES, CHART, "js/react/package.json", "js/e2e/package.json", "python/pyproject.toml"]:
        (tmp_path / path).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(REPO / path, tmp_path / path)
    return tmp_path


def current() -> str:
    return load().versions(REPO)[0][1]


def current_npm() -> str:
    """The current version in npm's spelling (`scripts/bump_version.py` writes it so)."""
    return next(version for name, version in load().versions(REPO) if name == "@open-scheduler/core")


def test_the_tag_of_the_current_version_passes_and_says_what_to_publish() -> None:
    version = current()
    done = run(f"v{version}")
    assert done.returncode == 0, done.stderr
    prerelease = "true" if Version(version).is_prerelease else "false"
    assert done.stdout.splitlines() == [f"version={Version(version)}", f"prerelease={prerelease}"]


def test_another_version_fails_naming_each_package() -> None:
    done = run("v99.0.0")
    assert done.returncode == 1
    for name in ("open-scheduler", "@open-scheduler/core", "@open-scheduler/elements", "@open-scheduler/react"):
        assert name in done.stderr, done.stderr
    assert "the chart's version" in done.stderr and "the chart's appVersion" in done.stderr, done.stderr
    assert done.stdout == ""


@pytest.mark.parametrize("tag", ["1.2.0", "version-1.2.0", "v", "vnot-a-version", ""])
def test_a_tag_that_isnt_v_and_a_version_fails(tag: str) -> None:
    done = run(tag)
    assert done.returncode == 1
    assert "v<version>" in done.stderr, done.stderr


def at(copy: Path, python: str, npm: str) -> Path:
    """`copy` with every package at one version, in its two spellings."""
    set_version(copy / "python/open-scheduler/pyproject.toml", python)
    for name in ("core", "elements", "react"):
        set_version(copy / f"js/{name}/package.json", npm)
    set_chart(copy / CHART, version=npm, app_version=python)
    return copy


@pytest.mark.parametrize("tag", ["v0.2.0.dev0", "v0.2.0-dev.0"])
def test_a_tag_in_either_spelling_passes(copy: Path, tag: str) -> None:
    done = run("--root", str(at(copy, "0.2.0.dev0", "0.2.0-dev.0")), tag)
    assert done.returncode == 0, done.stderr
    assert done.stdout.splitlines() == ["version=0.2.0.dev0", "prerelease=true"]


@pytest.mark.parametrize(
    "tag",
    ["v0.2.0-dev0", "v00.2.0.dev0", "v0!0.2.0.dev0", "v0.2.0.DEV0", "v0.2.0dev0", "v0.2.0-dev.0+local", "v0.2.0.0"],
)
def test_a_tag_spelled_otherwise_is_refused(copy: Path, tag: str) -> None:
    """The tag names the release everywhere (the GitHub release, the images' tags): only Python's or npm's own
    spelling of the version, though `packaging` reads these as the same one."""
    done = run("--root", str(at(copy, "0.2.0.dev0", "0.2.0-dev.0")), tag)
    assert done.returncode == 1 and done.stdout == ""
    assert "v<version>" in done.stderr, done.stderr
    if tag in ("v0.2.0-dev0", "v00.2.0.dev0", "v0!0.2.0.dev0"):
        assert "v0.2.0.dev0 or v0.2.0-dev.0" in done.stderr, done.stderr  # what it would be


def test_npm_and_python_spellings_of_one_version_match(copy: Path) -> None:
    core = copy / "js/core/package.json"
    manifest = json.loads(core.read_text())
    assert manifest["version"] == current_npm() and Version(manifest["version"]) == Version(current())
    for path, version in (
        ("python/open-scheduler/pyproject.toml", "1.2.0rc1"),
        ("js/core/package.json", "1.2.0-rc.1"),
        ("js/elements/package.json", "1.2.0-rc.1"),
        ("js/react/package.json", "1.2.0-rc.1"),
    ):
        set_version(copy / path, version)
    set_chart(copy / CHART, version="1.2.0-rc.1", app_version="1.2.0rc1")
    done = run("--root", str(copy), "v1.2.0-rc.1")
    assert done.returncode == 0, done.stderr
    assert done.stdout.splitlines() == ["version=1.2.0rc1", "prerelease=true"]
    for path in ("python/open-scheduler/pyproject.toml", "js/core/package.json", "js/elements/package.json"):
        set_version(copy / path, "1.2.0")
    set_version(copy / "js/react/package.json", "1.2.0")
    set_chart(copy / CHART, version="1.2.0", app_version="1.2.0")
    done = run("--root", str(copy), "v1.2.0")
    assert done.returncode == 0, done.stderr
    assert done.stdout.splitlines() == ["version=1.2.0", "prerelease=false"]


def test_same_version_passes_today_and_fails_when_one_package_differs(copy: Path) -> None:
    assert run("--same-version").returncode == 0
    assert run("--root", str(copy), "--same-version").returncode == 0
    set_version(copy / "js/elements/package.json", "0.2.0")
    done = run("--root", str(copy), "--same-version")
    assert done.returncode == 1
    assert "@open-scheduler/elements" in done.stderr and "0.2.0" in done.stderr, done.stderr


def test_private_packages_and_the_workspace_roots_dont_count(copy: Path) -> None:
    set_version(copy / "js/e2e/package.json", "9.9.9")  # private
    set_version(copy / "python/pyproject.toml", "9.9.9")  # the uv workspace's root, never published
    assert run("--root", str(copy), "--same-version").returncode == 0
    names = [name for name, _ in load().versions(copy)]
    assert names == [
        "open-scheduler",
        "@open-scheduler/core",
        "@open-scheduler/elements",
        "@open-scheduler/react",
        "the chart's version",
        "the chart's appVersion",
    ]


@pytest.mark.parametrize("field", ["version", "app_version"])
def test_the_chart_moves_with_the_packages(copy: Path, field: str) -> None:
    """The Helm chart's version (npm's spelling) and appVersion (the image's tag, Python's)
    are the packages' version, so a release can't publish a chart naming another image."""
    chart = (copy / CHART).read_text()
    assert f"\nversion: {current_npm()}\n" in chart and f'\nappVersion: "{current()}"\n' in chart
    set_chart(copy / CHART, **{field: "0.2.0"})
    done = run("--root", str(copy), "--same-version")
    assert done.returncode == 1
    name = "the chart's version" if field == "version" else "the chart's appVersion"
    assert name in done.stderr and "0.2.0" in done.stderr, done.stderr


def set_chart(path: Path, *, version: str | None = None, app_version: str | None = None) -> None:
    lines = path.read_text().splitlines()
    for key, value in (("version", version), ("appVersion", app_version)):
        if value is not None:
            index = next(i for i, line in enumerate(lines) if line.startswith(f"{key}: "))
            lines[index] = f'{key}: "{value}"'
    path.write_text("\n".join(lines) + "\n")


def test_a_version_that_isnt_one_is_named(copy: Path) -> None:
    set_version(copy / "js/core/package.json", "latest")
    done = run("--root", str(copy), "--same-version")
    assert done.returncode == 1
    assert "@open-scheduler/core" in done.stderr and "'latest'" in done.stderr, done.stderr


def set_version(path: Path, version: str) -> None:
    if path.suffix == ".json":
        manifest = json.loads(path.read_text())
        manifest["version"] = version
        path.write_text(json.dumps(manifest, indent=2) + "\n")
        return
    lines = path.read_text().splitlines()
    index = next(i for i, line in enumerate(lines) if line.startswith("version = "))
    lines[index] = f'version = "{version}"'
    path.write_text("\n".join(lines) + "\n")


def test_a_run_by_hand_publishes_nothing_even_on_a_tag() -> None:
    """Spec §4.2: a run by hand is a dry run. Started on a tag (`gh workflow run release.yml --ref v0.1.0`, or a tag
    picked in GitHub's form), `github.ref_type` is `tag` too, so every step that treats the run as a release must ask
    how it started."""
    workflow = (REPO / ".github" / "workflows" / "release.yml").read_text()
    # The build job, up to the next job; the jobs that publish ask too (test_release_workflow.py).
    build = workflow[workflow.index("\n  build:\n") : workflow.index("\n  images:\n")]
    assert "TAG: ${{ github.event_name == 'push' && github.ref_type == 'tag' && github.ref_name || '' }}" in build
    assert "\n        if: github.event_name == 'push' && github.ref_type == 'tag'\n" in build  # CI passed for it
    conditions = [line.strip() for line in workflow.splitlines() if "github.ref_type == 'tag'" in line]
    assert conditions and all("github.event_name == 'push'" in line for line in conditions), conditions
