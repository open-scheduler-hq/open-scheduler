"""What the published artifacts carry: the MIT license in every wheel, sdist and npm tarball, the third-party notices
in `@open-scheduler/elements`, and a README and links on every package's page.

Python's build can't reach the repository's `LICENSE` (PEP 639's `license-files` stay inside the project, and a
symlink breaks the sdist), so each Python package keeps a copy, checked here against the original. The npm packages
copy it at `prepack` and remove it at `postpack` (`js/pack-files.mjs`), so they keep none."""

import email
import io
import json
import os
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
PYTHON = ["open-scheduler", "open-scheduler-templates", "open-scheduler-ai", "open-scheduler-app"]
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
