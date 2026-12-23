"""Checks what a release publishes, before anything is uploaded. `just dists` builds it all and runs this; so does the
release workflow's build job (.github/workflows/release.yml), whose publishing jobs then upload these files unchanged.

    uv run python ../scripts/check_dists.py ../dist --version 0.1.0     # from python/

The folder holds `python/`, the four packages' sdists and wheels (PyPI); `npm/`, the three tarballs `pnpm pack` makes
(npm); and `chart/`, the packaged Helm chart (GHCR). It checks that:
- each file is there, named for the version: Python's spelling (0.1.0rc1) for the Python packages, npm's (0.1.0-rc.1)
  for the npm packages and the chart; and that nothing else is, since the publishing jobs upload the folders whole;
- each carries the repository's LICENSE and a README; the elements' tarball and the app's sdist and wheel carry the
  third-party notices, and the app's the web app: a non-empty `web_dist/index.html` and every asset it loads;
- none holds private or local files (`private/`, `.env`, keys, credentials, `__pycache__`, `node_modules`, databases);
- a Python package holds its code and its migrations; its metadata is valid, says its version, pins our other packages
  to it, and its README renders as PyPI renders it;
- an npm package's package.json says its version, isn't private, has no `workspace:` left, only ranges on the registry,
  no install scripts, public access, the repository's URL (npm's provenance needs it exactly), and our other packages
  at its version; the tarball holds the files its exports name and only what its `files` lists;
- the chart has its templates and only a chart's files, and its version (npm's spelling) and appVersion (the image's
  tag, Python's) are the release's.
Each problem goes to stderr, and it exits 1. It needs packaging, PyYAML and readme-renderer (run it with `uv run`, from
`python/`).
"""

import argparse
import importlib.util
import json
import re
import sys
import tarfile
import zipfile
from collections.abc import Callable
from functools import cache, partial
from pathlib import Path
from typing import Any, cast

import yaml
from packaging.metadata import Metadata
from packaging.utils import canonicalize_name
from packaging.version import Version
from readme_renderer.markdown import render

ROOT = Path(__file__).resolve().parent.parent
PYTHON = ("open-scheduler", "open-scheduler-ai", "open-scheduler-app", "open-scheduler-products")
NPM = ("core", "elements", "react")
CHART = "open-scheduler"
REPOSITORY = "git+https://github.com/open-scheduler-hq/open-scheduler.git"
NOTICES = "THIRD_PARTY_NOTICES.md"
WEB = "open_scheduler_app/web_dist"
# Where each package keeps its migrations, which a build that filters package data could drop without an error.
MIGRATIONS = {
    "open-scheduler": "open_scheduler/storage/migrations/versions/",
    "open-scheduler-ai": "open_scheduler_ai/migrations/",
    "open-scheduler-app": "open_scheduler_app/storage/migrations/versions/",
    "open-scheduler-products": "open_scheduler_products/migrations/",
}
# What must never be published, after .gitignore: a folder anywhere in a path, or a file's whole name: local and
# private files, keys, and the files tools keep credentials in.
PRIVATE_FOLDERS = frozenset(
    {"private", "secrets", ".git", ".claude", ".venv", "node_modules", "__pycache__", ".pytest_cache", ".hypothesis"}
)
PRIVATE_FILE = re.compile(
    r"\.env(\.(?!example$).+)?|\.DS_Store|CLAUDE\.local\.md|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?"
    r"|\.npmrc|\.pypirc|\.netrc|\.git-credentials|credentials\.json|client_secret.*\.json"
    r"|.+\.(pem|key|p12|pfx|pyc|pyo)|.+\.(db|sqlite|sqlite3)(-(wal|shm|journal))?"
)
# A file the app's index.html loads from its own folder: `src="/assets/…"`, `href="/assets/…"`.
LOADED = re.compile(rb'(?:src|href)="/?(assets/[^"?#]+)"')
# What an npm package's dependencies may name: a version, a range or a dist-tag on the registry; not a path, a link, a
# pnpm catalog or workspace, an alias, git, or a URL (each has a ":" or a "/").
REGISTRY_RANGE = re.compile(r"[\w\s.*^~<>=|-]+")
INSTALL_SCRIPTS = ("preinstall", "install", "postinstall")
NPM_ALWAYS = frozenset({"package.json", "README.md", "LICENSE"})  # npm packs these whatever `files` says
CHART_FILES = frozenset({"Chart.yaml", "values.yaml", "values.schema.json", "README.md", "LICENSE", ".helmignore"})


@cache
def bump_version() -> Any:
    """scripts/bump_version.py, beside this one, which spells the packages' version."""
    spec = importlib.util.spec_from_file_location("bump_version", Path(__file__).with_name("bump_version.py"))
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def spellings(version: str) -> tuple[str, str]:
    """`version` (either spelling) in Python's spelling and npm's: `0.2.0rc1` and `0.2.0-rc.1`."""
    return bump_version().spellings(version)


def table(manifest: dict[str, Any], key: str) -> dict[str, Any]:
    """A manifest's field that should be a table (an object), or an empty one."""
    value = manifest.get(key)
    return cast(dict[str, Any], value) if isinstance(value, dict) else {}


def members(path: Path) -> dict[str, bytes]:
    """Every entry in a wheel (zip) or a gzipped tarball, by its name; a folder's is empty."""
    if path.suffix == ".whl":
        with zipfile.ZipFile(path) as archive:
            return {name: archive.read(name) for name in archive.namelist()}
    found: dict[str, bytes] = {}
    with tarfile.open(path, "r:gz") as archive:
        for member in archive.getmembers():
            data = archive.extractfile(member) if member.isfile() else None
            found[member.name.removeprefix("./")] = data.read() if data is not None else b""
    return found


def is_private(name: str) -> bool:
    parts = [part for part in name.split("/") if part]
    return bool(PRIVATE_FOLDERS.intersection(parts)) or bool(parts and PRIVATE_FILE.fullmatch(parts[-1]))


def carries(files: dict[str, bytes], wanted: dict[str, bytes | None]) -> list[str]:
    """The problems with the files `wanted`: each must be there and, unless None, hold exactly that."""
    problems: list[str] = []
    for name, data in wanted.items():
        if name not in files:
            problems.append(f"lacks {name}")
        elif data is not None and files[name] != data:
            problems.append(f"{name} isn't the repository's")
    return problems


def metadata_problems(raw: bytes, project: str, version: str) -> list[str]:
    """A wheel's METADATA or an sdist's PKG-INFO: what PyPI would refuse, or show wrong."""
    try:
        metadata = Metadata.from_email(raw, validate=True)
    except ExceptionGroup as error:
        return [f"its metadata isn't valid: {'; '.join(str(cause) for cause in error.exceptions)}"]
    except ValueError as error:
        return [f"its metadata isn't valid: {error}"]
    problems: list[str] = []
    if canonicalize_name(metadata.name) != project:
        problems.append(f"its metadata names {metadata.name}, not {project}")
    if metadata.version != Version(version):
        problems.append(f"its metadata says {metadata.version}, not {version}")
    for requirement in metadata.requires_dist or []:
        if canonicalize_name(requirement.name) in PYTHON and str(requirement.specifier) != f"=={version}":
            problems.append(f"requires {requirement}, not =={version}: our packages move together")
    kind, *parameters = [part.strip() for part in (metadata.description_content_type or "").split(";")]
    variant = dict(part.split("=", 1) for part in parameters if "=" in part).get("variant", "GFM")
    if not (metadata.description or "").strip():
        problems.append("has no README (its description is empty)")
    elif kind != "text/markdown":
        problems.append(f"its README isn't Markdown ({kind or 'no content type'})")
    elif not (render(metadata.description or "", variant=variant) or "").strip():
        problems.append("its README renders as an empty page on PyPI")
    return problems


def python_problems(
    files: dict[str, bytes], *, wheel: bool, project: str, version: str, license_text: bytes, notices: bytes
) -> list[str]:
    top = f"{project.replace('-', '_')}-{version}"
    if wheel:
        wanted: dict[str, bytes | None] = {f"{top}.dist-info/licenses/LICENSE": license_text}
        raw = files.get(f"{top}.dist-info/METADATA")
        web = WEB
    else:
        wanted = {f"{top}/LICENSE": license_text, f"{top}/README.md": None}
        raw = files.get(f"{top}/PKG-INFO")
        web = f"{top}/src/{WEB}"
    code = "" if wheel else f"{top}/src/"
    wanted[f"{code}{project.replace('-', '_')}/__init__.py"] = None
    if project == "open-scheduler-app":
        wanted |= {f"{web}/index.html": None, f"{web}/{NOTICES}": notices}
    problems = carries(files, wanted)
    migrations = code + MIGRATIONS[project]
    if not any(
        re.fullmatch(r"[^/]+\.py", name.removeprefix(migrations)) for name in files if name.startswith(migrations)
    ):
        problems.append(f"has no migrations in {migrations}")
    if project == "open-scheduler-app" and f"{web}/index.html" in files:
        problems += web_app_problems(files, web)
    if raw is None:
        problems.append("lacks its metadata (METADATA or PKG-INFO)")
    else:
        problems += metadata_problems(raw, project, version)
    return problems


def web_app_problems(files: dict[str, bytes], web: str) -> list[str]:
    """The app's web build: an index.html that loads its assets, each of them there."""
    index = files[f"{web}/index.html"]
    if not index.strip():
        return [f"its {web}/index.html is empty"]
    loaded = sorted({found.decode() for found in LOADED.findall(index)})
    if not loaded:
        return [f"its {web}/index.html loads no assets: not Vite's build of the web app"]
    return [f"lacks {web}/{name}, which index.html loads" for name in loaded if f"{web}/{name}" not in files]


def exported(value: object) -> list[str]:
    """The files an npm manifest's `exports` (or `main`, `types`) names, but patterns."""
    if isinstance(value, str):
        return [value] if "*" not in value else []
    if isinstance(value, dict):
        return [name for item in cast(dict[str, object], value).values() for name in exported(item)]
    if isinstance(value, list):
        return [name for item in cast(list[object], value) for name in exported(item)]
    return []


def npm_problems(
    files: dict[str, bytes], *, folder: str, version: str, license_text: bytes, notices: bytes
) -> list[str]:
    wanted: dict[str, bytes | None] = {"package/LICENSE": license_text, "package/README.md": None}
    if folder == "elements":  # the one that bundles Bryntum's styles and Font Awesome's font
        wanted[f"package/{NOTICES}"] = notices
    problems = carries(files, wanted)
    raw = files.get("package/package.json")
    if raw is None:
        return [*problems, "lacks package/package.json"]
    if b"workspace:" in raw:
        problems.append("its package.json still has a workspace: range (pack with pnpm, which rewrites it)")
    manifest: dict[str, Any] = json.loads(raw)
    if manifest.get("name") != f"@open-scheduler/{folder}":
        problems.append(f"its package.json names {manifest.get('name')}, not @open-scheduler/{folder}")
    if manifest.get("version") != version:
        problems.append(f"its package.json says {manifest.get('version')}, not {version}")
    if manifest.get("private"):
        problems.append("its package.json says private: npm refuses to publish it")
    if table(manifest, "publishConfig").get("access") != "public":
        problems.append("its publishConfig.access isn't public: npm makes a scoped package private")
    if table(manifest, "repository").get("url") != REPOSITORY:
        problems.append(f"its repository.url isn't {REPOSITORY}, which npm's provenance needs exactly")
    for field in ("dependencies", "peerDependencies", "optionalDependencies"):
        for name, wanted_version in table(manifest, field).items():
            if name.startswith("@open-scheduler/") and wanted_version != version:
                problems.append(f"its {field} want {name} {wanted_version}, not {version}")
            elif not (isinstance(wanted_version, str) and REGISTRY_RANGE.fullmatch(wanted_version)):
                problems.append(f"its {field} want {name} {wanted_version}, which isn't a range on the registry")
    for script in INSTALL_SCRIPTS:
        if script in table(manifest, "scripts"):
            problems.append(f"it runs {script} when it's installed (scripts.{script})")
    listed = manifest.get("files")
    entries = cast(list[object], listed) if isinstance(listed, list) else []
    shipped = NPM_ALWAYS | {str(entry).removeprefix("./").rstrip("/") for entry in entries}
    for name in sorted(files):
        top = name.removeprefix("package/").split("/", 1)[0]
        if name.startswith("package/") and top and top not in shipped:
            problems.append(f"ships {name}, which its files field doesn't name")
    targets = exported([manifest.get("main"), manifest.get("types"), manifest.get("exports")])
    for target in sorted({f"package/{target.removeprefix('./')}" for target in targets}):
        if target not in files:
            problems.append(f"lacks {target}, which its package.json names (built before packing?)")
    return problems


def chart_problems(files: dict[str, bytes], *, version: str, app_version: str, license_text: bytes) -> list[str]:
    problems = carries(files, {f"{CHART}/LICENSE": license_text, f"{CHART}/README.md": None})
    for name in sorted(files):
        inside = name.removeprefix(f"{CHART}/")
        if inside == name or (
            inside not in CHART_FILES and not inside.startswith("templates/") and inside != "templates"
        ):
            problems.append(f"holds {name}, which isn't part of the chart")
    if not any(re.fullmatch(rf"{CHART}/templates/[^/]+\.(yaml|tpl|txt)", name) for name in files):
        problems.append("has no templates")
    raw = files.get(f"{CHART}/Chart.yaml")
    if raw is None:
        return [*problems, f"lacks {CHART}/Chart.yaml"]
    chart: dict[str, Any] = yaml.safe_load(raw) or {}
    if chart.get("name") != CHART:
        problems.append(f"its name is {chart.get('name')}, not {CHART}")
    if str(chart.get("version")) != version:
        problems.append(f"its version is {chart.get('version')}, not {version}")
    if str(chart.get("appVersion")) != app_version:
        problems.append(f"its appVersion is {chart.get('appVersion')}, not {app_version} (the image's tag)")
    return problems


def check(folder: Path, version: str, root: Path = ROOT) -> tuple[int, list[str]]:
    """How many files are expected, and the problems with `folder`'s, each starting with the file's path."""
    if not folder.is_dir():
        return 0, [f"{folder} isn't a folder: build it with `just dists`"]
    python, npm = spellings(version)
    license_text = (root / "LICENSE").read_bytes()
    notices = (root / NOTICES).read_bytes()
    expected: dict[str, Callable[[dict[str, bytes]], list[str]]] = {}
    for project in PYTHON:
        top = f"{project.replace('-', '_')}-{python}"
        for name, wheel in ((f"python/{top}.tar.gz", False), (f"python/{top}-py3-none-any.whl", True)):
            expected[name] = partial(
                python_problems,
                wheel=wheel,
                project=project,
                version=python,
                license_text=license_text,
                notices=notices,
            )
    for folder_name in NPM:
        expected[f"npm/open-scheduler-{folder_name}-{npm}.tgz"] = partial(
            npm_problems, folder=folder_name, version=npm, license_text=license_text, notices=notices
        )
    expected[f"chart/{CHART}-{npm}.tgz"] = partial(
        chart_problems, version=npm, app_version=python, license_text=license_text
    )
    found = sorted(path.relative_to(folder).as_posix() for path in folder.rglob("*") if not path.is_dir())
    problems = [
        f"{name}: unexpected (the publishing jobs upload the folders whole)" for name in found if name not in expected
    ]
    for name, problems_of in expected.items():
        if name not in found:
            problems.append(f"{name}: missing")
            continue
        try:
            files = members(folder / name)
        except (OSError, tarfile.TarError, zipfile.BadZipFile) as error:
            problems.append(f"{name}: can't be read: {error}")
            continue
        problems += [f"{name}: holds {member}, which must not be published" for member in files if is_private(member)]
        problems += [f"{name}: {problem}" for problem in problems_of(files)]
    return len(expected), problems


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").split("\n\n")[0])
    parser.add_argument("folder", type=Path, help="what `just dists` built (dist/)")
    parser.add_argument("--version", required=True, help="the release's version, in Python's or npm's spelling")
    parser.add_argument("--root", type=Path, default=ROOT, help="the repository (default: this script's)")
    args = parser.parse_args(argv)
    count, problems = check(args.folder, args.version, args.root)
    if problems:
        for problem in problems:
            print(problem, file=sys.stderr)
        return 1
    python, npm = spellings(args.version)
    print(f"check_dists: ok: {count} files for {python} (npm's spelling: {npm})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
