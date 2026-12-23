"""The version bump: `scripts/bump_version.py <version>` sets every place the packages' version lives, which move
together (`CLAUDE.md` §4.10), so that `scripts/check-release-tag.py v<version>` passes."""

import importlib.util
import json
import re
import shutil
import subprocess
import tomllib
from pathlib import Path
from types import ModuleType

import pytest
from packaging.version import Version

REPO = Path(__file__).resolve().parents[3]
NEW = "9.8.7rc6"  # versions nothing else in the repository spells
BEFORE = "9.8.6rc5"


def load(name: str) -> ModuleType:
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), REPO / "scripts" / f"{name}.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


bump = load("bump_version")


def current() -> str:
    return tomllib.loads((REPO / "python/open-scheduler/pyproject.toml").read_text("utf-8"))["project"]["version"]


def mentions(text: str, version: str) -> list[str]:
    """The lines of `text` that spell `version`, Python's way or npm's, but for a plugin's range of core versions."""
    spellings = "|".join(re.escape(spelling) for spelling in {version, bump.npm_spelling(version)})
    pattern = re.compile(rf"(?<![\w.-])({spellings})(?![\w.-]*\w)")
    return [line for line in text.splitlines() if pattern.search(line) and "REQUIRES" not in line]


@pytest.mark.parametrize(
    ("given", "python", "npm"),
    [
        ("0.1.0", "0.1.0", "0.1.0"),
        ("1.2.0rc1", "1.2.0rc1", "1.2.0-rc.1"),
        ("1.2.0-rc.1", "1.2.0rc1", "1.2.0-rc.1"),  # npm's spelling is understood too
        ("0.2.0.dev0", "0.2.0.dev0", "0.2.0-dev.0"),
        ("1.0.0a2", "1.0.0a2", "1.0.0-a.2"),
        ("1.0.0b1", "1.0.0b1", "1.0.0-b.1"),
    ],
)
def test_both_spellings(given: str, python: str, npm: str) -> None:
    assert bump.spellings(given) == (python, npm)


@pytest.mark.parametrize("given", ["1.0", "1.0.0.post1", "1.0.0rc1.dev0", "1.0.0+local", "latest", "v1.0.0"])
def test_a_version_npm_cant_spell_the_same_is_refused(given: str) -> None:
    with pytest.raises(SystemExit, match="isn't a version"):
        bump.spellings(given)


@pytest.mark.skipif(shutil.which("git") is None or not (REPO / ".git").exists(), reason="needs the git checkout")
def test_every_file_that_spells_the_version_is_one_the_bump_changes() -> None:
    """A new place holding the version literal makes this fail: teach the bump about it, or read the version instead
    of spelling it. History (the specs, the plans, the changelog), the locks (`uv lock` rewrites them) and the plugins'
    ranges of core versions aren't places the version lives. A release's or a candidate's version (`0.1.0`,
    `0.1.0rc1`) is also any example's, so this looks while the version is a development one (`0.2.0.dev0`), as between
    releases."""
    if not Version(current()).is_devrelease:
        pytest.skip(f"{current()} is a release or a candidate: examples and tests spell it for other reasons")
    tracked = subprocess.run(["git", "ls-files"], cwd=REPO, capture_output=True, text=True, check=True).stdout
    known = {path.relative_to(REPO).as_posix() for path in bump.version_files(REPO)}
    skipped = re.compile(
        r"^(docs/(specs|plans)/|CHANGELOG\.md$|THIRD_PARTY_NOTICES\.md$)|(^|/)(uv\.lock|pnpm-lock\.yaml)$"
    )
    unknown: list[str] = []
    for name in tracked.splitlines():
        path = REPO / name
        if skipped.search(name) or name in known or not path.is_file():
            continue
        try:
            text = path.read_text("utf-8")
        except UnicodeDecodeError:
            continue
        unknown += [f"{name}: {line.strip()}" for line in mentions(text, current())]
    assert unknown == []


@pytest.fixture
def copy(tmp_path: Path) -> Path:
    """The files the bump changes, the locks, those the release check reads, and the built-in plugins, copied."""
    locks = [REPO / folder / "uv.lock" for folder in bump.LOCKED]
    plugins = [path for path in REPO.glob("python/*/src/**/*.py") if "OPEN_SCHEDULER_REQUIRES = " in path.read_text()]
    for path in [*bump.version_files(REPO), *REPO.glob("js/*/package.json"), *locks, *plugins]:
        target = tmp_path / path.relative_to(REPO)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(path, target)
    return tmp_path


def test_the_bump_moves_every_place_together(copy: Path, capsys: pytest.CaptureFixture[str]) -> None:
    assert bump.main([BEFORE, "--root", str(copy), "--no-lock"]) == 0  # from today's, which examples may spell too
    assert bump.main([NEW, "--root", str(copy), "--no-lock"]) == 0
    version, problems = load("check-release-tag").check(copy, f"v{NEW}")
    assert problems == [] and str(version) == NEW
    for path in bump.version_files(copy):
        text = path.read_text("utf-8")
        assert mentions(text, BEFORE) == [], path
    for init in (
        "python/open-scheduler/src/open_scheduler/__init__.py",
        "python/open-scheduler-app/src/open_scheduler_app/__init__.py",
    ):
        assert f'__version__ = "{NEW}"' in (copy / init).read_text("utf-8")
    for document in ("openapi.json", "python/open-scheduler-app/openapi.json", "python/open-scheduler-ai/openapi.json"):
        assert json.loads((copy / document).read_text("utf-8"))["info"]["version"] == NEW
    pins = "".join(
        (copy / f"python/{name}/pyproject.toml").read_text("utf-8")
        for name in ("open-scheduler-ai", "open-scheduler-app", "open-scheduler-products")
    )
    assert pins.count(f"=={NEW}") == 6  # ai → core; app → core, templates, ai, and core for postgres; templates → core
    assert json.loads((copy / "js/app-web/package.json").read_text("utf-8"))["version"] == "9.8.7-rc.6"
    for example in ("fastapi", "django", "flask"):
        assert f'\nversion = "{NEW}"\n' in (copy / f"examples/{example}/pyproject.toml").read_text("utf-8")
    out = capsys.readouterr()
    assert "OPEN_SCHEDULER_REQUIRES" in out.err  # the built-in plugins' ranges (<0.2) exclude 9.8.7rc6: it says so


def test_a_dry_run_changes_nothing(copy: Path, capsys: pytest.CaptureFixture[str]) -> None:
    before = {path: path.read_bytes() for path in copy.rglob("*") if path.is_file()}
    assert bump.main([NEW, "--root", str(copy), "--dry-run"]) == 0
    assert {path: path.read_bytes() for path in copy.rglob("*") if path.is_file()} == before
    out = capsys.readouterr().out
    assert "python/open-scheduler/pyproject.toml" in out and "deploy/helm/open-scheduler/Chart.yaml" in out
    assert "uv lock" in out


def test_a_place_that_moved_stops_it_before_anything_is_written(copy: Path) -> None:
    init = copy / "python/open-scheduler-app/src/open_scheduler_app/__init__.py"
    init.write_text(init.read_text("utf-8").replace("__version__ = ", "VERSION = "))
    before = (copy / "python/open-scheduler/pyproject.toml").read_bytes()
    with pytest.raises(SystemExit, match=r"open_scheduler_app/__init__\.py"):
        bump.main([NEW, "--root", str(copy), "--no-lock"])
    assert (copy / "python/open-scheduler/pyproject.toml").read_bytes() == before


def test_a_pin_to_another_version_stops_it(copy: Path) -> None:
    pyproject = copy / "python/open-scheduler-products/pyproject.toml"
    pyproject.write_text(
        pyproject.read_text("utf-8").replace(f'"open-scheduler=={current()}"', '"open-scheduler==0.0.1"')
    )
    with pytest.raises(SystemExit, match=r"open-scheduler==0\.0\.1"):
        bump.main([NEW, "--root", str(copy), "--no-lock"])


def test_the_same_version_changes_nothing(copy: Path) -> None:
    before = {path: path.read_bytes() for path in copy.rglob("*") if path.is_file()}
    assert bump.main([current(), "--root", str(copy), "--no-lock"]) == 0
    assert {path: path.read_bytes() for path in copy.rglob("*") if path.is_file()} == before


def test_the_same_version_again_still_locks(copy: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A first run whose `uv lock` failed (offline, say) leaves the manifests bumped and the locks behind: running it
    again finishes the job."""
    locked: list[str] = []

    def run(command: list[str], *, cwd: Path, check: bool) -> None:
        assert command[1:] == ["lock"] and check
        locked.append(cwd.relative_to(copy).as_posix())

    monkeypatch.setattr(bump.shutil, "which", str)  # a uv on the PATH: its own name
    monkeypatch.setattr(bump.subprocess, "run", run)
    assert bump.main([current(), "--root", str(copy)]) == 0
    assert locked == list(bump.LOCKED)


def test_a_lower_version_is_warned_about(copy: Path, capsys: pytest.CaptureFixture[str]) -> None:
    assert bump.main([NEW, "--root", str(copy), "--no-lock"]) == 0
    assert "lower" not in capsys.readouterr().err
    assert bump.main([BEFORE, "--root", str(copy), "--dry-run"]) == 0
    assert f"warning: {BEFORE} is lower than {NEW}" in capsys.readouterr().err
