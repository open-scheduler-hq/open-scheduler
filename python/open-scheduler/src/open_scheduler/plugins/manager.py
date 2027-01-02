"""Plugin discovery, identity and registration (spec §4.8; M4 spec §2).

Plugins come from three places, in this order: the built-in plugins (`builtin.BUILTIN_PLUGINS`), the installed ones
(the `open_scheduler.plugins` entry-point group) and the host's own (`extra`). Each has a name, `OPEN_SCHEDULER_NAME`,
that namespaces everything it adds.

- A switched-off plugin (`disabled`) is never imported if installed, and never made if built in.
- A host's plugin with a built-in plugin's name replaces that one.
- With the host's hooks at hand, each plugin may leave itself out (`unavailable`).

Every hook but `validate_booking` is called once, here, and what it returns is checked and kept. Anything wrong stops
startup with a `PluginError` that names the plugin.
"""

import hashlib
import json
import logging
import math
import re
import sys
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass
from datetime import timedelta
from importlib.metadata import EntryPoint, entry_points
from pathlib import Path
from types import ModuleType
from typing import TYPE_CHECKING, Any, Final, NoReturn, Protocol, TypeVar, cast

import pluggy
from packaging.specifiers import InvalidSpecifier, SpecifierSet
from packaging.version import Version
from pydantic import BaseModel

from .. import __version__
from ..engine.fields import Issue
from ..errors import SchedulerError
from ..hooks import AuthCheck, Hooks, Write
from ..permissions import PRESETS, RoleModel
from ..schemas import EVENT_ACTIONS, is_event_pattern
from ..templates import MAX_BYTES, check_document
from . import builtin, builtin_blocked, builtin_capacity, builtin_quotas, builtin_rules
from .declarations import (
    MAX_CHANNEL,
    MAX_CONTRIBUTION,
    MAX_PLUGIN_BODY_BYTES,
    NAME,
    RESERVED,
    THING,
    Action,
    CustomFieldType,
    EncryptedColumn,
    EventHandler,
    EventKind,
    JobKind,
    NoticeKind,
    NotificationChannel,
    Permission,
    PluginError,
    PluginRoutes,
    Product,
    PurgeContext,
    RuleKind,
    Schedule,
    Template,
    notice_text_key,
)
from .products import check_product
from .spec import PROJECT, BookingCheck, Finding, HookSpec

if TYPE_CHECKING:
    from sqlalchemy.orm import Session

    from ..service.jobs import Kind

__all__ = [
    "ENTRY_POINT_GROUP",
    "MAX_UI_MODULE",
    "ActiveHandler",
    "ActivePlugin",
    "IncompatiblePluginError",
    "Plugins",
    "UiModule",
]

ENTRY_POINT_GROUP = "open_scheduler.plugins"
NOTICES: Final = "notices"
"""The built-in plugin of the core's notice kinds (M7 spec §2.2), which alone names kinds `booking.*` and `series.*`."""
_CORE_JOB_KINDS: Final = frozenset({"notices.make"})
"""Job kinds of the core's that a plugin named `notices` could otherwise declare (`service.notices.CORE_JOB_KINDS`)."""
_CORE_NOTICE_KIND: Final = re.compile(r"(?:booking|series)\.[a-z][a-z0-9_]*")
NAME_ATTRIBUTE = "OPEN_SCHEDULER_NAME"
REQUIRES_ATTRIBUTE = "OPEN_SCHEDULER_REQUIRES"
VERSION_ATTRIBUTE = "OPEN_SCHEDULER_VERSION"

_PURGES = ("purge_user", "purge_tenant")
_log = logging.getLogger(__name__)

D = TypeVar(
    "D",
    JobKind,
    EventHandler,
    EventKind,
    Permission,
    Action,
    CustomFieldType,
    RuleKind,
    Template,
    NoticeKind,
    NotificationChannel,
    Schedule,
)

LOCALE: Final = re.compile(r"[a-z]{2,3}(-[a-z0-9]{1,8})*")
"""A locale as plugins' messages are keyed, lowercased: a language (`de`), then subtags (`de-at`)."""

MAX_MESSAGE: Final = 2000
"""The longest text of a plugin's message."""

MAX_UI_MODULE: Final = 1024 * 1024
"""The largest UI module a plugin may serve, in bytes (M7 spec §3.1)."""


class _Named(Protocol):
    @property
    def name(self) -> str: ...


class IncompatiblePluginError(PluginError):
    """A plugin doesn't declare, or doesn't support, the running core version."""


@dataclass(frozen=True)
class ActivePlugin:
    """A plugin that runs: its name, its version if known, whether it's one of the library's built-in plugins (an
    instance of one of their classes), and the plugin itself."""

    name: str
    version: str | None
    builtin: bool
    plugin: object


@dataclass(frozen=True)
class ActiveHandler:
    """An active plugin's event handler as writes queue its jobs (M4 spec §4.2): its name (also its job kind and its
    lane), its plugin, its patterns and whether private events reach it."""

    name: str
    plugin: str
    events: tuple[str, ...]
    include_private: bool


@dataclass(frozen=True)
class UiModule:
    """A plugin's UI module as read at startup (M7 spec §3.1): its bytes, and `digest`, the first 16 hex characters of
    their SHA-256, which tags it (`ETag`, `?v=`)."""

    content: bytes
    digest: str


@dataclass(frozen=True)
class _Found:
    name: str
    plugin: object
    version: str | None
    builtin: bool
    source: str  # where it came from, for messages


def _label(plugin: object) -> str:
    return getattr(plugin, "__name__", None) or type(plugin).__name__


def _check_compatible(plugin: object, name: str) -> None:
    requires = getattr(plugin, REQUIRES_ATTRIBUTE, None)
    if not isinstance(requires, str):
        raise IncompatiblePluginError(
            f"plugin {name!r} must declare {REQUIRES_ATTRIBUTE}, the core versions it supports (e.g. '>=0.2,<0.3')"
        )
    try:
        specifier = SpecifierSet(requires)
    except InvalidSpecifier as error:
        raise IncompatiblePluginError(f"plugin {name!r} has an invalid {REQUIRES_ATTRIBUTE}: {requires!r}") from error
    if not specifier.contains(Version(__version__), prereleases=True):
        raise IncompatiblePluginError(
            f"plugin {name!r} supports open-scheduler {requires}, but {__version__} is running; "
            "upgrade or remove the plugin"
        )


def _name(plugin: object, where: str) -> str:
    """The plugin's `OPEN_SCHEDULER_NAME`, checked (M4 spec §2.1); `where` names the plugin in messages."""
    name = getattr(plugin, NAME_ATTRIBUTE, None)
    if not isinstance(name, str) or NAME.fullmatch(name) is None:
        raise PluginError(
            f"plugin {where} must declare {NAME_ATTRIBUTE}, its name: a lowercase letter, then 1 to 31 lowercase "
            f"letters or digits, without underscores (it has {name!r})"
        )
    if name in RESERVED:
        raise PluginError(f"plugin {where} is named {name!r}, which is reserved for the core: choose another name")
    return name


def _own_version(plugin: object, name: str) -> str | None:
    version = getattr(plugin, VERSION_ATTRIBUTE, None)
    if version is not None and not isinstance(version, str):
        raise PluginError(f"plugin {name!r}: {VERSION_ATTRIBUTE} must be a string, not {version!r}")
    return version


def _check_name(plugin: str, what: str, name: object) -> None:
    """A contribution's name is `<plugin>.<thing>`, at most `MAX_CONTRIBUTION` characters (M4 spec §2.1)."""
    prefix = f"{plugin}."
    if (
        not isinstance(name, str)
        or not name.startswith(prefix)
        or THING.fullmatch(name[len(prefix) :]) is None
        or len(name) > MAX_CONTRIBUTION
    ):
        raise PluginError(
            f"plugin {plugin!r}: the {what} {name!r} must be named {plugin}.<name>: after the dot a lowercase letter, "
            f"then lowercase letters, digits or underscores, {MAX_CONTRIBUTION} characters at most in all"
        )


def _check_unique(declarations: Sequence[tuple[str, _Named]], what: str) -> None:
    seen: set[str] = set()
    for plugin, declaration in declarations:
        if declaration.name in seen:
            raise PluginError(f"plugin {plugin!r}: the {what} name {declaration.name!r} comes twice")
        seen.add(declaration.name)


_METHOD = re.compile(r"^[A-Z]+$")
_LIMITED_PATH = re.compile(r"^/[^{}\s]*$")


def _check_body_limits(plugin: str, routes: PluginRoutes) -> None:
    """`body_limits` names routes by an upper-case method and a path below the plugin's prefix, without parameters,
    each with 1 byte to `MAX_PLUGIN_BODY_BYTES` (M10 spec §3.13)."""
    for key, limit in routes.body_limits.items():
        method, path = key if isinstance(key, tuple) and len(key) == 2 else ("", "")  # pyright: ignore[reportUnnecessaryIsInstance]
        if not (_METHOD.match(method) and _LIMITED_PATH.match(path)):
            raise PluginError(
                f'plugin {plugin!r}: body_limits names {key!r}: give ("POST", "/path") without parameters'
            )
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= MAX_PLUGIN_BODY_BYTES:  # pyright: ignore[reportUnnecessaryIsInstance]
            raise PluginError(
                f"plugin {plugin!r}: body_limits gives {key!r} {limit!r} bytes, not 1 to {MAX_PLUGIN_BODY_BYTES}"
            )


def _check_callable(plugin: str, declaration: object, attribute: str, *, optional: bool = False) -> None:
    value = getattr(declaration, attribute)
    if (value is None and optional) or callable(value):
        return
    name = getattr(declaration, "name", "?")
    raise PluginError(f"plugin {plugin!r}: {attribute} of {name!r} must be a function, not {value!r}")


def _check_model(plugin: str, declaration: _Named, attribute: str, what: str, *, optional: bool = False) -> None:
    """The declaration's `attribute` is a Pydantic model (a subclass of `BaseModel`), or None if `optional`."""
    value = getattr(declaration, attribute)
    if (value is None and optional) or (isinstance(value, type) and issubclass(value, BaseModel)):
        return
    raise PluginError(
        f"plugin {plugin!r}: the {what} {declaration.name!r} needs a Pydantic model as {attribute}, not {value!r}"
    )


def _no_constant(name: str) -> NoReturn:
    raise ValueError(f"{name} isn't a JSON number")


def _described(issue: Issue) -> str:
    reason = issue.params.get("reason")
    where = ".".join(str(part) for part in issue.path)
    return f"{where}: {issue.code}" + (f" ({reason})" if reason else "")


def _checked_template(plugin: str, template: Template, field_types: Mapping[str, CustomFieldType]) -> dict[str, Any]:
    """A pack's template as a JSON copy (M4 spec §13.4): read from its file, at most `MAX_BYTES` of UTF-8 JSON, or
    copied from its document; then checked for its structure, refs and parameters, which may use the active plugins'
    field types."""
    where = f"plugin {plugin!r}: the template {template.name!r}"
    source = cast(object, template.document)  # a plugin's, checked: not always what the annotation says
    if isinstance(source, Path):
        if not source.is_file():
            raise PluginError(f"{where} names {source}, which isn't a file")
        with source.open("rb") as file:
            raw = file.read(MAX_BYTES + 1)
        if len(raw) > MAX_BYTES:
            raise PluginError(f"{where}: {source} is larger than {MAX_BYTES} bytes")
        try:
            document: object = json.loads(raw.decode("utf-8"), parse_constant=_no_constant)
        except ValueError as error:  # UnicodeDecodeError and JSONDecodeError are ValueErrors
            raise PluginError(f"{where}: {source} isn't UTF-8 JSON: {error}") from None
    elif isinstance(source, Mapping):
        try:
            document = json.loads(json.dumps(dict(cast(Mapping[str, object], source)), allow_nan=False))
        except (TypeError, ValueError) as error:
            raise PluginError(f"{where} holds a value JSON can't: {error}") from None
    else:
        raise PluginError(f"{where}: the document must be a Mapping or a Path, not {source!r}")
    issues = check_document(document, field_types=field_types)
    if issues:
        named = "; ".join(_described(issue) for issue in issues[:5])
        more = f"; and {len(issues) - 5} more" if len(issues) > 5 else ""
        raise PluginError(f"{where} isn't valid: {named}{more}")
    return cast(dict[str, Any], document)


def _checked_messages(plugin: str, value: object) -> dict[str, dict[str, str]]:
    """What a plugin's `messages()` returns, checked (M4 spec §9.2): locales (kept lowercased) to texts, each key in the
    plugin's namespace, each text a string of at most `MAX_MESSAGE` characters, and every key in English, the
    fallback."""
    if not isinstance(value, dict):
        raise PluginError(
            f"plugin {plugin!r}: messages() must return a dict of locales to dicts of texts, not {value!r}"
        )
    key_form = re.compile(rf"{re.escape(plugin)}(\.[a-z0-9_]+)+")
    checked: dict[str, dict[str, str]] = {}
    for locale, texts in cast(dict[object, object], value).items():
        if not isinstance(locale, str) or LOCALE.fullmatch(locale.lower()) is None:
            raise PluginError(
                f"plugin {plugin!r}: the locale {locale!r} isn't one: a language like 'en' or 'de', then subtags like "
                "'de-at'"
            )
        if locale.lower() in checked:
            raise PluginError(f"plugin {plugin!r}: the locale {locale!r} comes twice")
        if not isinstance(texts, dict):
            raise PluginError(f"plugin {plugin!r}: the messages in {locale!r} must be a dict of keys to texts")
        own: dict[str, str] = {}
        for key, text in cast(dict[object, object], texts).items():
            if not isinstance(key, str) or key_form.fullmatch(key) is None:
                raise PluginError(
                    f"plugin {plugin!r}: the message key {key!r} must start with {plugin}. and go on in lowercase "
                    "letters, digits, underscores and dots"
                )
            if not isinstance(text, str) or len(text) > MAX_MESSAGE:
                raise PluginError(
                    f"plugin {plugin!r}: the message {key!r} in {locale!r} must be a string of at most {MAX_MESSAGE} "
                    "characters"
                )
            own[key] = text
        checked[locale.lower()] = own
    english = checked.get("en", {})
    for locale, texts in checked.items():
        for key in texts:
            if key not in english:
                raise PluginError(
                    f"plugin {plugin!r}: the message {key!r} in {locale!r} has no English text: English is the "
                    "fallback, so every key needs one"
                )
    return checked


def _package_directory(plugin: object) -> Path | None:
    """The directory of the outermost regular package the plugin comes from (a module plugin's own, else that of the
    module defining its class), symlinks resolved: its top-level package, or below namespace packages (PEP 420, such
    as `acme` of `acme.shelf`) the first one with an `__init__.py`. None for a plugin in a top-level module or right
    in a namespace package."""
    if isinstance(plugin, ModuleType):
        module_name = plugin.__name__
    else:
        module_name = (plugin if isinstance(plugin, type) else type(plugin)).__module__
    parts = module_name.split(".")
    for end in range(1, len(parts) + 1):
        package = sys.modules.get(".".join(parts[:end]))
        if package is None or not hasattr(package, "__path__"):
            return None  # a module, not a package: nothing regular above it
        file = getattr(package, "__file__", None)
        if isinstance(file, str):
            return Path(file).resolve().parent
    return None


def _checked_ui_module(name: str, plugin: object, value: object) -> UiModule | None:
    """What a plugin's `ui_module()` returns, read and checked (M7 spec §3.1): None, or the Path of a `.js` or `.mjs`
    file of at most `MAX_UI_MODULE` bytes inside the plugin's package (`_package_directory`)."""
    if value is None:
        return None
    if not isinstance(value, Path):
        raise PluginError(
            f"plugin {name!r}: ui_module() must return the Path of a JavaScript file or None, not {value!r}"
        )
    package = _package_directory(plugin)
    if package is None:
        raise PluginError(
            f"plugin {name!r}: ui_module() needs the plugin to come from a regular package (one with an __init__.py), "
            "so that its module can be checked to be inside it; a top-level module, or one right in a namespace "
            "package, has none"
        )
    if not value.is_file():
        raise PluginError(f"plugin {name!r}: ui_module() names {value}, which isn't a file")
    resolved = value.resolve()
    if not resolved.is_relative_to(package):
        raise PluginError(f"plugin {name!r}: ui_module() names {value}, which is outside its package {package}")
    if resolved.suffix not in (".js", ".mjs"):
        raise PluginError(f"plugin {name!r}: ui_module() names {value}, which must be a .js or .mjs file")
    with resolved.open("rb") as file:
        content = file.read(MAX_UI_MODULE + 1)
    if len(content) > MAX_UI_MODULE:
        raise PluginError(f"plugin {name!r}: ui_module() names {value}, which is larger than 1 MiB")
    return UiModule(content, hashlib.sha256(content).hexdigest()[:16])


def _check_schedule(plugin: str, declaration: JobKind | EventHandler | NotificationChannel) -> None:
    """A job kind's or handler's retries are waits (timedeltas of zero or more), and its jitter a finite number of zero
    or more: a bad schedule would otherwise surface at the first failed attempt, as a job that can't settle."""
    retries = cast(object, declaration.retries)  # what an untyped plugin passed
    waits = list(cast(Sequence[object], retries)) if isinstance(retries, (tuple, list)) else None
    if waits is None or not all(isinstance(wait, timedelta) and wait >= timedelta(0) for wait in waits):
        raise PluginError(
            f"plugin {plugin!r}: the retries of {declaration.name!r} must be a tuple of timedeltas of zero or more, "
            f"not {retries!r}"
        )
    jitter = cast(object, declaration.jitter)
    if isinstance(jitter, bool) or not isinstance(jitter, (int, float)) or not math.isfinite(jitter) or jitter < 0:
        raise PluginError(
            f"plugin {plugin!r}: the jitter of {declaration.name!r} must be a number of zero or more, not {jitter!r}"
        )


def _check_max_running(plugin: str, declaration: JobKind) -> None:
    """A job kind's `max_running` is a whole number of one or more, or None: 0 would leave its jobs waiting for ever."""
    most = cast(object, declaration.max_running)  # what an untyped plugin passed
    if most is not None and (isinstance(most, bool) or not isinstance(most, int) or most < 1):
        raise PluginError(
            f"plugin {plugin!r}: the max_running of {declaration.name!r} must be a whole number of one or more, or "
            f"None for no limit, not {most!r}"
        )


def _check_events(
    plugin: str, declaration: EventHandler | NoticeKind, actions: Mapping[str, tuple[str, ...]] = EVENT_ACTIONS
) -> None:
    """A handler's or notice kind's events are one or more patterns of the event log, as webhooks take them, checked
    against the event kinds in `actions`, by default the core's (M4 spec §4.2)."""
    events = cast(object, declaration.events)  # what an untyped plugin passed
    patterns = list(cast(Sequence[object], events)) if isinstance(events, (tuple, list)) else None
    if not patterns or not all(isinstance(pattern, str) and is_event_pattern(pattern, actions) for pattern in patterns):
        raise PluginError(
            f"plugin {plugin!r}: the events of {declaration.name!r} must be a tuple of one or more patterns of the "
            f"event log (*, <kind>.* or <kind>.<action>, such as booking.approved), not {events!r}"
        )


def _check_notice_kind(plugin: str, notice_kind: NoticeKind) -> None:
    """A notice kind hears events of the log, makes its notices with a function, and says whether hosts should email
    it by default and which values its texts use beyond the common ones (M7 spec §2.2)."""
    _check_events(plugin, notice_kind)
    _check_callable(plugin, notice_kind, "make")
    email_default = cast(object, notice_kind.email_default)
    if not isinstance(email_default, bool):
        raise PluginError(
            f"plugin {plugin!r}: the email_default of {notice_kind.name!r} must be True or False, not {email_default!r}"
        )
    values = cast(object, notice_kind.values)
    names = list(cast(Sequence[object], values)) if isinstance(values, (tuple, list)) else None
    if names is None or not all(isinstance(name, str) and THING.fullmatch(name) for name in names):
        raise PluginError(
            f"plugin {plugin!r}: the values of {notice_kind.name!r} must be a tuple of names (a lowercase letter, then "
            f"lowercase letters, digits or underscores), not {values!r}"
        )
    for key in ("user_values", "date_values"):
        special = cast(object, getattr(notice_kind, key))
        if not isinstance(special, (tuple, list)) or not set(cast(Sequence[object], special)) <= set(names):
            raise PluginError(
                f"plugin {plugin!r}: the {key} of {notice_kind.name!r} must be a tuple of names in its values, "
                f"not {special!r}"
            )


def _check_hearing(plugin: str, handler: EventHandler, actions: Mapping[str, tuple[str, ...]]) -> None:
    """A handler's events are patterns of the event log, the active plugins' kinds included (`_check_events`); its
    include_private is True or False."""
    _check_events(plugin, handler, actions)
    include_private = cast(object, handler.include_private)
    if not isinstance(include_private, bool):
        raise PluginError(
            f"plugin {plugin!r}: the include_private of {handler.name!r} must be True or False, not {include_private!r}"
        )


# What `load_installed` couldn't import, with its error. A second import could meet what the first left behind (a table
# defined twice, say), and its error would hide the real one.
_failed: dict[EntryPoint, Exception] = {}


def load_installed(disabled: Sequence[str] = ()) -> None:
    """Import the installed plugins that aren't in `disabled`, for a command that hasn't begun: `Plugins` then has them
    at once. One that can't be imported is left to it, to say so: it raises the error met here."""
    _failed.clear()
    for entry_point in entry_points(group=ENTRY_POINT_GROUP):
        if entry_point.name not in disabled:
            try:
                entry_point.load()
            except Exception as error:
                _failed[entry_point] = error


class Plugins:
    """The core's rule checks, and the active plugins with what each adds (M4 spec §2)."""

    def __init__(
        self,
        extra: Sequence[object] = (),
        *,
        load_entry_points: bool = True,
        disabled: Collection[str] = (),
        hooks: Hooks | None = None,
    ) -> None:
        """`extra`: the host's plugins; `load_entry_points=False` skips the installed ones; `disabled`: names of plugins
        to switch off, of any source; `hooks`: the host's, which plugins may decline (`unavailable`). Without hooks
        (scripts, the command line), every plugin runs. Raises `PluginError` when a plugin can't run."""
        switched_off = frozenset(disabled)
        self._manager = pluggy.PluginManager(PROJECT)
        self._manager.add_hookspecs(HookSpec)
        # The core's rule checks run first (`tryfirst`): capacity, type rules, blocked periods, quotas, then plugins'.
        self._register_check(builtin_quotas, "open_scheduler.quotas")
        self._register_check(builtin_blocked, "open_scheduler.blocked_periods")
        self._rules = builtin_rules.TypeRulesCheck()  # this manager's: the kinds below are
        self._register_check(self._rules, "open_scheduler.rules")
        self._register_check(builtin_capacity, "open_scheduler.capacity")

        found = self._find(extra, load_entry_points, switched_off)
        by_name: dict[str, _Found] = {}
        for item in found:
            other = by_name.get(item.name)
            if other is not None:
                raise PluginError(f"two plugins are named {item.name!r}: {other.source} and {item.source}")
            by_name[item.name] = item
        for item in found:
            _check_compatible(item.plugin, item.name)
            self._manager.register(item.plugin, name=item.name)
        self._manager.check_pending()  # an implementation of an unknown hook is a bug, not a no-op
        if hooks is not None:
            self._leave_out_unavailable(by_name, hooks)
        self.active: tuple[ActivePlugin, ...] = tuple(
            ActivePlugin(item.name, item.version, item.builtin, item.plugin)
            for item in sorted(by_name.values(), key=lambda item: item.name)
        )
        self._collect()
        self._rules.kinds = self.rule_kinds
        from ..storage.model_checks import check_models  # storage loads models: not while this package loads

        check_models(self.names)

    # --- loading --------------------------------------------------------------------------------------------------

    def _register_check(self, plugin: object, name: str) -> None:
        _check_compatible(plugin, name)
        self._manager.register(plugin, name=name)

    def _find(self, extra: Sequence[object], load_entry_points: bool, switched_off: frozenset[str]) -> list[_Found]:
        given = [(_name(plugin, repr(_label(plugin))), plugin) for plugin in extra]
        replaced = {name for name, _ in given}
        installed = list(entry_points(group=ENTRY_POINT_GROUP))
        found: list[_Found] = []
        known = set(replaced) | {entry_point.name for entry_point in installed}
        self._purging_off: dict[str, set[str]] = {hook: set() for hook in _PURGES}  # switched off, though they purge
        for cls in builtin.BUILTIN_PLUGINS:
            name = _name(cls, repr(cls.__name__))
            known.add(name)
            if name in switched_off and name not in replaced:
                self._purging_off_add(name, cls)
            if name not in switched_off and name not in replaced:
                found.append(_Found(name, cls(), __version__, True, f"the built-in plugin {name!r}"))
        for name in sorted(switched_off - known):  # a typo (`icss`) would leave the plugin it meant on
            _log.warning(
                "--disable / disabled_plugins names %r, but no plugin has that name: nothing is switched off by it",
                name,
            )
        if load_entry_points:
            for entry_point in installed:
                if entry_point.name in switched_off:
                    continue  # never imported, so a broken one can't stop startup
                if (error := _failed.get(entry_point)) is not None:
                    raise error
                plugin = entry_point.load()
                name = _name(plugin, f"{_label(plugin)!r} (entry point {entry_point.name!r})")
                if name != entry_point.name:
                    raise PluginError(
                        f"the entry point {entry_point.name!r} loads a plugin named {name!r}: an installed plugin's "
                        "entry point has the plugin's name"
                    )
                distribution = getattr(entry_point, "dist", None)
                version = _own_version(plugin, name) or getattr(distribution, "version", None)
                found.append(_Found(name, plugin, version, False, f"the entry point {entry_point.name!r}"))
        for name, plugin in given:
            if name in switched_off:
                self._purging_off_add(name, plugin)
                continue
            is_builtin = type(plugin) in builtin.BUILTIN_PLUGINS  # the built-in's own class, not a subclass of it
            version = _own_version(plugin, name) or (__version__ if is_builtin else None)
            found.append(_Found(name, plugin, version, is_builtin, f"the plugin {_label(plugin)!r} given in code"))
        return found

    def _purging_off_add(self, name: str, plugin: object) -> None:
        for hook in _PURGES:
            if hasattr(plugin, hook):
                self._purging_off[hook].add(name)

    def _leave_out_unavailable(self, by_name: dict[str, _Found], hooks: Hooks) -> None:
        for impl in self._caller("unavailable").get_hookimpls():
            name = impl.plugin_name
            if name not in by_name:
                continue
            arguments = {"hooks": hooks}
            reason = impl.function(*[arguments[name] for name in impl.argnames])
            if reason is None:
                continue
            if not isinstance(reason, str) or not reason:
                raise PluginError(
                    f"plugin {name!r}: unavailable() must return the reason it can't run (a string) or None, "
                    f"not {reason!r}"
                )
            _log.warning("plugin %r is left out: %s", name, reason)
            self._manager.unregister(name=name)
            del by_name[name]

    # --- what plugins add -----------------------------------------------------------------------------------------

    def _caller(self, hook: str) -> pluggy.HookCaller:
        return cast(pluggy.HookCaller, getattr(self._manager.hook, hook))

    def _results(self, hook: str) -> list[tuple[str, object]]:
        """What each active plugin's implementation of `hook` returns, in name order: each is called once."""
        active = {plugin.name for plugin in self.active}
        impls = sorted(self._caller(hook).get_hookimpls(), key=lambda impl: impl.plugin_name)
        return [(impl.plugin_name, impl.function()) for impl in impls if impl.plugin_name in active]

    def _declared(self, hook: str, kind: type[D], what: str, *, core_names: bool = False) -> list[tuple[str, D]]:
        """Each active plugin's `hook` results, checked as a list of `kind`, each named `<plugin>.<thing>`; with
        `core_names`, the built-in `notices` plugin may name its own as the core's events are named (M7 spec §2.2)."""
        builtin_notices = any(p.name == NOTICES and p.builtin for p in self.active)
        declared: list[tuple[str, D]] = []
        for plugin, value in self._results(hook):
            items = cast(list[object], value) if isinstance(value, (list, tuple)) else None
            if items is None or not all(isinstance(item, kind) for item in items):
                raise PluginError(f"plugin {plugin!r}: {hook}() must return a list of {kind.__name__}, not {value!r}")
            for item in cast(list[D], items):
                named_as_core = _CORE_NOTICE_KIND.fullmatch(str(cast(object, item.name))) is not None
                if not (core_names and builtin_notices and plugin == NOTICES and named_as_core):
                    _check_name(plugin, what, item.name)
                declared.append((plugin, item))
        return declared

    def _schedules(self) -> dict[str, Schedule]:
        """Each schedule checked: its name, its `every`, its kind (one the same plugin declares), its `tenants`."""
        from ..service.schedules import check_every  # the service package imports this one

        declared = self._declared("schedules", Schedule, "periodic schedule")
        _check_unique(declared, "periodic schedule")
        own = {(plugin, kind.name) for plugin, kind in self.job_kind_declarations}
        for plugin, schedule in declared:
            try:
                check_every(schedule.every)
            except ValueError as error:
                raise PluginError(
                    f"plugin {plugin!r}: the periodic schedule {schedule.name!r}'s every: {error}"
                ) from None
            if (plugin, schedule.job_kind) not in own:
                raise PluginError(
                    f"plugin {plugin!r}: the periodic schedule {schedule.name!r} names the job kind "
                    f"{schedule.job_kind!r}, which the plugin doesn't declare"
                )
            _check_callable(plugin, schedule, "tenants", optional=True)
        return {schedule.name: schedule for _, schedule in declared}

    def _collect(self) -> None:
        self.routes: dict[str, PluginRoutes] = {}
        for plugin, value in self._results("api_routes"):
            if value is None:
                continue
            if not isinstance(value, PluginRoutes):
                raise PluginError(f"plugin {plugin!r}: api_routes() must return PluginRoutes or None, not {value!r}")
            _check_body_limits(plugin, value)
            self.routes[plugin] = value

        self.event_kind_declarations: tuple[tuple[str, EventKind], ...] = tuple(
            self._declared("event_kinds", EventKind, "event kind")
        )
        _check_unique(self.event_kind_declarations, "event kind")
        for plugin, event_kind in self.event_kind_declarations:
            _check_callable(plugin, event_kind, "sees")
        self.event_kinds: dict[str, EventKind] = {k.name: k for _, k in self.event_kind_declarations}
        """The active plugins' event kinds, by name (M12 spec §4.7). A plugin's event of any other kind shows to
        nobody."""
        added: dict[str, tuple[str, ...]] = {}
        for plugin, event_kind in self.event_kind_declarations:
            added[plugin] = (*added.get(plugin, ()), event_kind.name.partition(".")[2])
        self.event_actions: dict[str, tuple[str, ...]] = {**EVENT_ACTIONS, **added}
        """The log's kinds, each with its actions: the core's (`EVENT_ACTIONS`), then each plugin's event kinds under
        its name, which is no core kind (`RESERVED`). What the patterns of webhooks and handlers can name."""

        self.job_kind_declarations: tuple[tuple[str, JobKind], ...] = tuple(
            self._declared("job_kinds", JobKind, "job kind")
        )
        self.handler_declarations: tuple[tuple[str, EventHandler], ...] = tuple(
            self._declared("event_handlers", EventHandler, "event handler")
        )
        for plugin, job_kind in self.job_kind_declarations:
            _check_callable(plugin, job_kind, "run")
            _check_callable(plugin, job_kind, "lane", optional=True)
            _check_schedule(plugin, job_kind)
            _check_max_running(plugin, job_kind)
        for plugin, handler in self.handler_declarations:
            _check_callable(plugin, handler, "run")
            _check_schedule(plugin, handler)
            _check_hearing(plugin, handler, self.event_actions)
        _check_unique([*self.job_kind_declarations, *self.handler_declarations], "job kind or event handler")
        for plugin, declared in [*self.job_kind_declarations, *self.handler_declarations]:
            if declared.name in _CORE_JOB_KINDS:
                raise PluginError(f"plugin {plugin!r}: the job kind {declared.name!r} is the core's (M7 spec §2.6)")
        from ..service.plugin_jobs import handler_kinds_of, kinds_of  # the service package imports this one

        self.job_kinds: dict[str, Kind] = {
            **kinds_of(self.job_kind_declarations),
            **handler_kinds_of(self.handler_declarations),
        }
        self.schedules: dict[str, Schedule] = self._schedules()
        """The plugins' periodic schedules, by name (M8 spec §4.1)."""
        """The plugins' job kinds as the worker runs them, by name (M4 spec §4.1), with one per event handler, which
        runs it for one event (§4.2)."""
        self.handler_names: frozenset[str] = frozenset(handler.name for _, handler in self.handler_declarations)
        self.handlers: tuple[ActiveHandler, ...] = tuple(
            ActiveHandler(handler.name, plugin, tuple(handler.events), handler.include_private)
            for plugin, handler in self.handler_declarations
        )
        """The event handlers, as the writes that append events queue their jobs (M4 spec §4.2)."""

        self.permission_declarations: tuple[tuple[str, Permission], ...] = tuple(
            self._declared("permissions", Permission, "permission")
        )
        _check_unique(self.permission_declarations, "permission")
        for plugin, permission in self.permission_declarations:
            for preset in permission.presets:
                if preset not in PRESETS:
                    raise PluginError(
                        f"plugin {plugin!r}: the permission {permission.name!r} names the preset {preset!r}, which "
                        f"doesn't exist: the presets are {', '.join(PRESETS)}"
                    )
        self.role_model: RoleModel = RoleModel.with_plugins(self.permission_declarations)
        """The permissions roles can hold, the core's and the active plugins', with the presets (M4 spec §5.1)."""

        self.action_declarations: tuple[tuple[str, Action], ...] = tuple(self._declared("actions", Action, "action"))
        _check_unique(self.action_declarations, "action")
        for plugin, action in self.action_declarations:
            _check_callable(plugin, action, "decide")
        self.actions: dict[str, Action] = {action.name: action for _, action in self.action_declarations}

        self.field_type_declarations: tuple[tuple[str, CustomFieldType], ...] = tuple(
            self._declared("field_types", CustomFieldType, "field type")
        )
        _check_unique(self.field_type_declarations, "field type")
        for plugin, field_type in self.field_type_declarations:
            _check_callable(plugin, field_type, "check")
            _check_model(plugin, field_type, "settings", "field type", optional=True)
        self.field_types: dict[str, CustomFieldType] = {t.name: t for _, t in self.field_type_declarations}
        """The active plugins' field types, by name (M4 spec §7)."""

        self.template_declarations: tuple[tuple[str, Template], ...] = tuple(
            self._declared("templates", Template, "template")
        )
        _check_unique(self.template_declarations, "template")
        self.templates: dict[str, dict[str, Any]] = {
            template.name: _checked_template(plugin, template, self.field_types)
            for plugin, template in self.template_declarations
        }
        """The packs' templates, by name, each a checked JSON copy of its document (M4 spec §13.4); their parameters
        may use the field types above."""

        self.rule_kind_declarations: tuple[tuple[str, RuleKind], ...] = tuple(
            self._declared("rule_kinds", RuleKind, "rule kind")
        )
        _check_unique(self.rule_kind_declarations, "rule kind")
        for plugin, rule_kind in self.rule_kind_declarations:
            _check_callable(plugin, rule_kind, "check")
            _check_callable(plugin, rule_kind, "refused_resources", optional=True)
            _check_model(plugin, rule_kind, "params", "rule kind")
        self.rule_kinds: dict[str, RuleKind] = {k.name: k for _, k in self.rule_kind_declarations}
        """The active plugins' rule kinds, by name (M4 spec §8)."""

        self.notice_kind_declarations: tuple[tuple[str, NoticeKind], ...] = tuple(
            self._declared("notice_kinds", NoticeKind, "notice kind", core_names=True)
        )
        _check_unique(self.notice_kind_declarations, "notice kind")
        for plugin, notice_kind in self.notice_kind_declarations:
            _check_notice_kind(plugin, notice_kind)
        self.notice_kinds: dict[str, NoticeKind] = {k.name: k for _, k in self.notice_kind_declarations}
        """The active plugins' notice kinds, by name (M7 spec §2.2)."""
        self.notice_kind_plugins: dict[str, str] = {k.name: plugin for plugin, k in self.notice_kind_declarations}
        """Each notice kind's plugin, whose `messages()` hold its texts."""

        self.channel_declarations: tuple[tuple[str, NotificationChannel], ...] = tuple(
            self._declared("notification_channels", NotificationChannel, "notification channel")
        )
        _check_unique(self.channel_declarations, "notification channel")
        for plugin, channel in self.channel_declarations:
            if len(channel.name) > MAX_CHANNEL:
                raise PluginError(
                    f"plugin {plugin!r}: the notification channel {channel.name!r} is longer than {MAX_CHANNEL} "
                    "characters (its deliveries' job kind is notices.<channel>, 64 characters at most)"
                )
            _check_callable(plugin, channel, "deliver")
            _check_schedule(plugin, channel)
        self.channels: dict[str, NotificationChannel] = {c.name: c for _, c in self.channel_declarations}

        sealed: list[EncryptedColumn] = []
        for plugin, value in self._results("sealed_columns"):
            items = cast(list[object], value) if isinstance(value, (list, tuple)) else None
            if items is None or not all(isinstance(item, EncryptedColumn) for item in items):
                raise PluginError(
                    f"plugin {plugin!r}: sealed_columns() must return a list of EncryptedColumn, not {value!r}"
                )
            for item in cast(list[EncryptedColumn], items):
                if not item.table.startswith(f"osp_{plugin}_"):
                    raise PluginError(
                        f"plugin {plugin!r}: the sealed column {item.table}.{item.column} isn't in one of its own "
                        f"tables, which start with osp_{plugin}_"
                    )
                sealed.append(item)
        self.sealed_columns: tuple[EncryptedColumn, ...] = tuple(sealed)
        """The active plugins' sealed columns (M9 spec §2.5), which `rotate-secrets` re-seals."""
        """The active plugins' notification channels, by name (M7 spec §2.6); the inbox is core's, not here."""

        self.messages: dict[str, dict[str, dict[str, str]]] = {
            plugin: _checked_messages(plugin, value) for plugin, value in self._results("messages")
        }
        """Each active plugin's texts that has any: plugin → locale (lowercased) → key → ICU text (M4 spec §9.2)."""
        for kind, plugin in self.notice_kind_plugins.items():
            from ..notices.texts import check_texts  # the notices package imports this one

            wrong = check_texts(
                plugin,
                kind,
                notice_text_key(plugin, kind),
                self.messages.get(plugin, {}),
                self.notice_kinds[kind].values,
            )
            if wrong is not None:
                raise PluginError(f"plugin {plugin!r}: {wrong} (M7 spec §2.6)")

        self.migrations: dict[str, Path] = {}
        for plugin, value in self._results("migrations"):
            if not isinstance(value, Path):
                raise PluginError(
                    f"plugin {plugin!r}: migrations() must return the Path of its revisions' directory, not {value!r}"
                )
            if not value.is_dir():
                raise PluginError(f"plugin {plugin!r}: migrations() names {value}, which isn't a directory")
            self.migrations[plugin] = value

        objects = {active.name: active.plugin for active in self.active}
        self.ui_modules: dict[str, UiModule] = {}
        """Each active plugin's UI module that has one, read once here (M7 spec §3.1)."""
        for plugin, value in self._results("ui_module"):
            module = _checked_ui_module(plugin, objects[plugin], value)
            if module is not None:
                self.ui_modules[plugin] = module

        self._collect_products()

        active = {plugin.name for plugin in self.active}
        self.widening: bool = any(impl.plugin_name in active for impl in self._caller("widen").get_hookimpls())
        self.protecting: bool = any(impl.plugin_name in active for impl in self._caller("protect").get_hookimpls())
        """Whether an active plugin implements `widen` (M10 spec §3.2)."""
        self._odd_widen: set[str] = set()  # plugins already logged for an answer other than a bool or None

    def _collect_products(self) -> None:
        """The plugins' products (M10 spec §2.1), each checked against the templates, the role model, the plugin's
        messages and UI module; a notice kind no active plugin declares is left out of its texts, with a warning."""
        from ..notices.texts import check_texts  # the notices package imports this one

        self.products: dict[str, Product] = {}
        """The active plugins' products, by id, in the order people see: plugins by name, each as it lists them."""
        self.product_plugins: dict[str, str] = {}
        """Each product's plugin, whose messages hold its texts."""
        self.product_notice_texts: dict[str, dict[str, str]] = {}
        """Per product, the notice kinds it has texts for that an active plugin declares, each with its message key."""
        for plugin, value in self._results("products"):
            items = cast(list[object], value) if isinstance(value, (list, tuple)) else None
            if items is None or not all(isinstance(item, Product) for item in items):
                raise PluginError(f"plugin {plugin!r}: products() must return a list of Product, not {value!r}")
            for product in cast(list[Product], items):
                _check_name(plugin, "product", product.id)
                if product.id in self.products:
                    raise PluginError(f"plugin {plugin!r}: the product {product.id!r} comes twice")
                messages = self.messages.get(plugin, {})
                check_product(
                    plugin,
                    product,
                    templates=self.templates,
                    role_model=self.role_model,
                    messages=messages.get("en", {}),
                    has_ui_module=plugin in self.ui_modules,
                )
                texts: dict[str, str] = {}
                for kind, key in product.notice_texts.items():
                    if kind not in self.notice_kinds:
                        _log.warning(
                            "plugin %r: product %r has texts for the notice kind %r, which no active plugin declares",
                            plugin,
                            product.id,
                            kind,
                        )
                        continue
                    wrong = check_texts(plugin, kind, key, messages, self.notice_kinds[kind].values)
                    if wrong is not None:
                        raise PluginError(
                            f"plugin {plugin!r}: product {product.id!r}: notice_texts.{kind}: {wrong} (M10 spec §3.12)"
                        )
                    texts[kind] = key
                self.products[product.id] = product
                self.product_plugins[product.id] = plugin
                self.product_notice_texts[product.id] = texts if texts else {}
        self.product_notice_texts = {k: v for k, v in self.product_notice_texts.items() if v}

    def protect(self, action: str, write: Write, read: "Session") -> None:
        """Ask every active plugin's guard about a targeted write (the `protect` hook), in name order; the first that
        refuses raises its `SchedulerError`. A guard that raises anything else fails closed: logged, and a 500."""
        if not self.protecting:
            return
        active = {plugin.name for plugin in self.active}
        given: dict[str, object] = {"action": action, "write": write, "read": read}
        with read.no_autoflush:
            for impl in sorted(self._caller("protect").get_hookimpls(), key=lambda impl: impl.plugin_name):
                if impl.plugin_name not in active:
                    continue
                try:
                    impl.function(**{name: given[name] for name in impl.argnames})
                except SchedulerError:
                    raise
                except Exception as error:
                    _log.exception("plugin %r: protect() raised on %s; the write is refused", impl.plugin_name, action)
                    raise SchedulerError("A plugin couldn't check this change.") from error

    def widen(self, check: AuthCheck, read: "Session") -> bool:
        """Whether an active plugin widens `check` (M10 spec §3.2): asked in name order; the first `True` allows. A
        plugin that raises, or answers anything but a bool or None, counts as no, and is logged."""
        active = {plugin.name for plugin in self.active}
        given: dict[str, object] = {"check": check, "held": check.permissions, "read": read}
        with read.no_autoflush:
            for impl in sorted(self._caller("widen").get_hookimpls(), key=lambda impl: impl.plugin_name):
                if impl.plugin_name not in active:
                    continue
                try:
                    answer = impl.function(**{name: given[name] for name in impl.argnames})
                except Exception:
                    _log.exception("plugin %r: widen() raised on %s; it counts as no", impl.plugin_name, check.action)
                    continue
                if answer is True:
                    return True
                if answer is not None and answer is not False and impl.plugin_name not in self._odd_widen:
                    self._odd_widen.add(impl.plugin_name)
                    _log.warning("plugin %r: widen() must answer True, False or None, not %r", impl.plugin_name, answer)
        return False

    # --- reading ----------------------------------------------------------------------------------------------------

    @property
    def purge_skipped(self) -> list[str]:
        """The plugins that implement `purge_user` but don't run, by name: switched off (`disabled`), or left out
        (`unavailable`). A purge leaves what they keep, such as `ics`'s feeds. An installed plugin that is switched off
        is never imported, so it isn't known here."""
        return self._skipped("purge_user")

    @property
    def purge_tenant_skipped(self) -> list[str]:
        """As `purge_skipped`, for `purge_tenant` (M10 spec §3.14): a deleted tenant's rows they keep stay."""
        return self._skipped("purge_tenant")

    def _skipped(self, hook: str) -> list[str]:
        active = {plugin.name for plugin in self.active}
        left_out = {impl.plugin_name for impl in self._caller(hook).get_hookimpls()} - active
        return sorted(self._purging_off[hook] | left_out)

    def body_limits(self) -> list[tuple[str, str, str, int]]:
        """The active plugins' own body limits (M10 spec §3.13): `(plugin, method, path, bytes)`."""
        return [
            (plugin, method, path, limit)
            for plugin, routes in sorted(self.routes.items())
            for (method, path), limit in routes.body_limits.items()
        ]

    def purge_user(self, context: PurgeContext, user_id: str) -> dict[str, int]:
        """Each active plugin's `purge_user`, in name order, inside the purge's write (M7 spec §3.6): how many rows each
        removed. An error propagates, so the purge rolls back."""
        return self._purge("purge_user", {"context": context, "user_id": user_id})

    def purge_tenant(self, context: PurgeContext, tenant_id: str) -> dict[str, int]:
        """Each active plugin's `purge_tenant`, in name order, inside the delete's write (M10 spec §3.14): how many
        rows each removed. An error propagates, so the delete rolls back."""
        return self._purge("purge_tenant", {"context": context, "tenant_id": tenant_id})

    def _purge(self, hook: str, given: dict[str, object]) -> dict[str, int]:
        active = {plugin.name for plugin in self.active}
        impls = sorted(self._caller(hook).get_hookimpls(), key=lambda impl: impl.plugin_name)
        counts: dict[str, int] = {}
        for impl in impls:
            if impl.plugin_name not in active:
                continue
            value = impl.function(**{name: given[name] for name in impl.argnames})  # a subset, as pluggy allows
            if value is None:
                value = 0
            if isinstance(value, bool) or not isinstance(value, int) or value < 0:
                raise PluginError(f"plugin {impl.plugin_name!r}: {hook}() must return a count or None, not {value!r}")
            counts[impl.plugin_name] = value
        return counts

    @property
    def names(self) -> list[str]:
        """The active plugins' names, in order."""
        return [plugin.name for plugin in self.active]

    def validate_booking(self, check: BookingCheck) -> list[Finding]:
        """Every plugin's findings: the built-in capacity check's, then the booking-type rules', the blocked
        periods', the quotas', and the other plugins'."""
        results = cast(list[list[Finding]], self._manager.hook.validate_booking(check=check))
        return [finding for result in results for finding in result]
