"""`deploy/helm/check.sh` and the schemas kubeconform downloads as it runs: a download that failed is tried again, a
manifest that was refused is not. Docker and uv are stand-ins here: no container, no network."""

import os
import subprocess
from pathlib import Path

import pytest

CHECK = Path(__file__).resolve().parents[3] / "deploy" / "helm" / "check.sh"

DOCKER = """#!/usr/bin/env bash
# Helm accepts everything but ci/fail/, whose files say with what they fail; kubeconform says $SAYS until call $UNTIL.
for word; do values=${word/#ci/$HELM/ci}; [[ $word == ci/*.yaml ]] && file=$values; done
if [[ $* == *kubeconform* ]]; then
    echo call >>"$CALLS"
    (($(wc -l <"$CALLS") >= UNTIL)) && echo "Valid: 20, Invalid: 0, Errors: 0" && exit 0
    echo "$SAYS"
    exit 1
fi
[[ $file == */ci/fail/* ]] || exit 0
sed -n 's/^# expect: //p' "$file" | head -1 >&2
exit 1
"""


def check(tmp_path: Path, says: str, until: int) -> tuple[subprocess.CompletedProcess[str], int]:
    """The script's end when kubeconform `says` so and fails until its call number `until`, and how often it ran."""
    for name, text in {"docker": DOCKER, "uv": "#!/bin/sh\n"}.items():
        (tmp_path / name).write_text(text, encoding="utf-8")
        (tmp_path / name).chmod(0o755)
    calls = tmp_path / "calls"
    env = {
        **os.environ,
        "PATH": f"{tmp_path}{os.pathsep}{os.environ['PATH']}",
        "HELM": str(CHECK.parent),
        "CALLS": str(calls),
        "SAYS": says,
        "UNTIL": str(until),
        "OS_HELM_WAIT": "0",
    }
    done = subprocess.run([str(CHECK)], env=env, capture_output=True, text=True, timeout=60, check=False)
    return done, len(calls.read_text(encoding="utf-8").splitlines())


LOST = "Secret failed validation: failed downloading schema at https://x.example\nValid: 18, Invalid: 0, Errors: 2"


def test_a_download_that_failed_is_tried_again(tmp_path: Path) -> None:
    done, calls = check(tmp_path, LOST, until=3)
    assert (done.returncode, calls) == (0, 3), done.stderr
    assert "all passed" in done.stdout


def test_a_download_that_keeps_failing_ends_the_check(tmp_path: Path) -> None:
    done, calls = check(tmp_path, LOST, until=99)
    assert (done.returncode, calls) == (1, 3)
    assert "FAIL: kubeconform" in done.stderr


@pytest.mark.parametrize("lost", [False, True])
def test_a_refused_manifest_is_refused_at_once(tmp_path: Path, lost: bool) -> None:
    refusal = "Secret is invalid: additional properties\nValid: 19, Invalid: 1, Errors: 0"
    done, calls = check(tmp_path, f"{LOST.splitlines()[0]}\n{refusal}" if lost else refusal, until=2)
    assert (done.returncode, calls) == (1, 1)
    assert "additional properties" in done.stdout
