"""`scripts/run_tests.py`, which runs the packages' tests in parts and in several processes in CI
(`test_release_workflow.py` checks that CI runs every part): each test file runs once, whatever the numbers."""

import importlib.util
import re
import tomllib
from collections import Counter
from pathlib import Path
from types import ModuleType

import pytest

REPO = Path(__file__).resolve().parents[3]
PYTHON = REPO / "python"


def load() -> ModuleType:
    spec = importlib.util.spec_from_file_location("run_tests", REPO / "scripts" / "run_tests.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


run_tests = load()


@pytest.mark.parametrize(("parts", "processes"), [(1, 1), (3, 4), (2, 3), (5, 1), (40, 20)])
def test_every_test_file_is_in_one_process_of_one_part(parts: int, processes: int) -> None:
    files = run_tests.test_files(PYTHON)
    dealt = [run_tests.shares(PYTHON, files, part, parts, processes) for part in range(1, parts + 1)]
    assert all(len(shares) == processes for shares in dealt)
    ran = Counter(file for shares in dealt for share in shares for file in share)
    assert ran == Counter(files)  # none is missing, none runs twice


def test_the_files_are_those_pytest_finds() -> None:
    """The script knows pytest's own patterns: settings that make it collect others must reach the script too."""
    files = run_tests.test_files(PYTHON)
    assert {file.split("/")[0] for file in files} == {path.parent.name for path in PYTHON.glob("*/tests")}
    assert f"open-scheduler/tests/{Path(__file__).name}" in files
    options = tomllib.loads((PYTHON / "pyproject.toml").read_text("utf-8"))["tool"]["pytest"]["ini_options"]
    assert not {"python_files", "norecursedirs", "collect_ignore"} & set(options)


def test_the_files_measured_are_there() -> None:
    """A file that was renamed or removed: its time in SLOW goes with it."""
    assert set(run_tests.SLOW) <= set(run_tests.test_files(PYTHON))


def test_a_file_left_out_must_be_one() -> None:
    left_out = "open-scheduler/tests/test_openapi_drift.py"
    files = run_tests.test_files(PYTHON)
    assert run_tests.test_files(PYTHON, [left_out]) == [file for file in files if file != left_out]
    with pytest.raises(SystemExit, match=r"no such test file: open-scheduler/tests/test_gone\.py"):
        run_tests.test_files(PYTHON, [left_out, "open-scheduler/tests/test_gone.py"])


def test_no_test_file_at_all_is_no_success(tmp_path: Path) -> None:
    (tmp_path / "one" / "tests").mkdir(parents=True)
    with pytest.raises(SystemExit, match="no test files in "):
        run_tests.main(["--processes", "4"], tmp_path)


@pytest.fixture
def packages(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Two packages, each with a `tests` of its own, as in `python/`; the second has a test that fails."""
    monkeypatch.setenv("PY_COLORS", "0")  # CI has colours forced, whose codes stand between the words
    for package, name, text in (
        ("one", "test_a.py", "def test_a() -> None: ...\n"),
        ("one", "deeper/test_b.py", "def test_b() -> None: ...\ndef test_c() -> None: ...\n"),
        ("two", "test_a.py", "def test_a() -> None:\n    assert 'here' == 'there'\n"),
    ):
        path = tmp_path / package / "tests" / name
        path.parent.mkdir(parents=True, exist_ok=True)
        for folder in {path.parent, tmp_path / package / "tests"}:
            (folder / "__init__.py").touch()
        path.write_text(text, encoding="utf-8")
    return tmp_path


def test_it_runs_them_and_fails_when_one_does(packages: Path, capfd: pytest.CaptureFixture[str]) -> None:
    assert run_tests.main(["--processes", "2"], packages) == 1
    out = capfd.readouterr().out
    ends = re.findall(r"^\d \| =+ (\d) (passed|failed) in ", out, re.MULTILINE)
    # The larger file of `one` in a process of its own, its other one beside `two`'s, a pytest for each package.
    assert sorted(ends) == [("1", "failed"), ("1", "passed"), ("2", "passed")]
    # What failed once more, in one piece, and by name in the last lines.
    [again] = re.findall(r"^=== Process \d, two: pytest ended with 1\n(?:(?!\d \|).*\n)*", out, re.MULTILINE)
    assert "assert 'here' == 'there'" in again
    assert re.search(r"^Failed: two, in process \d", out, re.MULTILINE)


def test_options_after_the_dashes_reach_pytest(packages: Path, capfd: pytest.CaptureFixture[str]) -> None:
    given = ["--processes", "1", "--", "--deselect=two/tests/test_a.py::test_a"]
    assert run_tests.main(given, packages) == 1  # a pytest that ran no test (its code 5) is no success
    assert "two: pytest ended with 5" in capfd.readouterr().out
    assert run_tests.main(["--without", "two/tests/test_a.py", "--processes", "1", "--", "-k", "test_c"], packages) == 0
    assert "1 passed, 2 deselected" in capfd.readouterr().out


def test_the_parts_run_different_files(packages: Path, capfd: pytest.CaptureFixture[str]) -> None:
    listed: list[str] = []
    for part in ("1/2", "2/2"):
        assert run_tests.main(["--part", part, "--processes", "1", "--list"], packages) == 0
        listed += re.findall(r"^1 \| (\S+)$", capfd.readouterr().out, re.MULTILINE)
    assert sorted(listed) == ["one/tests/deeper/test_b.py", "one/tests/test_a.py", "two/tests/test_a.py"]


@pytest.mark.parametrize("fails", [False, True])
def test_what_measures_time_runs_when_nothing_else_does(
    fails: bool, tmp_path: Path, capfd: pytest.CaptureFixture[str]
) -> None:
    """`*_speed.py`: four tests at once on a runner's four cores take each other's time."""
    text = (
        "import time\nfrom pathlib import Path\n\n\ndef test_it() -> None:\n    began = time.time()\n"
        "    time.sleep(0.3)\n"
        f"    with (Path({str(tmp_path)!r}) / 'ran').open('a') as ran:\n"
        "        ran.write(f'{Path(__file__).stem} {began} {time.time()}\\n')\n"
    )
    names = ("test_a", "test_b", "test_c", "test_one_speed", "test_two_speed")
    for name in names:
        path = tmp_path / "one" / "tests" / f"{name}.py"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text + ("    assert False\n" if fails and name == "test_two_speed" else ""), encoding="utf-8")
    assert run_tests.main(["--processes", "3"], tmp_path) == fails
    ran = [line.split() for line in (tmp_path / "ran").read_text("utf-8").splitlines()]
    assert sorted(name for name, _, _ in ran) == sorted(names)  # each once
    last = max(float(ended) for name, _, ended in ran if not name.endswith("_speed"))
    alone = sorted((float(began), float(ended)) for name, began, ended in ran if name.endswith("_speed"))
    assert last < alone[0][0] and alone[0][1] < alone[1][0]
    assert ("Failed: one, in process" in capfd.readouterr().out) is fails


@pytest.mark.parametrize("part", ["0/3", "4/3", "3", "a/b", "1/", "-1/3"])
def test_a_part_that_is_none_is_refused(part: str, capsys: pytest.CaptureFixture[str]) -> None:
    with pytest.raises(SystemExit) as stopped:
        run_tests.main([f"--part={part}", "--list"])
    assert stopped.value.code == 2 and "is no part, such as 1/3" in capsys.readouterr().err
