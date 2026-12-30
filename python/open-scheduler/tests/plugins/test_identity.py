"""Plugin identity (M4 spec §2.1–§2.3): a name that namespaces everything a plugin adds, switching plugins off before
they're imported, replacing a built-in plugin, versions, `unavailable`, and the checks of what each plugin adds."""

import json
import logging
import math
from collections.abc import Callable, Iterator
from datetime import timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import APIRouter

import open_scheduler.plugins.builtin as builtin
import open_scheduler.plugins.manager as manager
from open_scheduler import __version__
from open_scheduler.api import create_app, scheduler_of
from open_scheduler.hooks import ACTIONS, AllowAll, AuthCheck
from open_scheduler.permissions import PERMISSIONS
from open_scheduler.plugins import (
    RESERVED,
    Action,
    EventHandler,
    JobKind,
    Permission,
    PluginError,
    PluginRoutes,
    Plugins,
    hookimpl,
)
from open_scheduler.plugins.manager import load_installed
from open_scheduler.schemas import EVENT_ACTIONS
from open_scheduler.service import Scheduler, jobs
from open_scheduler.storage import Database

REQUIRES = ">=0.1.0.dev0,<0.2"
I18N = Path(__file__).resolve().parents[4] / "js" / "core" / "src" / "i18n" / "en.json"


def _returning(value: object) -> Callable[[object], object]:
    def implementation(self: object) -> object:
        return value

    return implementation


def plugin(name: object = "notes", version: str | None = None, /, **returns: object) -> Any:
    """A plugin object named `name`, of `version` if given, whose hooks return what `returns` gives, by hook name."""
    attributes: dict[str, object] = {"OPEN_SCHEDULER_NAME": name, "OPEN_SCHEDULER_REQUIRES": REQUIRES}
    if version is not None:
        attributes["OPEN_SCHEDULER_VERSION"] = version
    for hook, value in returns.items():
        attributes[hook] = hookimpl(_returning(value))
    return type(f"Plugin_{name}", (), attributes)()


def leaving(reason: object) -> Any:
    """A plugin named `away` that leaves itself out for `reason` (None: it stays)."""

    class Away:
        OPEN_SCHEDULER_NAME = "away"
        OPEN_SCHEDULER_REQUIRES = REQUIRES
        asked = 0

        @hookimpl
        def unavailable(self, hooks: object) -> object:
            type(self).asked += 1
            return reason

    return Away()


def load(*extra: object, **options: Any) -> Plugins:
    return Plugins(extra, load_entry_points=False, **options)


class FakeEntryPoint:
    def __init__(self, name: str, plugin: object, version: str | None = None) -> None:
        self.name = name
        self._plugin = plugin
        self.dist = None if version is None else SimpleNamespace(version=version)
        self.loaded = False

    def load(self) -> object:
        self.loaded = True
        return self._plugin


@pytest.fixture
def installed(monkeypatch: pytest.MonkeyPatch) -> Callable[..., None]:
    """Serve these entry points as the installed plugins."""

    def install(*found: FakeEntryPoint) -> None:
        def serve(*, group: str) -> list[FakeEntryPoint]:
            return list(found)

        monkeypatch.setattr(manager, "entry_points", serve)

    return install


class Csv:
    """A stand-in for a built-in plugin (part D brings the real ones)."""

    OPEN_SCHEDULER_NAME = "csv"
    OPEN_SCHEDULER_REQUIRES = REQUIRES
    made = 0

    def __init__(self, max_rows: int = 50_000) -> None:
        type(self).made += 1
        self.max_rows = max_rows


@pytest.fixture
def built_in(monkeypatch: pytest.MonkeyPatch) -> Iterator[type[Csv]]:
    monkeypatch.setattr(builtin, "BUILTIN_PLUGINS", (Csv,))
    Csv.made = 0
    yield Csv


# --- names ----------------------------------------------------------------------------------------------------------


def test_a_plugin_needs_a_name() -> None:
    nameless = SimpleNamespace(OPEN_SCHEDULER_REQUIRES=REQUIRES, __name__="nameless_plugin")
    with pytest.raises(PluginError, match=r"nameless_plugin.*OPEN_SCHEDULER_NAME"):
        load(nameless)


@pytest.mark.parametrize(
    "name", ["Notes", "1notes", "n", "x" * 33, "no-tes", "notes.x", "notes_x", "csv_import", "", 5, None]
)
def test_a_name_has_a_form(name: object) -> None:
    """No underscores: `osp_<name>_` then starts the tables of one plugin only, whatever else is
    installed, and so does `<name>_` its operation ids."""
    with pytest.raises(PluginError, match=r"OPEN_SCHEDULER_NAME.*letters or digits"):
        load(plugin(name))


@pytest.mark.parametrize("name", ["ab", "notes2", "x" * 32])
def test_names_of_the_form_load(name: str) -> None:
    assert load(plugin(name)).names == [name]


def test_the_products_plugin_may_be_named_products() -> None:
    """The products' plugin is named `products` (M10 spec §13); the core's namespaces are `product` and `template`."""
    assert load(plugin("products")).names == ["products"]
    for name in ("product", "template"):
        with pytest.raises(PluginError, match="reserved"):
            load(plugin(name))


@pytest.mark.parametrize("name", ["booking", "calendar", "plugin", "webhook", "tenant"])
def test_the_cores_namespaces_are_reserved(name: str) -> None:
    with pytest.raises(PluginError, match="reserved"):
        load(plugin(name))


def test_reserved_holds_every_namespace_of_the_core() -> None:
    """Every first segment of an error code with a message, event kind, permission, action and job kind of the core:
    read from their sources, so a namespace the core adds can't slip by."""
    codes = {key.split(".")[0] for key in json.loads(I18N.read_text(encoding="utf-8"))}
    kinds = set(EVENT_ACTIONS)
    prefixes = {name.split(".")[0] for name in (*PERMISSIONS, *ACTIONS, *jobs.KINDS)}
    assert codes | kinds | prefixes <= RESERVED


def test_a_plugin_named_app_cant_replace_the_web_apps_texts() -> None:
    """A plugin's texts start with its name and win over the web app's, whose own start with `app.`."""
    with pytest.raises(PluginError, match="reserved"):
        load(plugin("app"))


def test_two_plugins_with_one_name_stop_startup() -> None:
    with pytest.raises(PluginError, match="two plugins are named 'notes'"):
        load(plugin("notes"), plugin("notes"))


def test_a_name_that_starts_with_another_runs_beside_it() -> None:
    """`csv` has the tables `osp_csv_…`, `csvimport` `osp_csvimport_…`: neither prefix starts the other's tables."""
    assert load(plugin("csvimport"), plugin("csv")).names == ["csv", "csvimport"]


def test_an_entry_point_carries_its_plugins_name(installed: Callable[..., None]) -> None:
    installed(FakeEntryPoint("other", plugin("notes")))
    with pytest.raises(PluginError, match=r"entry point 'other'.*'notes'"):
        Plugins()


# --- switching off and replacing ------------------------------------------------------------------------------------


def test_a_switched_off_entry_point_is_never_imported(installed: Callable[..., None]) -> None:
    entry_point = FakeEntryPoint("notes", plugin("notes"))
    installed(entry_point)
    plugins = Plugins(disabled=("notes",))
    assert (plugins.names, entry_point.loaded) == ([], False)


def test_a_switched_off_entry_point_can_be_broken(installed: Callable[..., None]) -> None:
    class Broken(FakeEntryPoint):
        def load(self) -> object:
            raise ImportError("this plugin can't even be imported")

    installed(Broken("broken", None))
    assert Plugins(disabled=("broken",)).names == []


def test_a_command_loads_the_installed_plugins_ahead_but_for_the_switched_off(installed: Callable[..., None]) -> None:
    class Broken(FakeEntryPoint):
        def load(self) -> object:
            raise ImportError("this plugin can't even be imported")

    points = [FakeEntryPoint("notes", plugin("notes")), FakeEntryPoint("off", plugin("off"))]
    installed(Broken("broken", None), *points)
    load_installed(disabled=("off",))
    assert [point.loaded for point in points] == [True, False]
    with pytest.raises(ImportError, match="can't even be imported"):  # what is wrong comes out where plugins are made
        Plugins(disabled=("off",))


def test_a_plugin_that_failed_ahead_is_not_imported_again(installed: Callable[..., None]) -> None:
    """A second import meets what the first left behind, a table say, and its error would hide what is wrong."""

    class Broken(FakeEntryPoint):
        def load(self) -> object:
            if self.loaded:
                raise ImportError("the table 'notes' is already defined")
            self.loaded = True
            raise ImportError("the setting NOTES_KEY is missing")

    broken = Broken("broken", None)
    installed(broken)
    load_installed()
    for _ in range(2):  # whoever makes the plugins again in this process is told the same
        with pytest.raises(ImportError, match="NOTES_KEY is missing"):
            Plugins()
    broken.loaded = False
    load_installed()  # another command in this process looks again
    with pytest.raises(ImportError, match="NOTES_KEY is missing"):
        Plugins()
    assert broken.loaded


def test_a_plugin_given_in_code_can_be_switched_off() -> None:
    assert load(plugin("notes"), plugin("other"), disabled=("notes",)).names == ["other"]


def test_a_built_in_plugin_loads_by_default(built_in: type[Csv]) -> None:
    [active] = load().active
    assert (active.name, active.version, active.builtin, type(active.plugin)) == ("csv", __version__, True, Csv)


def test_a_switched_off_built_in_plugin_is_never_made(built_in: type[Csv]) -> None:
    assert load(disabled=("csv",)).names == []
    assert built_in.made == 0


def test_a_plugin_given_in_code_replaces_the_built_in_one_of_its_name(built_in: type[Csv]) -> None:
    [active] = load(plugin("csv")).active
    assert (active.builtin, active.version, built_in.made) == (False, None, 0)
    [active] = load(Csv(max_rows=10)).active  # the built-in plugin with other settings
    assert isinstance(active.plugin, Csv)
    assert (active.builtin, active.version, active.plugin.max_rows) == (True, __version__, 10)


def test_an_installed_plugin_cannot_replace_a_built_in_one(built_in: type[Csv], installed: Callable[..., None]) -> None:
    installed(FakeEntryPoint("csv", plugin("csv")))
    with pytest.raises(PluginError, match="two plugins are named 'csv'"):
        Plugins()


def test_scheduler_and_create_app_switch_plugins_off() -> None:
    scheduler = Scheduler("sqlite://", plugins=[plugin("notes")], disabled_plugins=("notes",), load_entry_points=False)
    assert scheduler.plugins.names == []
    app = create_app(Database("sqlite://"), AllowAll(), plugins=[plugin("notes")], load_entry_points=False)
    assert scheduler_of(app).plugins.names == ["notes"]
    app = create_app(
        Database("sqlite://"),
        AllowAll(),
        plugins=[plugin("notes")],
        disabled_plugins=("notes",),
        load_entry_points=False,
    )
    assert scheduler_of(app).plugins.names == []


# --- versions and unavailable ---------------------------------------------------------------------------------------


def test_versions(installed: Callable[..., None]) -> None:
    installed(
        FakeEntryPoint("distversion", plugin("distversion"), version="2.3.4"),
        FakeEntryPoint("ownversion", plugin("ownversion", "1.0"), version="2.3.4"),
        FakeEntryPoint("noversion", plugin("noversion")),
    )
    plugins = Plugins([plugin("incode"), plugin("versioned", "0.1.0")])
    assert {p.name: p.version for p in plugins.active} == {
        "distversion": "2.3.4",
        "ownversion": "1.0",
        "noversion": None,
        "incode": None,
        "versioned": "0.1.0",
    }
    assert all(not p.builtin for p in plugins.active)


def test_a_plugin_can_leave_itself_out(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.WARNING, logger="open_scheduler.plugins.manager")
    assert load(leaving("the host has no get_user hook"), plugin("notes"), hooks=AllowAll()).names == ["notes"]
    assert "'away'" in caplog.text and "the host has no get_user hook" in caplog.text


def test_a_plugin_that_can_run_stays() -> None:
    away = leaving(None)
    assert load(away, hooks=AllowAll()).names == ["away"]
    assert type(away).asked == 1


def test_unavailable_is_not_asked_without_hooks() -> None:
    away = leaving("never asked")
    assert load(away).names == ["away"]
    assert type(away).asked == 0


@pytest.mark.parametrize("reason", [5, ""])
def test_unavailable_answers_a_reason_or_none(reason: object) -> None:
    with pytest.raises(PluginError, match=r"'away'.*unavailable"):
        load(leaving(reason), hooks=AllowAll())


# --- what a plugin adds ---------------------------------------------------------------------------------------------


def _run(running: object) -> None: ...


def _decide(check: AuthCheck) -> bool:
    return True


CONTRIBUTIONS: dict[str, Callable[[str], object]] = {
    "permissions": lambda name: Permission(name),
    "actions": lambda name: Action(name, _decide),
    "job_kinds": lambda name: JobKind(name, _run),
    "event_handlers": lambda name: EventHandler(name, _run),
}


@pytest.mark.parametrize("hook", sorted(CONTRIBUTIONS))
@pytest.mark.parametrize("name", ["other.add", "notes", "notes.", "notes.Add", "notes.add-x", "notes." + "x" * 59])
def test_what_a_plugin_adds_is_named_in_its_namespace(hook: str, name: str) -> None:
    with pytest.raises(PluginError, match=r"plugin 'notes'.*notes\.<name>"):
        load(plugin("notes", **{hook: [CONTRIBUTIONS[hook](name)]}))


@pytest.mark.parametrize("hook", sorted(CONTRIBUTIONS))
def test_a_name_comes_once_in_each_kind(hook: str) -> None:
    twice = [CONTRIBUTIONS[hook]("notes.add"), CONTRIBUTIONS[hook]("notes.add")]
    with pytest.raises(PluginError, match=r"'notes\.add'.*twice"):
        load(plugin("notes", **{hook: twice}))


def test_job_kinds_and_handlers_share_their_names() -> None:
    with pytest.raises(PluginError, match=r"'notes\.audit'.*twice"):
        load(
            plugin(
                "notes", job_kinds=[JobKind("notes.audit", _run)], event_handlers=[EventHandler("notes.audit", _run)]
            )
        )


SCHEDULES: dict[str, dict[str, object]] = {
    "a wait that isn't a timedelta": {"retries": (5,)},
    "a negative wait": {"retries": (timedelta(minutes=1), -timedelta(seconds=1))},
    "waits that aren't a sequence": {"retries": timedelta(minutes=1)},
    "a negative jitter": {"jitter": -0.5},
    "a jitter that isn't a number": {"jitter": "a lot"},
    "an infinite jitter": {"jitter": math.inf},
    "a jitter that is a bool": {"jitter": True},
}


@pytest.mark.parametrize("hook", ["job_kinds", "event_handlers"])
@pytest.mark.parametrize("case", sorted(SCHEDULES))
def test_a_retry_schedule_is_waits_and_a_jitter(hook: str, case: str) -> None:
    """A bad schedule stops startup, instead of a job that can't settle at its first failed attempt."""
    make = JobKind if hook == "job_kinds" else EventHandler
    declared = make("notes.x", _run, **SCHEDULES[case])  # pyright: ignore[reportArgumentType]
    with pytest.raises(PluginError, match=r"plugin 'notes': the (retries|jitter) of 'notes\.x'"):
        load(plugin("notes", **{hook: [declared]}))


def test_a_retry_schedule_may_be_a_list_with_waits_of_zero() -> None:
    kind = JobKind("notes.x", _run, retries=[timedelta(0), timedelta(minutes=5)], jitter=1)  # pyright: ignore[reportArgumentType]
    assert load(plugin("notes", job_kinds=[kind])).names == ["notes"]


@pytest.mark.parametrize("most", [0, -1, 1.5, True, "2"])
def test_a_job_kinds_limit_is_a_whole_number_of_one_or_more(most: object) -> None:
    """None is no limit; 0 would leave its jobs waiting for ever."""
    kind = JobKind("notes.x", _run, max_running=most)  # pyright: ignore[reportArgumentType]
    with pytest.raises(PluginError, match=r"plugin 'notes': the max_running of 'notes\.x'"):
        load(plugin("notes", job_kinds=[kind]))


def test_a_job_kinds_limit_reaches_its_kind() -> None:
    found = load(plugin("notes", job_kinds=[JobKind("notes.x", _run, max_running=2), JobKind("notes.y", _run)]))
    assert (found.job_kinds["notes.x"].max_running, found.job_kinds["notes.y"].max_running) == (2, None)


HEARING: dict[str, dict[str, object]] = {
    "a kind that doesn't exist": {"events": ("bookings.created",)},
    "an action that doesn't exist": {"events": ("booking.flown",)},
    "a kind without an action": {"events": ("booking",)},
    "no pattern": {"events": ()},
    "a string, not a tuple": {"events": "booking.*"},
    "a pattern that isn't a string": {"events": (5,)},
    "include_private that isn't a bool": {"include_private": "yes"},
}


@pytest.mark.parametrize("case", sorted(HEARING))
def test_a_handler_hears_patterns_of_the_event_log(case: str) -> None:
    """M4 spec §4.2: patterns as webhooks take them, checked at startup against the core's event kinds."""
    handler = EventHandler("notes.hear", _run, **HEARING[case])  # pyright: ignore[reportArgumentType]
    with pytest.raises(PluginError, match=r"plugin 'notes': the (events|include_private) of 'notes\.hear'"):
        load(plugin("notes", event_handlers=[handler]))


def test_a_handler_takes_a_list_of_patterns() -> None:
    handler = EventHandler("notes.hear", _run, events=["booking.*", "workspace.created", "*"])  # pyright: ignore[reportArgumentType]
    assert load(plugin("notes", event_handlers=[handler])).names == ["notes"]


def test_a_permission_and_an_action_may_share_a_name() -> None:
    plugins = load(plugin("notes", permissions=[Permission("notes.add")], actions=[Action("notes.add", _decide)]))
    assert plugins.names == ["notes"]


def test_a_permission_names_presets() -> None:
    with pytest.raises(PluginError, match="members"):
        load(plugin("notes", permissions=[Permission("notes.add", presets=("members",))]))
    assert load(plugin("notes", permissions=[Permission("notes.add", presets=("member", "owner"))])).names == ["notes"]


@pytest.mark.parametrize(
    ("hook", "value"),
    [
        ("permissions", ["notes.add"]),
        ("actions", [Permission("notes.add")]),
        ("job_kinds", JobKind("notes.remind", _run)),
        ("api_routes", APIRouter()),
        ("migrations", "not/a/path"),
    ],
)
def test_hooks_return_declarations(hook: str, value: object) -> None:
    with pytest.raises(PluginError, match=f"plugin 'notes'.*{hook}"):
        load(plugin("notes", **{hook: value}))


def test_migrations_name_a_directory(tmp_path: Path) -> None:
    with pytest.raises(PluginError, match=r"plugin 'notes'.*directory"):
        load(plugin("notes", migrations=tmp_path / "missing"))
    assert load(plugin("notes", migrations=tmp_path)).migrations == {"notes": tmp_path}


def test_what_plugins_add_is_kept_in_name_order(tmp_path: Path) -> None:
    routes = PluginRoutes(router=APIRouter())
    plugins = load(
        plugin("zeta", permissions=[Permission("zeta.see")], job_kinds=[JobKind("zeta.tick", _run, retries=())]),
        plugin(
            "alpha",
            permissions=[Permission("alpha.see"), Permission("alpha.add", presets=("member",))],
            actions=[Action("alpha.add", _decide)],
            event_handlers=[EventHandler("alpha.audit", _run, events=("booking.*",))],
            api_routes=routes,
            migrations=tmp_path,
        ),
    )
    assert plugins.names == ["alpha", "zeta"]
    assert [(p, d.name) for p, d in plugins.permission_declarations] == [
        ("alpha", "alpha.see"),
        ("alpha", "alpha.add"),
        ("zeta", "zeta.see"),
    ]
    assert [(p, d.name) for p, d in plugins.action_declarations] == [("alpha", "alpha.add")]
    assert [(p, d.name) for p, d in plugins.job_kind_declarations] == [("zeta", "zeta.tick")]
    assert [(p, d.name, d.retries) for p, d in plugins.handler_declarations] == [
        ("alpha", "alpha.audit", EventHandler("x.y", _run).retries)
    ]
    assert plugins.routes == {"alpha": routes}
    assert plugins.migrations == {"alpha": tmp_path}


def test_a_handler_retries_on_the_webhooks_schedule_by_default() -> None:
    handler = EventHandler("notes.audit", _run)
    assert (handler.events, handler.include_private, handler.jitter) == (("*",), False, 0.1)
    assert handler.retries[0] == timedelta(seconds=5) and len(handler.retries) == 9


def test_each_hook_is_called_once() -> None:
    class Counting:
        OPEN_SCHEDULER_NAME = "counting"
        OPEN_SCHEDULER_REQUIRES = REQUIRES
        calls = 0

        @hookimpl
        def permissions(self) -> list[Permission]:
            type(self).calls += 1
            return [Permission("counting.see")]

    plugins = load(Counting())
    assert [d.name for _, d in plugins.permission_declarations] == ["counting.see"]
    assert [d.name for _, d in plugins.permission_declarations] == ["counting.see"]
    assert Counting.calls == 1


def test_the_cores_rule_checks_are_not_listed() -> None:
    assert (load().active, load().names) == ((), [])
