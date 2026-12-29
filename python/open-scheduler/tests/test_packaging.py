"""What the published artifacts carry: the MIT license in every wheel, sdist and npm tarball, the third-party notices
in `@open-scheduler/elements`, and a README and links on every package's page.

Python's build can't reach the repository's `LICENSE` (PEP 639's `license-files` stay inside the project, and a
symlink breaks the sdist), so each Python package keeps a copy, checked here against the original. The npm packages
copy it at `prepack` and remove it at `postpack` (`js/pack-files.mjs`), so they keep none."""

import email
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tomllib
import zipfile
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[3]
LICENSE = (REPO / "LICENSE").read_bytes()
NOTICES = "THIRD_PARTY_NOTICES.md"
PYTHON = ["open-scheduler", "open-scheduler-products", "open-scheduler-ai", "open-scheduler-app"]
NPM = ["core", "elements", "react"]
GITHUB = "https://github.com/open-scheduler-hq/open-scheduler"
URLS = {
    "Homepage": GITHUB,
    "Documentation": f"{GITHUB}/tree/main/docs",
    "Repository": GITHUB,
    "Issues": f"{GITHUB}/issues",
    "Changelog": f"{GITHUB}/blob/main/CHANGELOG.md",
}


def project(name: str) -> dict[str, object]:
    return tomllib.loads((REPO / "python" / name / "pyproject.toml").read_text("utf-8"))["project"]


@pytest.mark.parametrize("name", PYTHON)
def test_each_python_package_keeps_the_repositorys_license(name: str) -> None:
    assert (REPO / "python" / name / "LICENSE").read_bytes() == LICENSE, f"python/{name}/LICENSE differs: copy it"


@pytest.mark.parametrize("name", PYTHON)
def test_each_python_package_has_a_readme_and_links(name: str) -> None:
    meta = project(name)
    assert meta["license"] == "MIT" and meta["license-files"] == ["LICENSE"]
    assert meta["readme"] == "README.md" and (REPO / "python" / name / "README.md").is_file()
    assert meta["urls"] == URLS
    readme = (REPO / "python" / name / "README.md").read_text("utf-8")
    assert "](../" not in readme and "](./" not in readme, (
        "PyPI shows the README without the repository: no relative links"
    )


def pythons_ci_runs() -> list[int]:
    """The minor versions of Python 3 that CI tests: its matrices name the oldest and the newest supported."""
    workflow = (REPO / ".github" / "workflows" / "ci.yml").read_text("utf-8")
    [matrix] = set(re.findall(r'^\s+python: \["3\.(\d+)", "3\.(\d+)"\]', workflow, re.MULTILINE))
    return list(range(int(matrix[0]), int(matrix[1]) + 1))


@pytest.mark.parametrize("name", PYTHON)
def test_each_python_package_says_what_it_is_and_runs_on(name: str) -> None:
    """PyPI's filters: the Python versions from `requires-python` to the newest CI tests, and no license classifier,
    which PEP 639 replaces with the license expression."""
    meta = project(name)
    classifiers = meta["classifiers"]
    assert isinstance(classifiers, list)
    minors = pythons_ci_runs()
    assert meta["requires-python"] == f">=3.{minors[0]}"
    versions = {c for c in classifiers if re.fullmatch(r"Programming Language :: Python :: 3\.\d+", c)}
    assert versions == {f"Programming Language :: Python :: 3.{minor}" for minor in minors}
    for expected in (
        "Development Status :: 3 - Alpha",
        "Operating System :: OS Independent",
        "Framework :: FastAPI",
        "Topic :: Office/Business :: Scheduling",
        "Programming Language :: Python :: 3",
        "Typing :: Typed",
    ):
        assert expected in classifiers, f"{name} lacks {expected!r}"
    assert not [c for c in classifiers if c.startswith("License ::")]


def test_the_products_package_says_it_holds_the_products() -> None:
    """Its page on PyPI names the products, not the template packs it began as (M10 spec §2)."""
    description = project("open-scheduler-products")["description"]
    readme = (REPO / "python" / "open-scheduler-products" / "README.md").read_text("utf-8")
    for text in (str(description), readme):
        for product in ("Leave", "Equipment & rooms", "Resource planning", "People"):
            assert product in text, f"{product!r} missing from {text[:80]!r}"
        assert "template pack" not in text.lower()
    assert "plugin `products`" in readme or "plugin named `products`" in readme


KEYWORDS = ["scheduling", "scheduler", "timeline", "resource planning", "booking", "bryntum"]


@pytest.mark.parametrize("folder", NPM)
def test_each_npm_package_has_keywords(folder: str) -> None:
    manifest = json.loads((REPO / "js" / folder / "package.json").read_text("utf-8"))
    keywords = manifest["keywords"]
    for keyword in KEYWORDS:
        assert keyword in keywords, f"@open-scheduler/{folder} lacks the keyword {keyword!r}"
    assert ("web components" in keywords) == (folder == "elements")
    assert ("react" in keywords) == (folder == "react")


def test_the_npm_descriptions_name_every_element_and_component() -> None:
    """The elements' description names each tag the package defines, the React package's each component it exports."""
    source = (REPO / "js" / "elements" / "src" / "index.ts").read_text("utf-8")
    source += (REPO / "js" / "elements" / "src" / "calendar" / "index.ts").read_text("utf-8")
    tags = set(re.findall(r"registry\.define\('(os-[a-z-]+)'", source))
    assert {"os-timeline", "os-calendar", "os-balances"} <= tags
    elements = json.loads((REPO / "js" / "elements" / "package.json").read_text("utf-8"))["description"]
    assert {tag for tag in tags if f"<{tag}>" not in elements} == set(), elements
    source = (REPO / "js" / "react" / "src" / "index.ts").read_text("utf-8")
    source += (REPO / "js" / "react" / "src" / "calendar.ts").read_text("utf-8")
    components = set(re.findall(r"^export const ([A-Z]\w*) = component<", source, re.MULTILINE))
    assert {"Timeline", "Calendar", "Balances"} <= components
    react = json.loads((REPO / "js" / "react" / "package.json").read_text("utf-8"))["description"]
    assert {name for name in components if f"<{name}>" not in react} == set(), react


def test_bryntum_is_a_peer_at_one_patch_line_and_the_workspace_tests_one_version() -> None:
    """`CLAUDE.md` §3: a host keeps one copy of Bryntum, its own. Every `@bryntum` peer takes the patches from one floor
    on (`~`), so a host on another 8.0 patch installs without a conflict, and Bryntum's own exact pins keep its packages
    at one version. The workspace installs one patch of that line exactly, also where pnpm would add a peer by itself:
    in the packages, the app and the React example. A new patch moves that version alone: the floor rises only when our
    code needs the later patch."""

    def bryntum(manifest: Path, kind: str) -> dict[str, str]:
        found = json.loads(manifest.read_text("utf-8")).get(kind, {})
        return {name: version for name, version in found.items() if name.startswith("@bryntum/")}

    floors: set[str] = set()
    tested: set[str] = set()
    for folder in NPM:
        manifest = REPO / "js" / folder / "package.json"
        peers, installed = bryntum(manifest, "peerDependencies"), bryntum(manifest, "devDependencies")
        assert peers and set(peers) == set(installed), f"@open-scheduler/{folder}: install every Bryntum peer exactly"
        floors |= set(peers.values())
        tested |= set(installed.values())
    for manifest in (REPO / "js" / "app-web" / "package.json", REPO / "examples" / "react" / "package.json"):
        installed = bryntum(manifest, "dependencies")
        assert installed, manifest
        tested |= set(installed.values())
    assert len(tested) == 1, f"one version of Bryntum, not {sorted(tested)}"
    assert len(floors) == 1, f"one range for every Bryntum peer, not {sorted(floors)}"
    [version], [floor] = tested, floors
    installs, takes = re.fullmatch(r"(\d+\.\d+)\.(\d+)", version), re.fullmatch(r"~(\d+\.\d+)\.(\d+)", floor)
    assert installs and takes, (version, floor)
    assert installs[1] == takes[1] and int(installs[2]) >= int(takes[2]), f"{version} isn't in the peers' {floor}"


@pytest.mark.parametrize("folder", NPM)
def test_the_shipped_source_maps_work_without_the_sources(folder: str) -> None:
    """The packages ship `dist`, not `src`: a map that points into `../src` without carrying the text leads nowhere. So
    no declaration maps, and tsc's maps of the JavaScript carry their sources, as Vite's do. A build starts from an
    empty `dist` (Vite empties it; tsc alone doesn't), so files of an older build aren't packed."""
    manifest = json.loads((REPO / "js" / folder / "package.json").read_text("utf-8"))
    assert "src" not in manifest["files"]
    options = json.loads((REPO / "js" / folder / "tsconfig.build.json").read_text("utf-8"))["compilerOptions"]
    assert not options.get("declarationMap")
    if not options.get("emitDeclarationOnly"):
        assert options.get("sourceMap") is False or options.get("inlineSources") is True, options
    build = manifest["scripts"]["build"]
    assert build.startswith(("vite build", "node -e \"require('node:fs').rmSync('dist', ")), build


@pytest.mark.parametrize("folder", NPM)
def test_each_npm_package_has_a_readme_links_and_copies_the_license_when_packed(folder: str) -> None:
    manifest = json.loads((REPO / "js" / folder / "package.json").read_text("utf-8"))
    assert (REPO / "js" / folder / "README.md").is_file()
    assert manifest["license"] == "MIT"
    assert manifest["homepage"] == f"{GITHUB}/tree/main/js/{folder}#readme"
    assert manifest["bugs"] == {"url": f"{GITHUB}/issues"}
    assert manifest["repository"]["directory"] == f"js/{folder}"
    assert manifest["publishConfig"]["access"] == "public"  # a scoped package is private on npm otherwise
    assert manifest["scripts"]["prepack"] == "node ../pack-files.mjs"
    assert manifest["scripts"]["postpack"] == "node ../pack-files.mjs --clean"
    assert (NOTICES in manifest["files"]) == (folder == "elements")  # the one that bundles Bryntum's CSS and font


def build_python(name: str, out: Path, scratch: Path) -> tuple[Path, Path]:
    """`name`'s sdist and wheel, built by hatchling from a copy of its folder (for the app, with a stand-in web build:
    the real one is the JS build's, which `js/app-web/vite.config.ts` gives the license files)."""
    copy = scratch / name
    shutil.copytree(
        REPO / "python" / name, copy, ignore=shutil.ignore_patterns("web_dist", "__pycache__", "tests", ".*")
    )
    if name == "open-scheduler-app":
        web = copy / "src" / "open_scheduler_app" / "web_dist"
        web.mkdir()
        (web / "index.html").write_text("<!doctype html>")
    subprocess.run(
        [sys.executable, "-m", "hatchling", "build", "-d", str(out)], cwd=copy, check=True, capture_output=True
    )
    distribution = name.replace("-", "_")
    [sdist] = out.glob(f"{distribution}-*.tar.gz")
    [wheel] = out.glob(f"{distribution}-*.whl")
    return sdist, wheel


@pytest.mark.parametrize("name", PYTHON)
def test_the_sdist_and_the_wheel_carry_the_license_and_the_readme(name: str, tmp_path: Path) -> None:
    sdist, wheel = build_python(name, tmp_path / "out", tmp_path / "src")
    with tarfile.open(sdist) as archive:
        top = archive.getnames()[0].split("/")[0]
        found = archive.extractfile(f"{top}/LICENSE")
        assert found is not None and found.read() == LICENSE
    with zipfile.ZipFile(wheel) as archive:
        [license_file] = [n for n in archive.namelist() if n.endswith(".dist-info/licenses/LICENSE")]
        assert archive.read(license_file) == LICENSE
        [metadata_file] = [n for n in archive.namelist() if n.endswith(".dist-info/METADATA")]
        metadata = email.message_from_bytes(archive.read(metadata_file))
    assert metadata["License-Expression"] == "MIT" and metadata["License-File"] == "LICENSE"
    assert metadata["Description-Content-Type"] == "text/markdown"
    assert len(metadata.get_payload()) > 200  # type: ignore[arg-type]  # the README: the page on PyPI
    assert sorted(metadata.get_all("Project-URL", [])) == sorted(f"{key}, {url}" for key, url in URLS.items())


def copy_npm(folder: str, scratch: Path) -> Path:
    """`js/<folder>` in a copy of the workspace, as far as packing needs it, so that `prepack` writes nothing into the
    checkout: the manifests, the READMEs, `pack-files.mjs` and the files it copies, and the link to our core."""
    for name in ("LICENSE", NOTICES, "js/package.json", "js/pnpm-workspace.yaml", "js/.npmrc", "js/pack-files.mjs"):
        (scratch / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(REPO / name, scratch / name)
    for name in NPM:
        (scratch / "js" / name).mkdir()
        for file in ("package.json", "README.md"):
            shutil.copy(REPO / "js" / name / file, scratch / "js" / name / file)
        for dependency in REPO.glob(f"js/{name}/node_modules/@open-scheduler/*"):  # `workspace:*` becomes its version
            link = scratch / dependency.relative_to(REPO)
            link.parent.mkdir(parents=True, exist_ok=True)
            link.symlink_to(scratch / "js" / dependency.name, target_is_directory=True)
    return scratch / "js" / folder


@pytest.mark.skipif(
    shutil.which("pnpm") is None or not (REPO / "js" / "node_modules").is_dir(), reason="needs pnpm and pnpm install"
)
@pytest.mark.parametrize("folder", NPM)
def test_the_npm_tarball_carries_the_license_and_leaves_no_copy(folder: str, tmp_path: Path) -> None:
    pnpm = shutil.which("pnpm")
    assert pnpm is not None
    package = copy_npm(folder, tmp_path / "repo")
    subprocess.run(
        [pnpm, "pack", "--pack-destination", str(tmp_path)], cwd=package, check=True, capture_output=True, timeout=120
    )
    [tarball] = tmp_path.glob("*.tgz")
    with tarfile.open(tarball) as archive:
        names = set(archive.getnames())
        found = archive.extractfile("package/LICENSE")
        assert found is not None and found.read() == LICENSE
        assert "package/README.md" in names
        if folder == "elements":
            notices = archive.extractfile(f"package/{NOTICES}")
            assert notices is not None and notices.read() == (REPO / NOTICES).read_bytes()
        else:
            assert f"package/{NOTICES}" not in names
        manifest = archive.extractfile("package/package.json")
        assert manifest is not None and b"workspace:" not in manifest.read()
    assert not (package / "LICENSE").exists() and not (package / NOTICES).exists()  # postpack removed the copies


@pytest.mark.skipif(shutil.which("git") is None or not (REPO / ".git").exists(), reason="needs the git checkout")
@pytest.mark.parametrize("missing", [None, *(f"python/{name}/LICENSE" for name in PYTHON)])
def test_the_app_images_context_check_asks_for_every_packages_license(missing: str | None, tmp_path: Path) -> None:
    """A wheel builds without its LICENSE and says nothing, so `deploy/app/check-context.sh` looks for each. Docker is
    a stand-in here that answers with the context's listing: the tracked files, but `missing`."""
    tracked = ["git", "ls-files", "LICENSE", NOTICES, "python", "js"]
    listing = subprocess.run(tracked, cwd=REPO, capture_output=True, text=True, check=True).stdout.splitlines()
    context = tmp_path / "context.tar"
    with tarfile.open(context, "w") as archive:
        for name in listing:
            if name != missing:
                archive.addfile(tarfile.TarInfo(name), io.BytesIO())
    docker = tmp_path / "bin" / "docker"
    docker.parent.mkdir()
    docker.write_text(f"#!/bin/sh\ncat '{context}'\n")
    docker.chmod(0o755)
    done = subprocess.run(
        ["bash", str(REPO / "deploy/app/check-context.sh")],
        env=os.environ | {"PATH": f"{docker.parent}{os.pathsep}{os.environ['PATH']}", "TAPE": "-"},
        capture_output=True,
        text=True,
        check=False,
        timeout=60,
    )
    if missing is None:
        assert done.returncode == 0, done.stderr
    else:
        assert done.returncode == 1 and f"the build context lacks {missing}" in done.stderr
