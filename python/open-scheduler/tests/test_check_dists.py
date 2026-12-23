"""The check of what a release publishes (`scripts/check_dists.py`), on small fake artifacts: a good set passes, and
each problem it looks for is named. `just dists` builds the real ones and runs it; so does the release's build job,
whose publishing jobs then upload the folders whole."""

import importlib.util
import io
import json
import shutil
import subprocess
import tarfile
import zipfile
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest

REPO = Path(__file__).resolve().parents[3]
SCRIPTS = REPO / "scripts"
LICENSE = (REPO / "LICENSE").read_bytes()
NOTICES = (REPO / "THIRD_PARTY_NOTICES.md").read_bytes()
README = b"# Open Scheduler\n\nOne timeline for people and things: **scheduling**, as a library and an app.\n"
URL = "git+https://github.com/open-scheduler-hq/open-scheduler.git"
PYTHON = ["open-scheduler", "open-scheduler-products", "open-scheduler-ai", "open-scheduler-app"]
NPM = ["core", "elements", "react"]
WEB = "open_scheduler_app/web_dist"
# Where each package keeps its migrations (the app's web build loads its assets as Vite writes them).
MIGRATIONS = {
    "open-scheduler": "open_scheduler/storage/migrations/versions/",
    "open-scheduler-products": "open_scheduler_products/migrations/",
    "open-scheduler-ai": "open_scheduler_ai/migrations/",
    "open-scheduler-app": "open_scheduler_app/storage/migrations/versions/",
}
INDEX = b"""<!doctype html>
<html><head>
<script type="module" crossorigin src="/assets/index-8_Ax-PC3.js"></script>
<link rel="stylesheet" crossorigin href="/assets/index-C7KqMjzl.css">
<link rel="icon" href="/favicon.svg">
</head><body><div id="root"></div></body></html>
"""


def load(path: Path, name: str) -> ModuleType:
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


checker = load(SCRIPTS / "check_dists.py", "check_dists")

Files = dict[str, bytes]


def metadata(project: str, version: str) -> bytes:
    lines = [
        "Metadata-Version: 2.4",
        f"Name: {project}",
        f"Version: {version}",
        "Summary: Open Scheduler",
        "License-Expression: MIT",
        "License-File: LICENSE",
        "Requires-Python: >=3.11",
        *([] if project == "open-scheduler" else [f"Requires-Dist: open-scheduler[server]=={version}"]),
        "Requires-Dist: fastapi>=0.120",
        "Description-Content-Type: text/markdown",
    ]
    return ("\n".join(lines) + "\n\n").encode() + README


def artifacts(version: str) -> dict[str, Files]:
    """A good set for `version`: each artifact's path in the folder, and the files in it."""
    python, npm = checker.spellings(version)
    found: dict[str, Files] = {}
    for project in PYTHON:
        top = f"{project.replace('-', '_')}-{python}"
        sdist = {f"{top}/PKG-INFO": metadata(project, python), f"{top}/LICENSE": LICENSE, f"{top}/README.md": README}
        sdist[f"{top}/pyproject.toml"] = b'[project]\nname = "x"\n'
        sdist[f"{top}/.env.example"] = b"OPEN_SCHEDULER_PORT=8080\n"  # an example is no secret
        wheel = {f"{top}.dist-info/METADATA": metadata(project, python), f"{top}.dist-info/licenses/LICENSE": LICENSE}
        package = project.replace("-", "_")
        for name in (f"{package}/__init__.py", f"{MIGRATIONS[project]}0001_first.py"):
            sdist[f"{top}/src/{name}"] = b"x = 1\n"
            wheel[name] = b"x = 1\n"
        if project == "open-scheduler-app":
            for name, text in (
                ("index.html", INDEX),
                ("assets/index-8_Ax-PC3.js", b"export {};\n"),
                ("assets/index-C7KqMjzl.css", b"body{}\n"),
                ("THIRD_PARTY_NOTICES.md", NOTICES),
            ):
                sdist[f"{top}/src/{WEB}/{name}"] = text
                wheel[f"{WEB}/{name}"] = text
        found[f"python/{top}.tar.gz"] = sdist
        found[f"python/{top}-py3-none-any.whl"] = wheel
    for name in NPM:
        manifest = {
            "name": f"@open-scheduler/{name}",
            "version": npm,
            "license": "MIT",
            "repository": {"type": "git", "url": URL, "directory": f"js/{name}"},
            "files": ["dist"],
            "main": "./dist/index.js",
            "types": "./dist/index.d.ts",
            "exports": {".": {"types": "./dist/index.d.ts", "import": "./dist/index.js"}, "./x": "./dist/x.js"},
            "dependencies": {"intl-messageformat": "^12.2.1"},
            "peerDependencies": {"@bryntum/scheduler-community": "~8.0.2"},
            "publishConfig": {"access": "public", "provenance": True},
            "scripts": {"build": "vite build", "prepack": "node ../pack-files.mjs", "test": "vitest run"},
        }
        if name != "core":
            manifest["dependencies"] = {
                "@open-scheduler/core" if name == "elements" else "@open-scheduler/elements": npm
            }
        files = {"package/package.json": json.dumps(manifest, indent=2).encode(), "package/LICENSE": LICENSE}
        files |= {"package/README.md": README, "package/dist/index.js": b"", "package/dist/index.d.ts": b""}
        files["package/dist/x.js"] = b""
        if name == "elements":  # as its files field says
            files["package/THIRD_PARTY_NOTICES.md"] = NOTICES
            manifest["files"] = ["dist", "THIRD_PARTY_NOTICES.md"]
            files["package/package.json"] = json.dumps(manifest, indent=2).encode()
        found[f"npm/open-scheduler-{name}-{npm}.tgz"] = files
    chart = f"apiVersion: v2\nname: open-scheduler\nversion: {npm}\nappVersion: {python}\n".encode()
    found[f"chart/open-scheduler-{npm}.tgz"] = {
        "open-scheduler/Chart.yaml": chart,
        "open-scheduler/values.yaml": b"image: {}\n",
        "open-scheduler/values.schema.json": b"{}",
        "open-scheduler/.helmignore": b".DS_Store\n",
        "open-scheduler/templates/deployment.yaml": b"kind: Deployment\n",
        "open-scheduler/LICENSE": LICENSE,
        "open-scheduler/README.md": README,
    }
    return found


def write(folder: Path, found: dict[str, Files]) -> Path:
    for name, files in found.items():
        path = folder / name
        path.parent.mkdir(parents=True, exist_ok=True)
        if name.endswith(".whl"):
            with zipfile.ZipFile(path, "w") as archive:
                for member, data in files.items():
                    archive.writestr(member, data)
        else:
            with tarfile.open(path, "w:gz") as archive:
                for member, data in files.items():
                    info = tarfile.TarInfo(member)
                    info.size = len(data)
                    archive.addfile(info, io.BytesIO(data))
    return folder


def check(folder: Path, version: str, capsys: pytest.CaptureFixture[str]) -> tuple[int, str, str]:
    code = checker.main([str(folder), "--version", version])
    out, err = capsys.readouterr()
    return code, out, err


def fails_with(folder: Path, version: str, capsys: pytest.CaptureFixture[str], *expected: str) -> str:
    code, out, err = check(folder, version, capsys)
    assert code == 1 and out == "", (out, err)
    for words in expected:
        assert words in err, (words, err)
    return err


@pytest.mark.parametrize("version", ["0.1.0", "0.2.0rc1", "0.2.0-rc.1", "0.1.0.dev0"])
def test_a_good_set_passes(version: str, tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    folder = write(tmp_path / "dist", artifacts(version))
    code, out, err = check(folder, version, capsys)
    assert (code, err) == (0, "")
    python, npm = checker.spellings(version)
    assert out.strip() == f"check_dists: ok: 12 files for {python} (npm's spelling: {npm})"


@pytest.mark.parametrize("name", sorted(artifacts("0.1.0")))
def test_each_file_that_is_missing_is_named(name: str, tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    found = artifacts("0.1.0")
    del found[name]
    fails_with(write(tmp_path / "dist", found), "0.1.0", capsys, f"{name}: missing")


@pytest.mark.parametrize(
    "extra", ["python/open_scheduler-0.0.9-py3-none-any.whl", "python/.gitignore", "npm/notes.txt", "SHA256SUMS"]
)
def test_a_file_left_over_is_named(extra: str, tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    """The publishing jobs upload the folders whole: a wheel of an older build would go to PyPI with the new ones."""
    folder = write(tmp_path / "dist", artifacts("0.1.0"))
    (folder / extra).write_bytes(b"")
    fails_with(folder, "0.1.0", capsys, f"{extra}: unexpected")


def test_artifacts_of_another_version_are_all_named(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    folder = write(tmp_path / "dist", artifacts("0.1.0"))
    err = fails_with(
        folder, "0.1.1", capsys, "python/open_scheduler-0.1.1.tar.gz: missing", "chart/open-scheduler-0.1.0"
    )
    assert err.count(": missing") == 12 and err.count(": unexpected") == 12, err


def test_every_problem_is_listed_at_once(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    found = artifacts("0.1.0")
    del found["npm/open-scheduler-react-0.1.0.tgz"]["package/LICENSE"]
    del found["chart/open-scheduler-0.1.0.tgz"]["open-scheduler/README.md"]
    fails_with(
        write(tmp_path / "dist", found),
        "0.1.0",
        capsys,
        "react-0.1.0.tgz: lacks",
        "chart/open-scheduler-0.1.0.tgz: lacks",
    )


# Where each kind of artifact keeps its license, README and notices, in the good set for 0.1.0.
LICENSES = {
    "python/open_scheduler-0.1.0.tar.gz": "open_scheduler-0.1.0/LICENSE",
    "python/open_scheduler_ai-0.1.0-py3-none-any.whl": "open_scheduler_ai-0.1.0.dist-info/licenses/LICENSE",
    "npm/open-scheduler-core-0.1.0.tgz": "package/LICENSE",
    "chart/open-scheduler-0.1.0.tgz": "open-scheduler/LICENSE",
}
READMES = {
    "python/open_scheduler_products-0.1.0.tar.gz": "open_scheduler_products-0.1.0/README.md",
    "npm/open-scheduler-react-0.1.0.tgz": "package/README.md",
    "chart/open-scheduler-0.1.0.tgz": "open-scheduler/README.md",
}
NOTICED = {
    "npm/open-scheduler-elements-0.1.0.tgz": "package/THIRD_PARTY_NOTICES.md",
    "python/open_scheduler_app-0.1.0-py3-none-any.whl": f"{WEB}/THIRD_PARTY_NOTICES.md",
    "python/open_scheduler_app-0.1.0.tar.gz": f"open_scheduler_app-0.1.0/src/{WEB}/THIRD_PARTY_NOTICES.md",
}
WEB_APPS = {
    "python/open_scheduler_app-0.1.0-py3-none-any.whl": f"{WEB}/index.html",
    "python/open_scheduler_app-0.1.0.tar.gz": f"open_scheduler_app-0.1.0/src/{WEB}/index.html",
}


@pytest.mark.parametrize(("name", "member"), [*LICENSES.items(), *READMES.items(), *NOTICED.items(), *WEB_APPS.items()])
def test_a_license_readme_notices_or_web_app_left_out_is_named(
    name: str, member: str, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """A tarball packed with --ignore-scripts has no LICENSE and packs without an error; a wheel built before the web
    app has none either."""
    found = artifacts("0.1.0")
    del found[name][member]
    fails_with(write(tmp_path / "dist", found), "0.1.0", capsys, f"{name}: lacks {member}")


@pytest.mark.parametrize(("name", "member"), [*LICENSES.items(), *NOTICED.items()])
def test_a_license_or_notices_other_than_the_repositorys_are_named(
    name: str, member: str, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    found = artifacts("0.1.0")
    found[name][member] = b"All rights reserved.\n"
    fails_with(write(tmp_path / "dist", found), "0.1.0", capsys, f"{name}: {member} isn't the repository's")


PRIVATE = [
    ".npmrc",
    "src/.pypirc",
    ".netrc",
    ".git-credentials",
    "tests/credentials.json",
    "client_secret_1234-abc.apps.googleusercontent.com.json",
    "keystore.p12",
    "cert.pfx",
    "private/notes.md",
    "secrets/token",
    ".env",
    ".env.production",
    "deploy/server.pem",
    "jwt.key",
    "keys/id_rsa",
    "keys/id_ed25519.pub",
    "src/__pycache__/x.cpython-314.pyc",
    "src/x.pyc",
    "node_modules/left-pad/index.js",
    "tests/test.db",
    "data/app.sqlite3",
    "data/app.sqlite3-wal",
    ".DS_Store",
    "CLAUDE.local.md",
    ".git/config",
]


# Where each kind of artifact keeps its files.
PREFIXES = {
    "python/open_scheduler-0.1.0.tar.gz": "open_scheduler-0.1.0/",
    "python/open_scheduler_ai-0.1.0-py3-none-any.whl": "",
    "npm/open-scheduler-core-0.1.0.tgz": "package/",
    "chart/open-scheduler-0.1.0.tgz": "open-scheduler/",
}


@pytest.mark.parametrize("member", PRIVATE)
@pytest.mark.parametrize("name", list(PREFIXES))
def test_private_or_local_files_are_named(
    name: str, member: str, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    found = artifacts("0.1.0")
    path = PREFIXES[name] + member
    found[name][path] = b"x"
    fails_with(write(tmp_path / "dist", found), "0.1.0", capsys, f"{name}: holds {path}, which must not be published")


WHEEL = "python/open_scheduler_app-0.1.0-py3-none-any.whl"
WHEEL_METADATA = "open_scheduler_app-0.1.0.dist-info/METADATA"
SDIST = "python/open_scheduler_ai-0.1.0.tar.gz"
SDIST_METADATA = "open_scheduler_ai-0.1.0/PKG-INFO"


@pytest.mark.parametrize(
    ("old", "new", "expected"),
    [
        ("Name: {project}", "Name: {project} !", "its metadata isn't valid"),
        ("Metadata-Version: 2.4", "Metadata-Version: 9.9", "its metadata isn't valid"),
        ("Version: 0.1.0", "Version: 0.0.9", "its metadata says 0.0.9, not 0.1.0"),
        ("Name: {project}", "Name: {project}-x", "its metadata names {project}-x"),
        ("open-scheduler[server]==0.1.0", "open-scheduler[server]==0.0.9", "requires open-scheduler[server]==0.0.9"),
        ("open-scheduler[server]==0.1.0", "open-scheduler[server]>=0.1.0", "requires open-scheduler[server]>=0.1.0"),
        ("text/markdown", "text/plain", "its README isn't Markdown (text/plain)"),
        ("text/markdown", "text/markdown; variant=Nonesuch", "its metadata isn't valid"),
        (README.decode(), "<!-- nothing -->\n", "its README renders as an empty page on PyPI"),
    ],
)
@pytest.mark.parametrize(
    ("name", "member", "project"),
    [(WHEEL, WHEEL_METADATA, "open-scheduler-app"), (SDIST, SDIST_METADATA, "open-scheduler-ai")],
)
def test_python_metadata_that_pypi_would_refuse_or_show_wrong_is_named(
    name: str,
    member: str,
    project: str,
    old: str,
    new: str,
    expected: str,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    found = artifacts("0.1.0")
    old, new, expected = (text.format(project=project) for text in (old, new, expected))
    text = found[name][member].decode()
    assert old in text, (old, text)
    found[name][member] = text.replace(old, new, 1).encode()
    fails_with(write(tmp_path / "dist", found), "0.1.0", capsys, f"{name}: {expected}")


def test_a_python_package_without_a_readme_is_named(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    found = artifacts("0.1.0")
    text = found[WHEEL][WHEEL_METADATA]
    found[WHEEL][WHEEL_METADATA] = text[: text.index(b"\n\n") + 2]
    fails_with(write(tmp_path / "dist", found), "0.1.0", capsys, f"{WHEEL}: has no README")


TARBALL = "npm/open-scheduler-elements-0.1.0.tgz"


CORE = "dependencies.@open-scheduler/core"
OTHER_CASE = URL.replace("open-scheduler-hq", "Open-Scheduler-HQ")


@pytest.mark.parametrize(
    ("key", "value", "expected"),
    [
        (CORE, "workspace:*", "workspace:"),
        (CORE, "0.0.9", "@open-scheduler/core 0.0.9, not 0.1.0"),
        (CORE, "^0.1.0", "@open-scheduler/core ^0.1.0, not 0.1.0"),
        ("version", "0.0.9", "its package.json says 0.0.9"),
        ("name", "@open-scheduler/other", "its package.json names @open-scheduler/other"),
        ("publishConfig", None, "publishConfig.access isn't public"),
        ("publishConfig.access", "restricted", "publishConfig.access isn't public"),
        ("repository.url", OTHER_CASE, URL),
        ("repository", None, URL),
    ],
)
def test_an_npm_manifest_that_npm_would_refuse_or_install_wrong_is_named(
    key: str, value: str | None, expected: str, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """npm's provenance needs the repository's URL exactly, case and all; a scoped package is private without public
    access; a `workspace:` range installs nowhere; and our packages move together. `key` is a dotted path, and a value
    of None removes it."""
    found = artifacts("0.1.0")
    manifest = json.loads(found[TARBALL]["package/package.json"])
    *parents, last = key.split(".", 1) if key.startswith("dependencies.") else key.split(".")
    table: dict[str, Any] = manifest
    for parent in parents:
        table = table[parent]
    if value is None:
        del table[last]
    else:
        table[last] = value
    found[TARBALL]["package/package.json"] = json.dumps(manifest).encode()
    fails_with(write(tmp_path / "dist", found), "0.1.0", capsys, f"{TARBALL}: ", expected)


@pytest.mark.parametrize("member", ["package/dist/index.js", "package/dist/index.d.ts", "package/dist/x.js"])
def test_an_npm_tarball_without_a_file_its_exports_name_is_named(
    member: str, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """`pnpm pack` before `pnpm build` packs no `dist`, and says nothing."""
    found = artifacts("0.1.0")
    del found[TARBALL][member]
    fails_with(write(tmp_path / "dist", found), "0.1.0", capsys, f"{TARBALL}: lacks {member}")


@pytest.mark.parametrize("project", PYTHON)
@pytest.mark.parametrize("kind", ["sdist", "wheel"])
@pytest.mark.parametrize("what", ["code", "migrations"])
def test_a_python_package_without_its_code_or_migrations_is_named(
    project: str, kind: str, what: str, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """A build that missed the package's folder, or its migrations (package data a filter can drop), still builds."""
    found = artifacts("0.1.0")
    top = f"{project.replace('-', '_')}-0.1.0"
    name = f"python/{top}.tar.gz" if kind == "sdist" else f"python/{top}-py3-none-any.whl"
    member = f"{project.replace('-', '_')}/__init__.py" if what == "code" else f"{MIGRATIONS[project]}0001_first.py"
    member = f"{top}/src/{member}" if kind == "sdist" else member
    del found[name][member]
    expected = f"lacks {member}" if what == "code" else f"has no migrations in {member.rsplit('/', 1)[0]}/"
    fails_with(write(tmp_path / "dist", found), "0.1.0", capsys, f"{name}: {expected}")


@pytest.mark.parametrize(
    ("change", "expected"),
    [
        ({"index.html": b""}, "index.html is empty"),
        ({"index.html": b"<!doctype html><div id=root></div>"}, "index.html loads no assets"),
        ({"assets/index-8_Ax-PC3.js": None}, "lacks open_scheduler_app/web_dist/assets/index-8_Ax-PC3.js"),
        ({"assets/index-C7KqMjzl.css": None}, "lacks open_scheduler_app/web_dist/assets/index-C7KqMjzl.css"),
    ],
)
@pytest.mark.parametrize("kind", ["sdist", "wheel"])
def test_a_web_app_that_wouldnt_load_is_named(
    kind: str, change: dict[str, bytes | None], expected: str, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    found = artifacts("0.1.0")
    top = "open_scheduler_app-0.1.0"
    name = f"python/{top}.tar.gz" if kind == "sdist" else f"python/{top}-py3-none-any.whl"
    prefix = f"{top}/src/{WEB}/" if kind == "sdist" else f"{WEB}/"
    for member, data in change.items():
        if data is None:
            del found[name][prefix + member]
        else:
            found[name][prefix + member] = data
    if kind == "sdist":
        expected = expected.replace("lacks open_scheduler_app/", f"lacks {top}/src/open_scheduler_app/")
    fails_with(write(tmp_path / "dist", found), "0.1.0", capsys, f"{name}: ", expected)


@pytest.mark.parametrize(
    ("key", "value", "expected"),
    [
        ("private", True, "its package.json says private"),
        (
            "dependencies.left-pad",
            "file:../left-pad",
            "want left-pad file:../left-pad, which isn't a range on the registry",
        ),
        ("dependencies.left-pad", "link:../left-pad", "isn't a range on the registry"),
        ("dependencies.openapi-fetch", "catalog:", "isn't a range on the registry"),
        ("peerDependencies.react", "git+https://github.com/facebook/react.git", "isn't a range on the registry"),
        ("optionalDependencies.left-pad", "github:someone/left-pad", "isn't a range on the registry"),
        ("dependencies.left-pad", "someone/left-pad", "isn't a range on the registry"),
        ("dependencies.left-pad", "https://example.com/left-pad.tgz", "isn't a range on the registry"),
        ("scripts.preinstall", "node x.js", "runs preinstall when it's installed"),
        ("scripts.install", "node-gyp rebuild", "runs install when it's installed"),
        ("scripts.postinstall", "curl x | sh", "runs postinstall when it's installed"),
    ],
)
def test_an_npm_package_that_installs_other_than_from_the_registry_is_named(
    key: str, value: object, expected: str, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """A range that isn't the registry's (a path, a link, a pnpm catalog, git, a URL) installs other code than the
    release's, or nothing; an install script runs on every host that installs it; `private` refuses to publish."""
    found = artifacts("0.1.0")
    manifest = json.loads(found[TARBALL]["package/package.json"])
    table, last = key.split(".", 1) if "." in key else ("", key)
    (manifest.setdefault(table, {}) if table else manifest)[last] = value
    found[TARBALL]["package/package.json"] = json.dumps(manifest).encode()
    fails_with(write(tmp_path / "dist", found), "0.1.0", capsys, f"{TARBALL}: ", expected)


@pytest.mark.parametrize("member", ["package/src/index.ts", "package/test/x.test.ts", "package/vite.config.ts"])
def test_an_npm_tarball_with_files_its_files_field_doesnt_name_is_named(
    member: str, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """Each package ships `dist` (and the elements their notices), as its `files` says, besides what npm always packs:
    package.json, the README and the LICENSE."""
    found = artifacts("0.1.0")
    found[TARBALL][member] = b"x"
    fails_with(write(tmp_path / "dist", found), "0.1.0", capsys, f"{TARBALL}: ships {member}, which its files")


CHART_FILE = "chart/open-scheduler-0.1.0.tgz"


def test_a_chart_without_templates_is_named(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    found = artifacts("0.1.0")
    del found[CHART_FILE]["open-scheduler/templates/deployment.yaml"]
    fails_with(write(tmp_path / "dist", found), "0.1.0", capsys, f"{CHART_FILE}: has no templates")


@pytest.mark.parametrize("member", ["open-scheduler/ci/secret-values.yaml", "open-scheduler/notes.txt", "other/x.yaml"])
def test_a_chart_with_files_a_chart_doesnt_have_is_named(
    member: str, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """The chart's folder holds Chart.yaml, the values, their schema, the templates, the README and the LICENSE; the
    values files CI renders it with (deploy/helm/ci/) stay out."""
    found = artifacts("0.1.0")
    found[CHART_FILE][member] = b"password: hunter2\n"
    fails_with(write(tmp_path / "dist", found), "0.1.0", capsys, f"{CHART_FILE}: holds {member}, which isn't part of")


@pytest.mark.parametrize(
    ("line", "expected"),
    [
        ("version: 0.1.1", "its version is 0.1.1, not 0.1.0"),
        ("appVersion: 0.1.1", "its appVersion is 0.1.1, not 0.1.0"),
    ],
)
def test_a_chart_of_another_version_is_named(
    line: str, expected: str, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    found = artifacts("0.1.0")
    name, member = "chart/open-scheduler-0.1.0.tgz", "open-scheduler/Chart.yaml"
    key = line.split(":")[0]
    text = found[name][member].decode().splitlines()
    found[name][member] = "\n".join(line if row.startswith(f"{key}:") else row for row in text).encode()
    fails_with(write(tmp_path / "dist", found), "0.1.0", capsys, f"{name}: ", expected)


def test_a_chart_with_a_pre_releases_two_spellings_passes(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    """The chart's version is SemVer (npm's spelling), its appVersion the image's tag (Python's)."""
    found = artifacts("0.2.0rc1")
    assert (
        b"version: 0.2.0-rc.1\nappVersion: 0.2.0rc1\n"
        in found["chart/open-scheduler-0.2.0-rc.1.tgz"]["open-scheduler/Chart.yaml"]
    )
    assert check(write(tmp_path / "dist", found), "0.2.0rc1", capsys)[0] == 0


def test_a_folder_that_isnt_there_is_named(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    fails_with(tmp_path / "nowhere", "0.1.0", capsys, "isn't a folder")


def test_the_checker_expects_every_package_a_release_publishes() -> None:
    """The packages `scripts/check-release-tag.py` holds to the tag are the ones the checker expects."""
    tag = load(SCRIPTS / "check-release-tag.py", "check_release_tag")
    published = [name for name, _ in tag.versions(REPO) if not name.startswith("the chart's")]
    assert sorted(published) == sorted([*checker.PYTHON, *(f"@open-scheduler/{name}" for name in checker.NPM)])


@pytest.mark.skipif(shutil.which("git") is None or not (REPO / ".git").exists(), reason="needs the git checkout")
def test_what_just_dists_builds_is_never_committed() -> None:
    for path in ("dist/python/open_scheduler-0.1.0.tar.gz", "dist/npm/x.tgz", "dist/chart/open-scheduler-0.1.0.tgz"):
        assert subprocess.run(["git", "check-ignore", "-q", path], cwd=REPO, check=False).returncode == 0, path
