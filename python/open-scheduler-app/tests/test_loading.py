"""What `open-scheduler` and the package itself load, and when, each in a process of its own: a command that says its
help or its version must not wait for the whole app, about a second on a quiet machine."""

import os
import pkgutil
import subprocess
import sys
from pathlib import Path

import pytest

import open_scheduler_app

QUICK = {
    "open_scheduler",
    "open_scheduler.__main__",
    "open_scheduler.cli",
    "open_scheduler.env",
    "open_scheduler.stopping",
    "open_scheduler_app",
    "open_scheduler_app.cli",
}
"""What says a version, a help or a usage error."""

COMMAND = """
import os, sys
had = set(sys.modules)
from open_scheduler.__main__ import run
sys.argv = ["open-scheduler", *sys.argv[1:]]
try:
    run()
finally:
    # Python's own are those of its list, and what lies beside them: 3.15 has a module that its list doesn't name.
    own = {name for name, module in sys.modules.items()
           if os.path.dirname(getattr(module, "__file__", None) or "") == os.path.dirname(os.__file__)}
    own |= sys.stdlib_module_names
    loaded = {name for name in set(sys.modules) - had if name.partition(".")[0] not in own}
    print("loaded:", *sorted(loaded), file=sys.stderr)
"""


def python(script: str, *args: str) -> tuple[int, str, str]:
    env = os.environ | {"PYTHON_COLORS": "0"}  # Python 3.14 and newer color a usage error, in CI too (FORCE_COLOR)
    done = subprocess.run(
        [sys.executable, "-c", script, *args], env=env, capture_output=True, text=True, timeout=120, check=False
    )
    return done.returncode, done.stdout, done.stderr


@pytest.mark.parametrize(
    "command",
    ["--version", "--help", "app --help", "app serve --help", "admin reset-password --help", "admin reset-password"],
)
def test_a_command_that_only_says_something_loads_neither_the_app_nor_any_package(command: str) -> None:
    code, _, err = python(COMMAND, *command.split())
    said, _, loaded = err.rpartition("loaded: ")
    assert set(loaded.split()) == QUICK
    if command == "admin reset-password":
        assert code == 2 and "error: the following arguments are required: --email" in said
    else:
        assert (code, said) == (0, "")


def test_the_package_brings_a_name_when_it_is_asked_for() -> None:
    script = """
import sys
import open_scheduler_app
assert set(open_scheduler_app.__all__) <= set(dir(open_scheduler_app))
print(*(name for name in sys.modules if name.startswith("open_scheduler")))
from open_scheduler_app import AppHooks, AppSettings, __version__, create_app, read_app_settings
from open_scheduler_app import start  # a module of it, as before
from open_scheduler_app.app import create_app as made_there
assert create_app is made_there is open_scheduler_app.create_app and AppHooks is open_scheduler_app.hooks.AppHooks
namespace = {}
exec("from open_scheduler_app import *", namespace)
assert set(open_scheduler_app.__all__) <= set(namespace)
try:
    open_scheduler_app.nothing
except AttributeError as error:
    print(error)
"""
    assert python(script) == (
        0,
        "open_scheduler_app\nmodule 'open_scheduler_app' has no attribute 'nothing'\n",
        "",
    )


def test_two_threads_that_ask_for_different_names_load_one_after_the_other() -> None:
    """Two that load modules which need each other's wait for each other: Python 3.14 calls it a deadlock."""
    script = """
import importlib, threading
import open_scheduler_app
real, both, loading, together = importlib.import_module, threading.Barrier(2), [], threading.Event()
def import_module(name, package=None):
    if package != "open_scheduler_app":
        return real(name, package)
    loading.append(name)
    if len(loading) == 2:
        together.set()
    together.wait(1)  # time for the other thread to come in
    try:
        return real(name, package)
    finally:
        loading.remove(name)
importlib.import_module = import_module
found = {}
def ask(name):
    both.wait()
    found[name] = getattr(open_scheduler_app, name).__name__
threads = [threading.Thread(target=ask, args=(name,)) for name in ("create_app", "AppHooks")]
for thread in threads:
    thread.start()
for thread in threads:
    thread.join()
print(*sorted(found.values()), "together" if together.is_set() else "one by one")
"""
    assert python(script) == (0, "AppHooks create_app one by one\n", "")


def test_each_module_of_the_app_can_be_the_first() -> None:
    """While the package loaded the whole app, that order alone kept several of them from asking for each other in a
    circle. In one process, which forgets the app in between: the libraries stay, so a module takes a moment."""
    names = [found.name for found in pkgutil.walk_packages(open_scheduler_app.__path__, "open_scheduler_app.")]
    assert len(names) > 60
    script = """
import importlib, sys, traceback
for name in sys.argv[1:]:
    for loaded in [loaded for loaded in sys.modules if loaded.partition(".")[0] == "open_scheduler_app"]:
        del sys.modules[loaded]
    try:
        importlib.import_module(name)
    except ImportError as error:
        print(f"{name}: {error}")
"""
    assert python(script, *names) == (0, "", "")


ASKED = """
import os, signal, sys
class Unhashable:  # pydantic goes on, whatever is raised here
    def __hash__(self): signal.raise_signal(signal.SIGINT)
class Asked:  # Ctrl+C as this module is first asked for
    def find_spec(self, name, path=None, target=None):
        if name == {module!r}:
            from pydantic_core import SchemaValidator, core_schema
            SchemaValidator(core_schema.literal_schema([Unhashable()]))
            os._exit(3)  # it was lost
sys.meta_path.insert(0, Asked())
from open_scheduler.__main__ import run
sys.argv = ["open-scheduler", *sys.argv[1:]]
run()
"""


@pytest.mark.parametrize("module", ["open_scheduler_app.start", "open_scheduler_ai", "open_scheduler_products"])
@pytest.mark.parametrize("command", ["app serve", "app migrate", "admin list"])
def test_ctrl_c_while_a_command_loads_the_app_is_a_line(
    command: str, module: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Nothing has begun yet that it could break off. As an interrupt, a library would lose it that goes on after any
    error, as pydantic does while it builds a model."""
    monkeypatch.setenv("OPEN_SCHEDULER_DATA_DIR", str(tmp_path / "data"))
    assert python(ASKED.format(module=module), *command.split()) == (130, "", "error: stopped\n")
    assert not (tmp_path / "data").exists()
