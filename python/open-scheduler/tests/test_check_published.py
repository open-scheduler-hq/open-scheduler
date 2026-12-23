"""The check before a release uploads to PyPI or npm (`scripts/check_published.py`): a file the registry has already,
the same, is skipped (a re-run after a partial upload); one it has under that name with another digest (a moved tag,
another build) stops the job; the rest are listed to upload. The registries' answers are fakes here: no network."""

import base64
import hashlib
import importlib.util
import io
import json
import tarfile
import urllib.error
import urllib.request
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest

REPO = Path(__file__).resolve().parents[3]


def load() -> ModuleType:
    spec = importlib.util.spec_from_file_location("check_published", REPO / "scripts" / "check_published.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


checker = load()
WHEEL = "open_scheduler-0.1.0-py3-none-any.whl"
SDIST = "open_scheduler-0.1.0.tar.gz"
APP_WHEEL = "open_scheduler_app-0.1.0-py3-none-any.whl"


class Registry:
    """A fake registry: the JSON it answers each URL with, None for a 404; it records the URLs asked."""

    def __init__(self, answers: dict[str, dict[str, Any] | None]) -> None:
        self.answers = answers
        self.asked: list[str] = []

    def __call__(self, url: str) -> dict[str, Any] | None:
        self.asked.append(url)
        return self.answers[url]


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def python_files(folder: Path) -> Path:
    folder.mkdir(parents=True)
    for name in (WHEEL, SDIST, APP_WHEEL):
        (folder / name).write_bytes(name.encode())
    return folder


def pypi(files: dict[str, str]) -> dict[str, Any]:
    return {"info": {}, "urls": [{"filename": name, "digests": {"sha256": digest}} for name, digest in files.items()]}


LIBRARY = "https://pypi.org/pypi/open-scheduler/0.1.0/json"
APP = "https://pypi.org/pypi/open-scheduler-app/0.1.0/json"


def run(registry: str, folder: Path, fetch: Registry, capsys: pytest.CaptureFixture[str]) -> tuple[int, str, str]:
    code = checker.main([registry, str(folder)], fetch=fetch)
    out, err = capsys.readouterr()
    return code, out, err


def test_pypi_a_new_version_is_all_to_upload(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    folder = python_files(tmp_path / "python")
    fetch = Registry({LIBRARY: None, APP: None})
    code, out, err = run("pypi", folder, fetch, capsys)
    assert code == 0, err
    assert out.splitlines() == [str(folder / name) for name in (WHEEL, SDIST, APP_WHEEL)]
    assert sorted(fetch.asked) == sorted([LIBRARY, APP])  # once per project and version, by its normalized name


def test_pypi_files_it_has_the_same_are_skipped(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    """A re-run after the upload stopped halfway: what went out is skipped, the rest is uploaded."""
    folder = python_files(tmp_path / "python")
    fetch = Registry({LIBRARY: pypi({WHEEL: sha256(folder / WHEEL)}), APP: None})
    code, out, err = run("pypi", folder, fetch, capsys)
    assert code == 0, err
    assert out.splitlines() == [str(folder / SDIST), str(folder / APP_WHEEL)]
    assert f"{WHEEL}: on PyPI already, the same file: skipped" in err


def test_pypi_a_file_it_has_with_another_digest_stops_the_upload(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    folder = python_files(tmp_path / "python")
    fetch = Registry({LIBRARY: pypi({WHEEL: sha256(folder / WHEEL), SDIST: "0" * 64}), APP: None})
    code, out, err = run("pypi", folder, fetch, capsys)
    assert code == 1 and out == ""
    assert (
        f"{SDIST}: PyPI has another file under this name (sha256 {'0' * 64}, this one's {sha256(folder / SDIST)})"
        in err
    )


def tarball(folder: Path, name: str, version: str) -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"open-scheduler-{name}-{version}.tgz"
    manifest = json.dumps({"name": f"@open-scheduler/{name}", "version": version}).encode()
    with tarfile.open(path, "w:gz") as archive:
        info = tarfile.TarInfo("package/package.json")
        info.size = len(manifest)
        archive.addfile(info, io.BytesIO(manifest))
    return path


def integrity(path: Path) -> str:
    return "sha512-" + base64.b64encode(hashlib.sha512(path.read_bytes()).digest()).decode()


def npm_url(name: str, version: str) -> str:
    return f"https://registry.npmjs.org/@open-scheduler%2F{name}/{version}"


@pytest.mark.parametrize("version", ["0.1.0", "0.2.0-rc.1"])
def test_npm_new_versions_are_to_publish_and_the_same_are_skipped(
    version: str, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    folder = tmp_path / "npm"
    core, elements, react = (tarball(folder, name, version) for name in ("core", "elements", "react"))
    fetch = Registry(
        {
            npm_url("core", version): {"dist": {"integrity": integrity(core)}},
            npm_url("elements", version): None,
            npm_url("react", version): None,
        }
    )
    code, out, err = run("npm", folder, fetch, capsys)
    assert code == 0, err
    assert out.splitlines() == [str(elements), str(react)]
    assert f"{core.name}: on npm already, the same file: skipped" in err
    assert sorted(fetch.asked) == sorted(npm_url(name, version) for name in ("core", "elements", "react"))


def test_npm_a_version_it_has_with_another_tarball_stops_the_publish(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    folder = tmp_path / "npm"
    core = tarball(folder, "core", "0.1.0")
    fetch = Registry({npm_url("core", "0.1.0"): {"dist": {"integrity": "sha512-other"}}})
    code, out, err = run("npm", folder, fetch, capsys)
    assert code == 1 and out == ""
    assert f"{core.name}: npm has another tarball as @open-scheduler/core@0.1.0 (sha512-other, this one's" in err


def test_a_registry_that_doesnt_answer_stops_the_upload(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    """Not knowing isn't "new": the job stops, and a re-run asks again."""
    folder = python_files(tmp_path / "python")

    def fetch(url: str) -> dict[str, Any] | None:
        raise urllib.error.URLError("timed out")

    code = checker.main(["pypi", str(folder)], fetch=fetch)
    out, err = capsys.readouterr()
    assert code == 1 and out == "" and "can't ask PyPI" in err and "timed out" in err


def test_an_empty_folder_stops_the_upload(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    (tmp_path / "npm").mkdir()
    code, out, err = run("npm", tmp_path / "npm", Registry({}), capsys)
    assert code == 1 and out == "" and "nothing to publish" in err


class Answer(io.BytesIO):
    def __enter__(self) -> "Answer":
        return self

    def __exit__(self, *_: object) -> None:
        self.close()


def test_asking_a_registry_reads_its_json_and_a_404_is_none(monkeypatch: pytest.MonkeyPatch) -> None:
    asked: list[urllib.request.Request] = []

    def urlopen(request: urllib.request.Request, timeout: float) -> Answer:
        asked.append(request)
        if request.full_url.endswith("/missing"):
            raise urllib.error.HTTPError(request.full_url, 404, "Not Found", {}, None)  # type: ignore[arg-type]
        if request.full_url.endswith("/broken"):
            raise urllib.error.HTTPError(request.full_url, 503, "Unavailable", {}, None)  # type: ignore[arg-type]
        return Answer(b'{"urls": []}')

    monkeypatch.setattr(checker.urllib.request, "urlopen", urlopen)
    assert checker.fetch_json("https://pypi.org/x/found") == {"urls": []}
    assert checker.fetch_json("https://pypi.org/x/missing") is None
    with pytest.raises(urllib.error.HTTPError):
        checker.fetch_json("https://pypi.org/x/broken")
    assert asked[0].get_header("Accept") == "application/json"
