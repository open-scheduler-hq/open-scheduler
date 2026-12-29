"""Extensions of the `open-scheduler` command (M7 spec §3.3): installed packages add commands through the entry-point
group `open_scheduler.cli`; each gets the library's `--url`, `--plugin` and `--disable` handling. A broken extension
is skipped whole, with a warning, and the CLI keeps working."""

import argparse
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, cast

import pytest

from open_scheduler import cli
from open_scheduler.cli import ENV_DISABLED_PLUGINS, ENV_PLUGINS, ENV_URL, CliCommands, CommandContext, main
from open_scheduler.plugins import PluginError

from .plugins.notes import NOTES

NOTES_PLUGIN = "tests.plugins.notes:NOTES"


@pytest.fixture(autouse=True)
def nothing_from_the_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in (ENV_PLUGINS, ENV_DISABLED_PLUGINS, ENV_URL):
        monkeypatch.delenv(name, raising=False)


@dataclass
class FakeEntryPoint:
    name: str
    loaded: Any

    def load(self) -> Any:
        if isinstance(self.loaded, BaseException):
            raise self.loaded
        return self.loaded


def install(monkeypatch: pytest.MonkeyPatch, **extensions: Callable[[CliCommands], None] | BaseException | str) -> None:
    """Make `extensions` (name → the callable, or an exception its loading raises) the installed ones."""
    points = [FakeEntryPoint(name, loaded) for name, loaded in extensions.items()]

    def fake(*, group: str) -> list[FakeEntryPoint]:
        assert group == "open_scheduler.cli"
        return points

    monkeypatch.setattr(cli, "entry_points", fake)


Ran = list[tuple[argparse.Namespace, CommandContext]]


def app_commands(ran: Ran) -> Callable[[CliCommands], None]:
    def run(args: argparse.Namespace, context: CommandContext) -> int:
        ran.append((args, context))
        return 0

    def options(parser: argparse.ArgumentParser) -> None:
        parser.add_argument("--port", type=int, default=8000)

    def extend(commands: CliCommands) -> None:
        commands.group("app", help="the app's commands")
        commands.add("app serve", help="serve the app", run=run, arguments=options)
        commands.add("admin reset-password", help="reset a password", run=run, database=False, plugins=False)

    return extend


def test_an_extension_adds_nested_commands_with_the_library_options(monkeypatch: pytest.MonkeyPatch) -> None:
    ran: Ran = []
    install(monkeypatch, app=app_commands(ran))
    assert main(["app", "serve", "--url", "sqlite://", "--port", "9000", "--disable", "csv"]) == 0
    args, context = ran[0]
    assert args.port == 9000
    assert context.url == "sqlite://"
    assert context.plugins == ()
    assert context.disabled_plugins == ("csv",)
    assert isinstance(context.parser, argparse.ArgumentParser)
    assert context.parser.prog.endswith("app serve")


def test_the_url_and_plugins_come_from_the_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    ran: Ran = []
    install(monkeypatch, app=app_commands(ran))
    monkeypatch.setenv(ENV_URL, "sqlite:///from-env.db")
    monkeypatch.setenv(ENV_PLUGINS, NOTES_PLUGIN)
    assert main(["app", "serve"]) == 0
    assert ran[0][1].url == "sqlite:///from-env.db"
    assert ran[0][1].plugins == (NOTES,)


def test_plugin_loads_a_plugin(monkeypatch: pytest.MonkeyPatch) -> None:
    ran: Ran = []
    install(monkeypatch, app=app_commands(ran))
    assert main(["app", "serve", "--url", "sqlite://", "--plugin", NOTES_PLUGIN]) == 0
    assert ran[0][1].plugins == (NOTES,)


def test_a_missing_url_is_a_usage_error_naming_the_command(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    install(monkeypatch, app=app_commands([]))
    with pytest.raises(SystemExit) as raised:
        main(["app", "serve"])
    assert raised.value.code == 2
    assert f"app serve needs --url or the {ENV_URL} environment variable" in capsys.readouterr().err


def test_a_command_without_the_database_takes_no_url(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    ran: Ran = []
    install(monkeypatch, app=app_commands(ran))
    assert main(["admin", "reset-password"]) == 0
    assert ran[0][1].url is None
    assert ran[0][1].plugins == () and ran[0][1].disabled_plugins == ()
    with pytest.raises(SystemExit):
        main(["admin", "reset-password", "--url", "sqlite://"])
    assert "unrecognized arguments: --url" in capsys.readouterr().err


def test_help_lists_the_extensions_commands(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    install(monkeypatch, app=app_commands([]))
    with pytest.raises(SystemExit):
        main(["--help"])
    out = capsys.readouterr().out
    assert "app" in out and "the app's commands" in out and "admin" in out
    with pytest.raises(SystemExit):
        main(["app", "--help"])
    assert "serve the app" in capsys.readouterr().out


def test_a_plugin_error_in_an_extension_command_is_an_error_line(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def failing(args: argparse.Namespace, context: CommandContext) -> int:
        raise PluginError("plugin 'x' can't run")

    install(monkeypatch, app=lambda commands: commands.add("app check", help="check", run=failing))
    assert main(["app", "check", "--url", "sqlite://"]) == 1
    assert "error: plugin 'x' can't run" in capsys.readouterr().err


def test_what_a_command_needs_is_loaded_right_before_it_runs(monkeypatch: pytest.MonkeyPatch) -> None:
    did: list[str] = []

    def check(args: argparse.Namespace, context: CommandContext) -> int:
        did.append("run")
        return 0

    def extend(commands: CliCommands) -> None:
        commands.add("app check", help="", run=check, database=False, load=lambda: did.append("load"))
        commands.add("app other", help="", run=lambda args, context: 0, database=False)

    install(monkeypatch, app=extend)
    for quick in (["--help"], ["app", "check", "--help"], ["app", "check", "--nothing"]):
        with pytest.raises(SystemExit):
            main(quick)
    assert main(["app", "other"]) == 0
    assert did == []
    assert main(["app", "check"]) == 0
    assert did == ["load", "run"]


def test_a_plugin_error_while_a_command_loads_is_an_error_line_too(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def load() -> None:
        raise PluginError("plugin 'x' can't be loaded")

    def extend(commands: CliCommands) -> None:
        commands.add("app check", help="", run=lambda args, context: 0, database=False, load=load)

    install(monkeypatch, app=extend)
    assert main(["app", "check"]) == 1
    assert capsys.readouterr().err == "error: plugin 'x' can't be loaded\n"


# --- broken extensions -------------------------------------------------------------------------------------------


def skipped(capsys: pytest.CaptureFixture[str], name: str) -> str:
    err = capsys.readouterr().err
    assert f"warning: the command-line extension {name!r} was skipped" in err, err
    return err


def test_an_extension_that_wont_import_is_skipped(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    ran: Ran = []
    install(monkeypatch, broken=ImportError("No module named 'gone'"), app=app_commands(ran))
    assert main(["app", "serve", "--url", "sqlite://"]) == 0
    assert "No module named 'gone'" in skipped(capsys, "broken")
    assert main(["openapi"]) == 0  # the library's commands still work


def test_an_extension_that_raises_is_skipped_whole(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def half(commands: CliCommands) -> None:
        commands.add("half done", help="added before the error", run=lambda args, context: 0)
        raise RuntimeError("boom")

    install(monkeypatch, half=half)
    with pytest.raises(SystemExit):
        main(["half", "done", "--url", "sqlite://"])
    assert "boom" in skipped(capsys, "half")


def test_an_extension_whose_options_raise_is_skipped(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def bad_options(parser: argparse.ArgumentParser) -> None:
        parser.add_argument("--url")  # the library's own

    install(monkeypatch, bad=lambda c: c.add("app run", help="run", run=lambda a, c: 0, arguments=bad_options))
    with pytest.raises(SystemExit):
        main(["app", "run"])
    skipped(capsys, "bad")


def test_an_entry_point_that_isnt_callable_is_skipped(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    install(monkeypatch, odd="not a function")
    assert main(["openapi"]) == 0
    skipped(capsys, "odd")


@pytest.mark.parametrize("path", ["db", "db repair", "serve", "openapi now", "worker", "roles", "events"])
def test_a_core_command_name_is_taken(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], path: str
) -> None:
    install(monkeypatch, clash=lambda commands: commands.add(path, help="mine", run=lambda a, c: 0))
    assert main(["openapi"]) == 0
    assert "taken" in skipped(capsys, "clash")


def test_two_extensions_naming_the_same_command_keep_the_first(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    ran: Ran = []
    install(
        monkeypatch,
        first=app_commands(ran),
        second=lambda commands: commands.add("app serve", help="again", run=lambda a, c: 1),
    )
    assert main(["app", "serve", "--url", "sqlite://"]) == 0
    assert len(ran) == 1
    skipped(capsys, "second")


def test_a_leaf_and_a_group_cant_share_a_name(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    ran: Ran = []
    install(  # extensions load in name order: `app` first
        monkeypatch,
        app=app_commands(ran),
        leaf=lambda commands: commands.add("app", help="a leaf where a group is", run=lambda a, c: 1),
        under=lambda commands: commands.add("app serve now", help="under a leaf", run=lambda a, c: 1),
    )
    assert main(["app", "serve", "--url", "sqlite://"]) == 0
    err = capsys.readouterr().err
    assert "'leaf' was skipped" in err and "'under' was skipped" in err


@pytest.mark.parametrize("path", ["", "App serve", "app  serve", "app/serve", "-app"])
def test_a_badly_formed_path_is_refused(path: str) -> None:
    with pytest.raises(ValueError, match="command"):
        CliCommands().add(path, help="x", run=lambda a, c: 0)


def test_a_load_that_isnt_a_function_is_refused() -> None:
    with pytest.raises(ValueError, match="'app check' needs a function as load, not 'app'"):
        CliCommands().add("app check", help="x", run=lambda a, c: 0, load=cast(Any, "app"))


def test_help_still_works_with_a_broken_extension(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    install(monkeypatch, broken=ImportError("nope"))
    with pytest.raises(SystemExit) as raised:
        main(["--help"])
    assert raised.value.code == 0
    captured = capsys.readouterr()
    assert "db" in captured.out
    assert "'broken' was skipped" in captured.err


# --- one extension can't break the command line --------------------------------------------------


def _run(args: argparse.Namespace, context: CommandContext) -> int:
    return 0


def _host_option(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("-h", "--host")  # -h is the help of every command


class _SecondTimeRaises:
    def __init__(self) -> None:
        self.calls = 0

    def __call__(self, parser: argparse.ArgumentParser) -> None:
        self.calls += 1
        if self.calls > 1:
            raise RuntimeError("not twice")
        parser.add_argument("--port")


def _sys_exit_extension(commands: CliCommands) -> None:
    raise SystemExit(3)


def _dash_h(commands: CliCommands) -> None:
    commands.add("app serve", help="serve", run=_run, arguments=_host_option)


def _second_call(commands: CliCommands) -> None:
    commands.add("app serve", help="serve", run=_run, arguments=_SecondTimeRaises())


def _group_percent(commands: CliCommands) -> None:
    commands.group("app", help="50% off")
    commands.add("app serve", help="serve", run=_run)


def _command_percent(commands: CliCommands) -> None:
    commands.add("app serve", help="100% off", run=_run)


@pytest.mark.parametrize(
    "extension",
    [
        pytest.param(_dash_h, id="dash-h"),
        pytest.param(_second_call, id="second-call"),
        pytest.param(_group_percent, id="group-%"),
        pytest.param(_command_percent, id="command-%"),
        pytest.param(_sys_exit_extension, id="sys-exit"),
        pytest.param(SystemExit(4), id="sys-exit-at-import"),
    ],
)
def test_a_broken_extension_never_stops_the_library_or_its_help(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], extension: Any
) -> None:
    install(monkeypatch, broken=extension)
    assert main(["openapi"]) == 0
    skipped(capsys, "broken")
    for words in (["--help"], ["app", "--help"]):
        with pytest.raises(SystemExit):
            main(words)
        assert "Traceback" not in capsys.readouterr().err


def test_an_option_may_be_named_like_the_librarys_own_bookkeeping(monkeypatch: pytest.MonkeyPatch) -> None:
    ran: Ran = []

    def run(args: argparse.Namespace, context: CommandContext) -> int:
        ran.append((args, context))
        return 0

    def options(parser: argparse.ArgumentParser) -> None:
        parser.add_argument("--extension")
        parser.add_argument("--named")
        parser.add_argument("--extension-parser")

    install(monkeypatch, app=lambda c: c.add("app serve", help="serve", run=run, arguments=options, database=False))
    assert main(["app", "serve", "--extension", "x", "--named", "y", "--extension-parser", "z"]) == 0
    [(args, _)] = ran
    assert (args.extension, args.named, args.extension_parser) == ("x", "y", "z")
