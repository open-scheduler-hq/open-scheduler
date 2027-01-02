"""Runs the Python packages' tests in parts, each part in several processes at once: what CI's Python jobs do
(.github/workflows/ci.yml), which took up to half an hour with one process on a runner's four cores.

    cd python && uv run python ../scripts/run_tests.py --part 1/3 --processes 4
    … --part 1/3 --processes 4 --without open-scheduler/tests/test_openapi_drift.py -- --deselect=<a test>
    … --part 1/3 --processes 4 --list      (which files each process runs, without running them)

Every test file of every package (`*/tests`) is in exactly one process of one part, so the parts together run what
`pytest <package>/tests` runs for each package. A file is never divided: its tests may share a fixture. The files are
dealt out by how long they take, the slowest first, each to the process with the least so far: SLOW holds the slowest
as measured, the others count by their size. A file SLOW doesn't name, a new one, is run all the same; a time that is
wrong only makes the parts less even. Each process runs its files of one package after the other's, since every package
has a `tests` of its own: one pytest can't hold two of them. The processes share nothing: each test has a database file
of its own, and servers take a free port.

What measures time (`*_speed.py`) runs at the end, one file after the other, when the other processes are done: four
tests at once on four cores take each other's time, and a limit would say how busy the runner is.

What the processes print comes out as they go, each line with its process's number; the output of a pytest that failed
is printed again at the end, in one piece. After `--`: pytest's own options, for every one of them.
"""

import argparse
import itertools
import os
import subprocess
import sys
import threading
import time
from collections.abc import Sequence
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import NamedTuple, cast

PYTHON = Path(__file__).resolve().parents[1] / "python"
# Seconds on one of CI's runners, the mean of the Python jobs of four runs on 2026-12-29: the twenty slowest files.
SLOW = {
    "open-scheduler-app/tests/api/test_instance_admin.py": 41,
    "open-scheduler-app/tests/api/test_invitations_admin.py": 27,
    "open-scheduler-app/tests/api/test_isolation.py": 74,
    "open-scheduler-app/tests/api/test_organization_admin.py": 53,
    "open-scheduler-app/tests/api/test_people_invitations.py": 29,
    "open-scheduler-app/tests/api/test_products.py": 25,
    "open-scheduler-app/tests/api/test_provider_second_factor.py": 28,
    "open-scheduler-app/tests/api/test_public.py": 163,
    "open-scheduler-products/tests/test_equipment.py": 73,
    "open-scheduler-products/tests/test_equipment_catalogue.py": 39,
    "open-scheduler-products/tests/test_leave_allowances.py": 39,
    "open-scheduler-products/tests/test_leave_product.py": 25,
    "open-scheduler-products/tests/test_planning_swap.py": 33,
    "open-scheduler-products/tests/test_staffing.py": 70,
    "open-scheduler-products/tests/test_vacation.py": 39,
    "open-scheduler/tests/api/test_event_routes.py": 29,
    "open-scheduler/tests/api/test_privacy_sweep.py": 163,
    "open-scheduler/tests/api/test_tenant_isolation.py": 156,
    "open-scheduler/tests/identity/test_keys.py": 29,
    "open-scheduler/tests/server/test_http.py": 25,
}
BYTES_A_SECOND = 2500  # the other files': about so much of a file is run in a second, beside one for the file itself

ALONE = "_speed.py"  # how the names of the files end that run when nothing else does


class Ran(NamedTuple):
    """One pytest that ran: its process, its package, its exit code and all it printed."""

    process: int
    package: str
    code: int
    output: str


def test_files(root: Path, without: Sequence[str] = ()) -> list[str]:
    """Every test file of every package under `root`, by pytest's own patterns, less `without`."""
    found = {
        path.relative_to(root).as_posix()
        for folder in root.glob("*/tests")
        for pattern in ("test_*.py", "*_test.py")
        for path in folder.rglob(pattern)
    }
    if not found:
        raise SystemExit(f"no test files in {root}/*/tests")
    if unknown := set(without) - found:
        raise SystemExit(f"no such test file: {', '.join(sorted(unknown))}")
    return sorted(found - set(without))


def seconds(root: Path, file: str) -> float:
    """About how long `file` takes."""
    return SLOW.get(file) or 1 + (root / file).stat().st_size / BYTES_A_SECOND


def shares(root: Path, files: Sequence[str], part: int, parts: int, processes: int) -> list[list[str]]:
    """The files of each process of the part `part` (from 1) of `parts`."""
    dealt: list[list[str]] = [[] for _ in range(parts * processes)]
    load = [0.0] * len(dealt)
    for file in sorted(files, key=lambda file: (-seconds(root, file), file)):
        least = load.index(min(load))
        dealt[least].append(file)
        load[least] += seconds(root, file)
    return [sorted(share) for share in dealt[part - 1 :: parts]]


def run_share(
    root: Path, process: int, files: Sequence[str], options: Sequence[str], lock: threading.Lock
) -> list[Ran]:
    """Runs a process's files, one pytest for each package, and prints their lines as they come."""
    ran: list[Ran] = []
    for package, group in itertools.groupby(files, key=lambda file: file.split("/")[0]):
        command = [sys.executable, "-u", "-m", "pytest", "-p", "no:cacheprovider", *options, *group]
        lines: list[str] = []
        with subprocess.Popen(
            command, cwd=root, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8"
        ) as pytest:
            assert pytest.stdout is not None
            for line in pytest.stdout:
                lines.append(line)
                with lock:
                    print(f"{process} | {line}", end="", flush=True)
        ran.append(Ran(process, package, pytest.returncode, "".join(lines)))
    return ran


def part_of(text: str) -> tuple[int, int]:
    """`2/3` as (2, 3)."""
    part, _, parts = text.partition("/")
    if not (part.isdecimal() and parts.isdecimal() and 1 <= int(part) <= int(parts)):
        raise argparse.ArgumentTypeError(f"{text!r} is no part, such as 1/3")
    return int(part), int(parts)


def main(arguments: Sequence[str] | None = None, root: Path = PYTHON) -> int:
    parser = argparse.ArgumentParser(description="Runs the Python packages' tests in parts, in several processes.")
    parser.add_argument("--part", type=part_of, default=(1, 1), help="which part of how many: 1/3 (default: all)")
    parser.add_argument("--processes", type=int, default=os.cpu_count() or 1, help="default: one for each core")
    parser.add_argument("--without", action="append", default=[], metavar="FILE", help="a test file to leave out")
    parser.add_argument("--list", action="store_true", help="print each process's files and run nothing")
    parser.add_argument("options", nargs="*", help="after `--`: options for pytest")
    given = parser.parse_args(arguments)
    if given.processes < 1:
        parser.error("--processes takes 1 or more")
    part, parts = cast(tuple[int, int], given.part)
    dealt = shares(root, test_files(root, given.without), part, parts, given.processes)
    if given.list:
        for process, files in enumerate(dealt, 1):
            for file in files:
                print(f"{process} | {file}")
        return 0

    lock = threading.Lock()

    def timed(process: int, files: Sequence[str]) -> tuple[list[Ran], float]:
        began = time.monotonic()
        return run_share(root, process, files, given.options, lock), time.monotonic() - began

    together = [[file for file in files if not file.endswith(ALONE)] for files in dealt]
    alone = [(process, file) for process, files in enumerate(dealt, 1) for file in files if file.endswith(ALONE)]
    with ThreadPoolExecutor(max_workers=len(dealt)) as pool:
        results = list(pool.map(timed, range(1, len(dealt) + 1), together))
    after = [(process, file, *timed(process, [file])) for process, file in alone]
    every = [ran for all_ran, _ in results for ran in all_ran] + [ran for *_, all_ran, _ in after for ran in all_ran]
    failed = [ran for ran in every if ran.code != 0]
    for ran in failed:
        print(f"\n=== Process {ran.process}, {ran.package}: pytest ended with {ran.code}\n{ran.output}")
    print()
    for process, (files, (_, took)) in enumerate(zip(together, results, strict=True), 1):
        expected = sum(seconds(root, file) for file in files)
        print(f"Process {process}: {len(files)} files in {took:.0f} s ({expected:.0f} s expected of it alone)")
    for process, file, _, took in after:
        print(f"Process {process}, when the others were done: {file} in {took:.0f} s")
    for ran in failed:
        print(f"Failed: {ran.package}, in process {ran.process} (its output is above)")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
