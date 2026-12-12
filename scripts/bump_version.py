"""Sets the packages' version everywhere it lives, since Python's and TypeScript's move together (`CLAUDE.md` §4.10).

    python scripts/bump_version.py 0.1.0            # `just bump-version 0.1.0`
    python scripts/bump_version.py 0.2.0rc1 --dry-run

It changes, each in place and nothing else in the file:
- the four Python packages' `version` and the `==` pins between them (`python/*/pyproject.toml`);
- the `__version__` constants (the library's and the app's `__init__.py`);
- `@open-scheduler/*`'s `version` (`js/*/package.json`), in npm's spelling (`0.2.0rc1` is `0.2.0-rc.1`);
- the Helm chart's `version` (npm's spelling) and `appVersion` (the image's tag, Python's);
- the generated OpenAPI documents' `info.version` (what `just gen-client` writes; the TypeScript schemas hold none);
- the examples' own versions (`examples/*/pyproject.toml`);
and then re-locks the four uv projects (`uv lock` in `python/` and `examples/{fastapi,django,flask}`), which CI runs
locked. Every place is checked before anything is written: one that moved stops it with its name. It warns about a
plugin's `OPEN_SCHEDULER_REQUIRES` range that excludes the new version (the built-in plugins move with the core), and
about a version lower than today's. Given today's version, it checks the places and re-locks: after a `uv lock` that
failed, run it again.

Afterwards: `just gen-client` (it should change nothing), the tests, and `scripts/check-release-tag.py v<version>`.
It needs `packaging` (run it with `uv run`, from `python/`).
"""

import argparse
import json
import re
import shutil
import subprocess
import sys
import tomllib
from dataclasses import dataclass
from pathlib import Path

from packaging.specifiers import InvalidSpecifier, SpecifierSet
from packaging.version import InvalidVersion, Version

ROOT = Path(__file__).resolve().parent.parent
LIBRARY = Path("python/open-scheduler/pyproject.toml")
CHART = Path("deploy/helm/open-scheduler/Chart.yaml")
# The packages that spell their version as a constant too (the others read the library's).
INITS = (
    Path("python/open-scheduler/src/open_scheduler/__init__.py"),
    Path("python/open-scheduler-app/src/open_scheduler_app/__init__.py"),
)
LOCKED = ("python", "examples/fastapi", "examples/django", "examples/flask")
REQUIRES = re.compile(r'OPEN_SCHEDULER_REQUIRES = "([^"]+)"')


def spellings(given: str) -> tuple[str, str]:
    """`given` (Python's or npm's spelling) as Python's and npm's: `1.2.0rc1` and `1.2.0-rc.1`. Only versions npm and
    PEP 440 both spell: three numbers, and at most one of a, b, rc or dev."""
    try:
        version = Version(given)
    except InvalidVersion:
        version = None
    if (
        version is None
        or given.startswith("v")
        or len(version.release) != 3
        or version.epoch
        or version.post is not None
        or version.local is not None
        or (version.pre is not None and version.dev is not None)
    ):
        raise SystemExit(f"{given!r} isn't a version both PEP 440 and npm spell alike, such as 0.1.0 or 0.2.0rc1")
    base = ".".join(str(part) for part in version.release)
    if version.pre is not None:
        # npm's spelling of a pre-release, `-<tag>.<number>`, which `packaging` reads back as the same version.
        return str(version), f"{base}-{version.pre[0]}.{version.pre[1]}"
    if version.dev is not None:
        return str(version), f"{base}-dev.{version.dev}"
    return str(version), base


def npm_spelling(given: str) -> str:
    return spellings(given)[1]


def current(root: Path) -> str:
    return str(tomllib.loads((root / LIBRARY).read_text("utf-8"))["project"]["version"])


def version_files(root: Path) -> list[Path]:
    """Every file the bump changes, but the locks."""
    found = [*sorted((root / "python").glob("*/pyproject.toml"))]
    found += [root / init for init in INITS]
    found += [
        path
        for path in sorted((root / "js").glob("*/package.json"))
        if str(json.loads(path.read_text("utf-8")).get("name", "")).startswith("@open-scheduler/")
    ]
    found += [root / CHART] if (root / CHART).is_file() else []
    found += [
        path for path in [root / "openapi.json", *sorted((root / "python").glob("*/openapi.json"))] if path.is_file()
    ]
    found += sorted((root / "examples").glob("*/pyproject.toml"))
    return found


@dataclass(frozen=True)
class Change:
    path: Path
    pattern: re.Pattern[str]
    replacement: str
    count: int | None  # None: any number, at least none


def changes(root: Path, old: tuple[str, str], new: tuple[str, str]) -> list[Change]:
    """What to replace in each file, `old` and `new` as (Python's, npm's) spellings."""
    py_old, npm_old = (re.escape(spelling) for spelling in old)
    py_new, npm_new = new
    found: list[Change] = []
    for path in version_files(root):
        relative = path.relative_to(root).as_posix()
        if path.name == "pyproject.toml":
            if relative.startswith("python/") and path.parent.name.startswith("open-scheduler"):
                found.append(Change(path, re.compile(rf'^version = "{py_old}"$', re.M), f'version = "{py_new}"', 1))
                pin = rf'("open-scheduler(?:-[a-z]+)?(?:\[[a-z,]+\])?==){py_old}(")'
                found.append(Change(path, re.compile(pin), rf"\g<1>{py_new}\g<2>", None))
            elif relative.startswith("examples/") and re.search(
                rf'^version = "{py_old}"$', path.read_text("utf-8"), re.M
            ):
                found.append(Change(path, re.compile(rf'^version = "{py_old}"$', re.M), f'version = "{py_new}"', 1))
        elif path.name == "__init__.py":
            found.append(Change(path, re.compile(rf'^__version__ = "{py_old}"', re.M), f'__version__ = "{py_new}"', 1))
        elif path.name == "package.json":
            found.append(
                Change(path, re.compile(rf'^  "version": "{npm_old}",$', re.M), f'  "version": "{npm_new}",', 1)
            )
        elif path.name == "Chart.yaml":
            found.append(Change(path, re.compile(rf"^version: {npm_old}$", re.M), f"version: {npm_new}", 1))
            found.append(Change(path, re.compile(rf'^appVersion: "{py_old}"$', re.M), f'appVersion: "{py_new}"', 1))
        elif path.name == "openapi.json":
            found.append(
                Change(path, re.compile(rf'^    "version": "{py_old}"$', re.M), f'    "version": "{py_new}"', 1)
            )
    return found


def stray_pins(root: Path, old: str) -> list[str]:
    """Pins between our packages to another version than theirs: the bump would leave them behind."""
    pin = re.compile(r'"(open-scheduler(?:-[a-z]+)?(?:\[[a-z,]+\])?==([^"]+))"')
    return [
        f"{path.relative_to(root).as_posix()}: {match.group(1)}, not =={old}"
        for path in sorted((root / "python").glob("*/pyproject.toml"))
        for match in pin.finditer(path.read_text("utf-8"))
        if match.group(2) != old
    ]


def excluding_ranges(root: Path, version: str) -> list[str]:
    """The plugins' `OPEN_SCHEDULER_REQUIRES` ranges (ours and the examples') that leave `version` out."""
    found: list[str] = []
    for path in sorted([*(root / "python").glob("*/src/**/*.py"), *(root / "examples").glob("*/src/**/*.py")]):
        for match in REQUIRES.finditer(path.read_text("utf-8")):
            try:
                allowed = Version(version) in SpecifierSet(match.group(1), prereleases=True)
            except InvalidSpecifier:
                allowed = False
            if not allowed:
                found.append(f"{path.relative_to(root).as_posix()}: OPEN_SCHEDULER_REQUIRES = {match.group(1)!r}")
    return found


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").split("\n\n")[0])
    parser.add_argument("version", help="the new version, such as 0.1.0 or 0.2.0rc1")
    parser.add_argument("--root", type=Path, default=ROOT, help="the repository (default: this script's)")
    parser.add_argument("--dry-run", action="store_true", help="list what would change, and change nothing")
    parser.add_argument("--no-lock", action="store_true", help="leave the uv.lock files alone")
    args = parser.parse_args(argv)
    root: Path = args.root
    new = spellings(args.version)
    old = spellings(current(root))
    if new == old:
        print(f"The packages are {new[0]} already: only the locks are left to check.")
    elif Version(new[0]) < Version(old[0]):
        print(f"warning: {new[0]} is lower than {old[0]}, the packages' version today", file=sys.stderr)
    if strays := stray_pins(root, old[0]):
        raise SystemExit("Pins between the packages disagree with their version:\n" + "\n".join(strays))
    planned: dict[Path, str] = {}
    problems: list[str] = []
    for change in changes(root, old, new):
        text = planned.get(change.path) or change.path.read_text("utf-8")
        text, done = change.pattern.subn(change.replacement, text)
        if change.count is not None and done != change.count:
            name = change.path.relative_to(root).as_posix()
            problems.append(f"{name}: expected {change.count} of {change.pattern.pattern!r}, found {done}")
        planned[change.path] = text
    if problems:
        raise SystemExit("A place the version lives has moved; teach scripts/bump_version.py:\n" + "\n".join(problems))
    locks = [root / folder for folder in LOCKED if (root / folder / "uv.lock").is_file()] if not args.no_lock else []
    for path, text in planned.items():
        if path.read_text("utf-8") != text:
            print(f"{'would change' if args.dry_run else 'changed'} {path.relative_to(root).as_posix()}")
            if not args.dry_run:
                path.write_text(text, "utf-8")
    for folder in locks:
        print(f"{'would run' if args.dry_run else 'running'} uv lock in {folder.relative_to(root).as_posix() or '.'}")
        if not args.dry_run:
            uv = shutil.which("uv")
            if uv is None:
                raise SystemExit("uv isn't on the PATH: run `uv lock` in each project yourself")
            subprocess.run([uv, "lock"], cwd=folder, check=True)
    for warning in excluding_ranges(root, new[0]):
        print(f"warning: excludes {new[0]}: {warning}", file=sys.stderr)
    if not args.dry_run:
        print(f"Now {new[0]} (npm: {new[1]}). Next: `just gen-client` (no change expected), the tests, and")
        print(f"`uv run python ../scripts/check-release-tag.py v{new[0]}` from python/.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
