"""`open_scheduler.stopping`: what a stop signal does to the servers and the workers, in a process of its own."""

import os
import signal
import subprocess
import sys
import tomllib
from pathlib import Path

import pytest

SCRIPT = """
import contextlib, signal, sys, time
from open_scheduler.stopping import stops_raise

class Collected:
    # Runs where Python drops what is raised, as a weak reference's callback does in a garbage collection.
    def __init__(self, stop): self.stop = stop
    def __del__(self): signal.raise_signal(self.stop)

def held():
    return [sys.unraisablehook, *map(signal.getsignal, (signal.SIGTERM, signal.SIGINT, signal.SIGALRM))]

stop, after = signal.{stop}, held()
try:
    with stops_raise(once={once}):
{body}
        print("went on", flush=True)
    print("next step", flush=True)
except KeyboardInterrupt:
    print("stopped", flush=True)
    if {once}:
        after[1:3] = signal.SIG_IGN, signal.SIG_IGN
except ValueError as error:
    print(error, flush=True)
assert held() == after, "the handlers and the hook aren't as they should be"
time.sleep(0.1)  # the command cleans up: nothing may interrupt that
print("cleaned up", flush=True)
"""


def ended(stop: str, *body: str, once: bool = False) -> tuple[int, str, str]:
    script = SCRIPT.format(stop=stop, once=once, body="\n".join(f"        {line}" for line in body))
    done = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True, timeout=60, check=False)
    return done.returncode, done.stdout, done.stderr


STOPPED = (0, "stopped\ncleaned up\n", "")
both = pytest.mark.parametrize("stop", ["SIGTERM", "SIGINT"])


@both
def test_a_stop_in_generated_code_ends_with_0(stop: str) -> None:
    """Up to 3.13, Python ends as if killed by SIGINT once a plain KeyboardInterrupt went through `exec` of a text, as
    SQLAlchemy's and dataclasses' code is, though it was caught: a graceful stop then reported 130."""
    assert ended(stop, "exec('signal.raise_signal(stop); pass')") == STOPPED


@both
def test_a_stop_that_python_drops_comes_again(stop: str) -> None:
    """Without it, the server served on until it was killed."""
    assert ended(stop, "Collected(stop)", "time.sleep(10)") == STOPPED


@both
def test_a_dropped_stop_comes_again_on_a_busy_machine(stop: str) -> None:
    """The second one may come while the first is still being seen to: here setting its time takes longer than that."""
    slow = ("real = signal.setitimer", "signal.setitimer = lambda *time_: (real(*time_), time.sleep(0.03))")
    assert ended(stop, *slow, "Collected(stop)", "time.sleep(10)") == STOPPED


@both
@pytest.mark.parametrize("second", ["signal.raise_signal(stop)", "Collected(stop)"], ids=["raised", "dropped"])
def test_two_stops_are_one(second: str, stop: str) -> None:
    """The terminal's and a wrapper's, say. The second doesn't come later, during the command's cleaning up."""
    assert ended(stop, "Collected(stop)", "time.sleep(0.002)", second, "time.sleep(10)") == STOPPED


BROKEN_LOCK = ("import threading", "lock = threading.Lock()", "with lock:", "    lock.release()")


@both
def test_a_stop_hidden_by_pythons_lock_code_is_a_stop(stop: str) -> None:
    """A stop just before a thread that waited takes its lock back: Python gives back a lock it doesn't have, and that
    error came out instead of the stop, with a traceback and exit code 1."""
    assert ended(stop, *BROKEN_LOCK, "    signal.raise_signal(stop)") == STOPPED


@both
def test_an_error_of_the_commands_own_is_no_stop(stop: str) -> None:
    """Whether no stop came, or one that the command had caught, or one that it was dealing with."""
    caught = ("try: signal.raise_signal(stop)", "except KeyboardInterrupt: pass")
    dealing = ("try: signal.raise_signal(stop)", "except KeyboardInterrupt: raise RuntimeError('the block is gone')")
    for lines in (BROKEN_LOCK, (*caught, *BROKEN_LOCK), dealing):
        code, out, error = ended(stop, *lines)
        assert (code, out) == (1, ""), lines
        assert "RuntimeError" in error


def timer(*calls: str) -> tuple[str, ...]:
    """`signal.setitimer` with `calls` in it; `at_end` says whether the block's end is what stops the timer."""
    return (
        "real, once = signal.setitimer, []",
        "def patched(which, seconds, *more):",
        "    at_end = sys._getframe(2).f_code.co_name == 'stops_raise'",
        *(f"    {call}" for call in calls),
        "    return real(which, seconds, *more)",
        "signal.setitimer = patched",
    )


@both
def test_a_second_stop_while_the_first_is_noted_isnt_lost(stop: str) -> None:
    second = timer("if seconds and not once: once.append(1); signal.raise_signal(stop)")
    assert ended(stop, *second, "Collected(stop)", "time.sleep(10)") == STOPPED


def test_a_tick_that_comes_after_the_timer_is_stopped_ends_nothing() -> None:
    """macOS delivers one up to 50 µs late now and then. SIGALRM's own action would end the process (142)."""
    late = timer("if at_end: return real(which, 0.0003)")
    assert ended("SIGTERM", *late, "Collected(stop)", "time.sleep(10)") == STOPPED


@both
def test_a_tick_at_the_blocks_end_changes_nothing(stop: str) -> None:
    slow = timer("if at_end: time.sleep(0.03)")
    ends = ("Collected(stop)", "raise ValueError('the database is not ready')")
    assert ended(stop, *slow, *ends) == (0, "the database is not ready\ncleaned up\n", "")


def test_a_stop_dropped_at_the_very_end_still_stops() -> None:
    code, out, err = ended("SIGTERM", "Collected(stop)")
    assert (code, err) == (0, "") and "next step" not in out and out.endswith("stopped\ncleaned up\n"), out


@both
def test_a_dropped_stop_leaves_another_errors_end_alone(stop: str) -> None:
    ends = ("Collected(stop)", "raise ValueError('the database is not ready')")
    assert ended(stop, *ends) == (0, "the database is not ready\ncleaned up\n", "")


def test_another_dropped_error_is_still_reported() -> None:
    broken = ("class Broken:", "    def __del__(self): raise ValueError('its own')", "Broken()")
    code, out, err = ended("SIGTERM", *broken)
    assert (code, out) == (0, "went on\nnext step\ncleaned up\n") and "its own" in err


POOL = (  # a connection given back to the pool, where `{during}` happens in the middle of its reset
    "from sqlalchemy import event",
    "from open_scheduler.storage import Database",
    "engine = Database('sqlite://').engine",
    "def reset(*_): {during}",
    "event.listen(engine, 'reset', reset)",
    "engine.connect().close()",
)


@both
def test_a_stop_while_a_connection_goes_back_to_the_pool_logs_no_error(stop: str) -> None:
    """SQLAlchemy logs whatever ends a reset as an error with its traceback, a stop too; the stop itself goes on. Not
    that nothing is written: before 2.0.22 it then fails in its own clean-up, which Python reports."""
    code, out, err = ended(stop, *(line.format(during="signal.raise_signal(stop)") for line in POOL))
    assert (code, out) == STOPPED[:2]
    assert "Exception during reset" not in err and "Stopped" not in err


def test_a_failed_reset_is_still_logged() -> None:
    code, out, err = ended("SIGTERM", *(line.format(during="raise OSError('gone')") for line in POOL))
    assert (code, out) == (0, "went on\nnext step\ncleaned up\n")
    assert "Exception during reset or similar" in err and "OSError: gone" in err


@both
def test_where_one_stop_counts_a_dropped_one_still_comes_again(stop: str) -> None:
    assert ended(stop, "Collected(stop)", "time.sleep(10)", once=True) == STOPPED


def test_where_one_stop_counts_nothing_changes_without_one() -> None:
    assert ended("SIGTERM", "pass", once=True) == (0, "went on\nnext step\ncleaned up\n", "")


@both
def test_where_one_stop_counts_no_other_cuts_off_what_it_started(stop: str) -> None:
    """A wrapper's stop, a millisecond after Ctrl+C, met the rollback, the line that says so, or Python's own action
    for the signal, where the handlers had just been given back."""
    script = f"""
import signal
from open_scheduler.stopping import stops_ignored, stops_raise
def again():
    for signum in (signal.SIGINT, signal.SIGTERM):
        signal.raise_signal(signum)
try:
    with stops_raise(once=True):
        try:
            signal.raise_signal(signal.{stop})
        finally:
            again()
            print("rolled back", flush=True)
except KeyboardInterrupt:
    again()
    print("stopped", flush=True)
with stops_ignored():
    print("cleaned up", flush=True)
again()
print("ended", flush=True)
"""
    done = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True, timeout=60, check=False)
    assert (done.returncode, done.stdout, done.stderr) == (0, "rolled back\nstopped\ncleaned up\nended\n", "")


@both
@pytest.mark.parametrize("stopped", [True, False])
def test_a_second_stop_as_a_command_ends_changes_nothing(stopped: bool, stop: str) -> None:
    """The terminal's and a wrapper's come milliseconds apart, so the second one may find the command cleaning up, or
    Python itself ending. It ended with 143, or with 130 and a traceback. Nor does a first one, as Python ends."""
    script = f"""
import atexit, signal, sys
from open_scheduler import cli
from open_scheduler.stopping import stops_ignored, stops_raise
stop = signal.{stop}
before = signal.getsignal(stop)
def main():
    try:
        with stops_raise():
            if {stopped}:
                signal.raise_signal(stop)
    except KeyboardInterrupt:
        with stops_ignored():
            signal.raise_signal(stop)
        assert signal.getsignal(stop) == before
        print("cleaned up", flush=True)
    return 3
class Late:
    def __del__(self): signal.raise_signal(stop)
late = Late()  # goes as Python ends, after what atexit runs
atexit.register(signal.raise_signal, stop)
cli.main = main
cli.run()
"""
    done = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True, timeout=60, check=False)
    assert (done.returncode, done.stdout, done.stderr) == (3, "cleaned up\n" if stopped else "", "")


@both
def test_a_stop_ends_a_command_that_still_waits_for_a_thread(stop: str) -> None:
    """A request's thread that asks a database which no longer answers holds the server's end up, for good: only
    `kill -9` ended it. Its answer and its exit code stay."""
    script = f"""
import signal, threading, time
from open_scheduler import cli
before = signal.getsignal(signal.{stop})
def asking():
    while signal.getsignal(signal.{stop}) == before:
        time.sleep(0.01)
    time.sleep(0.2)
    print("waiting", flush=True)
    threading.Event().wait()
threading.Thread(target=asking).start()
def main():
    print("served", end=" ")  # not written yet when the stop comes, but for the thread's
    return 3
cli.main = main
cli.run()
"""
    with subprocess.Popen([sys.executable, "-c", script], stdout=subprocess.PIPE, stderr=subprocess.PIPE) as process:
        try:
            assert process.stdout is not None and process.stdout.readline() == b"served waiting\n"
            process.send_signal(getattr(signal, stop))
            assert (process.wait(10), process.communicate()) == (3, (b"", b""))
        finally:
            process.kill()


@both
@pytest.mark.parametrize("private", [True, False], ids=["atexit's own call", "a Python without it"])
def test_a_command_that_was_stopped_waits_for_no_thread(stop: str, private: bool) -> None:
    """It gave them their time, so one stop is enough. What runs as Python ends still does, such as the AI plugin's
    line about the calls it couldn't count, as long as Python has the call for that, which isn't a public one."""
    script = f"""
import atexit, signal, threading
if not {private}:
    del atexit._run_exitfuncs
from open_scheduler import cli
from open_scheduler.stopping import stops_raise
threading.Thread(target=threading.Event().wait).start()  # for good, as a request's may
atexit.register(print, "as Python ends", end="")
def main():
    try:
        with stops_raise(once=True):
            print("serving", flush=True)
            while True:
                signal.pause()
    except KeyboardInterrupt:
        print("stopped", end=" ")
        return 3
cli.main = main
cli.run()
"""
    with subprocess.Popen([sys.executable, "-c", script], stdout=subprocess.PIPE, stderr=subprocess.PIPE) as process:
        try:
            assert process.stdout is not None and process.stdout.readline() == b"serving\n"
            process.send_signal(getattr(signal, stop))
            says = b"stopped as Python ends" if private else b"stopped "
            assert (process.wait(10), process.communicate()) == (3, (says, b""))
        finally:
            process.kill()


@both
def test_a_command_after_a_stop_in_the_same_process_ends_as_any_other(stop: str) -> None:
    """A host or a test may call `run()` in its own process, which goes on after it. Once any stop had been taken there,
    the next command ended the whole process."""
    script = f"""
import signal
from open_scheduler import cli
from open_scheduler.stopping import stops_raise
try:
    with stops_raise():
        signal.raise_signal(signal.{stop})
except KeyboardInterrupt:
    print("stopped")
cli.main = lambda: 3
try:
    cli.run()
except SystemExit as ended:
    print("ended with", ended.code)
"""
    done = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True, timeout=60, check=False)
    assert (done.returncode, done.stdout, done.stderr) == (0, "stopped\nended with 3\n", "")


def test_two_ctrl_c_before_a_command_takes_them_are_one_line() -> None:
    """A second one, within the same millisecond, came between the line and the end."""
    script = """
import os, signal
from open_scheduler.stopping import ctrl_c_ends
write = os.write
def written(*args):
    write(*args)
    signal.raise_signal(signal.SIGINT)
os.write = written
ctrl_c_ends()
signal.raise_signal(signal.SIGINT)
"""
    done = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True, timeout=60, check=False)
    assert (done.returncode, done.stdout, done.stderr) == (130, "", "error: stopped\n")


def test_ctrl_c_before_a_command_takes_it_is_a_line() -> None:
    """The command line takes up to a second to load, and nothing catches a Ctrl+C there: it was a traceback."""
    script = """
import signal
from open_scheduler import cli
class Late:
    def __del__(self): signal.raise_signal(signal.SIGINT)
late = Late()  # a second one, as Python ends
cli.main = lambda: signal.raise_signal(signal.SIGINT)
cli.run()
"""
    done = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True, timeout=60, check=False)
    assert (done.returncode, done.stdout, done.stderr) == (130, "", "error: stopped\n")


LOADS = """
import importlib.metadata, os, signal, sys
class Asked:  # Ctrl+C as this module is first asked for
    def find_spec(self, name, path=None, target=None):
        if name == {module!r}:
            signal.raise_signal(signal.SIGINT)
class Unhashable:  # pydantic goes on, whatever is raised here
    def __hash__(self): signal.raise_signal(signal.SIGINT)
def loading(what):
    from pydantic_core import SchemaValidator, core_schema
    if {module!r} == what:
        SchemaValidator(core_schema.literal_schema([Unhashable()]))
class Plugin:
    name = "installed"
    def load(self):
        loading("a plugin")
        os._exit(3)  # it was lost
class Extension:
    name = "app"
    def load(self):
        loading("app")
        return lambda commands: commands.add(
            "app run", help="", run=self.run, load=lambda: loading("app run"), database=False, plugins=False
        )
    def run(self, args, context):
        try:
            signal.raise_signal(signal.SIGINT)
        finally:
            print("tidied up")
real = importlib.metadata.entry_points
installed = {{"open_scheduler.cli": [Extension()], "open_scheduler.plugins": [Plugin()]}}
importlib.metadata.entry_points = lambda *, group: installed[group] if group in installed else real(group=group)
sys.meta_path.insert(0, Asked())
sys.argv = ["open-scheduler", *{command!r}.split()]
from open_scheduler.__main__ import run
run()
"""


def loads(module: str, command: str = "app run", **environ: str) -> tuple[int, str, str]:
    script = LOADS.format(module=module, command=command)
    done = subprocess.run(
        [sys.executable, "-c", script],
        env={**os.environ, **environ},
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    return done.returncode, done.stdout, done.stderr


@pytest.mark.parametrize("module", ["open_scheduler.cli", "pydantic", "sqlalchemy", "app", "app run"])
def test_ctrl_c_while_the_command_line_loads_is_a_line(module: str) -> None:
    """It was a traceback until the command line itself had loaded. After that, a library that goes on after any error
    lost it, or the extension that was loading was skipped with a warning. What a command loads as it's run counts."""
    assert loads(module) == (130, "", "error: stopped\n")


@pytest.mark.parametrize("command", ["db upgrade", "events prune", "serve"])
def test_ctrl_c_while_an_installed_plugin_loads_is_a_line(command: str) -> None:
    """A plugin is code to load as well, with models of its own, and a command loads it before it begins."""
    environ = {
        "OPEN_SCHEDULER_DATABASE_URL": "sqlite://",
        "OPEN_SCHEDULER_JWT_ISSUER": "https://id.example",
        "OPEN_SCHEDULER_JWT_AUDIENCE": "open-scheduler",
        "OPEN_SCHEDULER_JWT_JWKS_URL": "https://id.example/keys",
    }
    assert loads("a plugin", command, **environ) == (130, "", "error: stopped\n")


def test_ctrl_c_lets_an_extensions_command_tidy_up() -> None:
    assert loads("") == (130, "tidied up\n", "error: stopped\n")


def test_ctrl_c_lets_the_librarys_own_commands_tidy_up() -> None:
    script = """
import signal, sys
from open_scheduler import cli
from open_scheduler.__main__ import run
def prune(*args):
    try:
        signal.raise_signal(signal.SIGINT)
    finally:
        print("tidied up")
cli._prune = prune
sys.argv = ["open-scheduler", "events", "prune", "--url", "sqlite://"]
run()
"""
    done = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True, timeout=60, check=False)
    assert (done.returncode, done.stdout, done.stderr) == (130, "tidied up\n", "error: stopped\n")


def test_the_installed_command_loads_nothing_heavy_before_it_takes_ctrl_c() -> None:
    project = tomllib.loads((Path(__file__).parents[1] / "pyproject.toml").read_text())["project"]
    assert project["scripts"] == {"open-scheduler": "open_scheduler.__main__:run"}
    script = "import sys; had = set(sys.modules); import open_scheduler.__main__; print(*(set(sys.modules) - had))"
    done = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True, timeout=60, check=True)
    loaded = {name for name in done.stdout.split() if name.split(".")[0] not in sys.stdlib_module_names}
    assert loaded == {"open_scheduler", "open_scheduler.__main__", "open_scheduler.stopping"}
