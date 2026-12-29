"""`scripts/install_browsers.sh`, which installs Playwright's browsers in CI: a slow mirror is given up for another one.
`sudo`, `timeout` and Playwright are stand-ins that write down how they were called."""

import os
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[3] / "scripts" / "install_browsers.sh"
MIRROR = "http://azure.archive.ubuntu.com/ubuntu/\tpriority:1\n"

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="a shell script")


def program(path: Path, lines: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f"#!/bin/bash\n{lines}\n", encoding="utf-8")
    path.chmod(0o755)


def run(tmp_path: Path, *browsers: str, stopped: dict[str, int]) -> tuple[int, list[str], str]:
    """The script's exit code, Playwright's calls and the mirrors afterwards. `stopped`: how often `timeout` stops
    `install-deps` and `install` before they get through."""
    log = tmp_path / "calls.txt"
    (tmp_path / "apt" / "sources.list.d").mkdir(parents=True)
    (tmp_path / "apt" / "apt-mirrors.txt").write_text(MIRROR, encoding="utf-8")
    for command, times in stopped.items():
        (tmp_path / f"stop-{command}").write_text("x" * times, encoding="utf-8")
    program(tmp_path / "bin" / "sudo", 'exec "$@"')
    program(tmp_path / "bin" / "dpkg", f'echo "dpkg $*" >> "{log}"')
    program(tmp_path / "bin" / "timeout", 'while [[ $1 == --* ]]; do shift; done; shift; exec "$@"')
    program(
        tmp_path / "node_modules" / ".bin" / "playwright",
        f'mirror=$(grep -o "//[a-z.]*" "{tmp_path}/apt/apt-mirrors.txt")\n'
        f'echo "$* $mirror" >> "{log}"\n'
        f'left=$(cat "{tmp_path}/stop-$1" 2>/dev/null)\n'
        f'[[ -z $left ]] && exit 0\nprintf %s "${{left:1}}" > "{tmp_path}/stop-$1"; exit 124',
    )
    env = {**os.environ, "PATH": f"{tmp_path / 'bin'}:{os.environ['PATH']}", "APT_DIR": str(tmp_path / "apt")}
    done = subprocess.run(["bash", str(SCRIPT), *browsers], cwd=tmp_path, env=env, capture_output=True, text=True)
    calls = log.read_text(encoding="utf-8").splitlines() if log.exists() else []
    return done.returncode, calls, done.stdout + done.stderr


def test_it_installs_the_packages_and_the_browsers_named(tmp_path: Path) -> None:
    code, calls, _ = run(tmp_path, "chromium", "webkit", stopped={})
    assert code == 0
    assert calls == [
        "install-deps chromium webkit //azure.archive.ubuntu.com",
        "install chromium webkit //azure.archive.ubuntu.com",
    ]


def test_a_mirror_too_slow_is_given_up_for_ubuntus_own(tmp_path: Path) -> None:
    code, calls, said = run(tmp_path, "webkit", stopped={"install-deps": 1, "install": 1})
    assert code == 0
    assert calls == [
        "install-deps webkit //azure.archive.ubuntu.com",
        "dpkg --configure -a",
        "install-deps webkit //archive.ubuntu.com",
        "install webkit //archive.ubuntu.com",
        "install webkit //archive.ubuntu.com",
    ]
    assert "Again, from archive.ubuntu.com" in said


@pytest.mark.parametrize("command", ["install-deps", "install"])
def test_after_the_third_time_it_fails(tmp_path: Path, command: str) -> None:
    code, calls, _ = run(tmp_path, "chromium", stopped={command: 9})
    assert code != 0
    assert len([call for call in calls if call.startswith(f"{command} ")]) == 3


def test_no_browser_named_is_a_mistake(tmp_path: Path) -> None:
    code, calls, said = run(tmp_path, stopped={})
    assert (code, calls) == (2, [])
    assert "install_browsers.sh <browser>" in said
