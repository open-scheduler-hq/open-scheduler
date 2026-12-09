"""The environment the commands read (M6 spec §3.2): the parsers `worker` and `serve` share, values as `.env` files and
Docker leave them, secrets that may come from a file (`X_FILE`), and the database URL every command opens.

Parsers raise `ValueError` with the form to write; readers of the environment raise `EnvError`, which names the
variable. Neither quotes a secret's content."""

import importlib
import math
import re
from collections.abc import Mapping
from datetime import timedelta
from pathlib import Path
from typing import Final, NamedTuple

__all__ = [
    "DATABASE_URL",
    "DATABASE_URL_DEFAULT",
    "EnvError",
    "Retention",
    "Timeout",
    "database_url",
    "duration",
    "flag",
    "items",
    "load_object",
    "locale",
    "retention",
    "secret",
    "value",
    "webhook_timeout",
]

DATABASE_URL: Final = "OPEN_SCHEDULER_DATABASE_URL"
DATABASE_URL_DEFAULT: Final = "OPEN_SCHEDULER_DATABASE_URL_DEFAULT"  # the image's own (M6 part B plan, decision 14)
_UNITS: Final = {"s": "seconds", "m": "minutes", "h": "hours", "d": "days"}
_TRUE: Final = frozenset({"1", "true", "yes", "on"})
_FALSE: Final = frozenset({"0", "false", "no", "off"})


class EnvError(ValueError):
    """An environment variable that can't be used: `name` is the variable, `problem` why."""

    def __init__(self, name: str, problem: str) -> None:
        super().__init__(f"{name}: {problem}")
        self.name = name
        self.problem = problem


# --- parsers ----------------------------------------------------------------------------------------------------------


def _forms(units: str, zero: bool) -> str:
    written = [f"<n>{unit}" for unit in units]
    listed = written[0] if len(written) == 1 else f"{', '.join(written[:-1])} or {written[-1]}"
    return f"{listed}, or 0" if zero else listed


def duration(text: str, *, units: str = "smhd", zero: bool = False) -> timedelta:
    """`<n>s`, `<n>m`, `<n>h` or `<n>d`, in the `units` allowed, more than 0; `0` (or `0s`, ...) too when `zero` is
    true."""
    if zero and text == "0":
        return timedelta(0)
    found = re.fullmatch(rf"([0-9]{{1,15}})([{re.escape(units)}])", text)
    example = {"s": "30s", "m": "15m", "h": "2h", "d": "90d"}[units[-1]]
    if found is None:
        raise ValueError(f"write {_forms(units, zero)}, such as {example}, not {text!r}")
    try:
        delta = timedelta(**{_UNITS[found[2]]: int(found[1])})
    except OverflowError:
        raise ValueError(f"{text!r} is too long: write {_forms(units, zero)}, such as {example}") from None
    if not delta and not zero:
        raise ValueError(f"write {_forms(units, zero)}, such as {example}, not {text!r}")
    return delta


_LOCALE_TAG: Final = re.compile(r"[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*")


def locale(text: str) -> str:
    """A language tag (`en`, `de`, `de-AT`): the language of the texts jobs write, such as a carry-over grant's note
    (M8 plan decision 14). Languages without the server's texts fall back to English."""
    if _LOCALE_TAG.fullmatch(text) is None or len(text) > 35:
        raise ValueError(f"write a language tag such as en, de or de-AT, not {text!r}")
    return text


def flag(text: str) -> bool:
    """`true` or `false`, also as 1/0, yes/no, on/off, in any case."""
    if text.lower() in _TRUE:
        return True
    if text.lower() in _FALSE:
        return False
    raise ValueError(f"write true or false, not {text!r}")


def items(text: str) -> list[str]:
    """The items of a comma-separated list: spaces around them and empty ones don't count."""
    return [item.strip() for item in text.split(",") if item.strip()]


def load_object(spec: str) -> object:
    """The object `MODULE:ATTRIBUTE` names, its ATTRIBUTE dotted or not, as in an entry point."""
    module, colon, attribute = spec.partition(":")
    if not (module and colon and attribute):
        raise ValueError(f"write MODULE:ATTRIBUTE, such as my_host.plugins:plugin, not {spec!r}")
    try:
        found: object = importlib.import_module(module)
        for name in attribute.split("."):
            found = getattr(found, name)
    except Exception as error:  # a missing module or attribute, or the module's own error: it can't be loaded
        raise ValueError(f"can't load {spec!r}: {error}") from None
    return found


class Retention(NamedTuple):
    text: str  # as written, for the report
    delta: timedelta


def retention(text: str) -> Retention:
    """`<n>s`, `<n>m`, `<n>h` or `<n>d`, at least an hour (M3 spec §5.4)."""
    found = re.fullmatch(r"([0-9]{1,15})([smhd])", text)
    if found is None:
        raise ValueError(f"invalid retention {text!r}: write <n>s, <n>m, <n>h or <n>d, e.g. 30d")
    try:
        delta = timedelta(**{_UNITS[found[2]]: int(found[1])})
    except OverflowError:
        raise ValueError(f"the retention {text!r} is too long") from None
    if delta < timedelta(hours=1):
        raise ValueError(f"the retention must be at least 1h, not {text!r}")
    return Retention(text, delta)


class Timeout(NamedTuple):
    text: str  # in seconds, for the report
    delta: timedelta


def webhook_timeout(text: str) -> Timeout:
    """Seconds, as `<n>`, `<n>s` or `<n>m`, more than 0 and at most a minute (M3 spec §7.5)."""
    found = re.fullmatch(r"([0-9]{1,9}(?:\.[0-9]{1,6})?)([sm]?)", text)
    if found is None:
        raise ValueError(f"invalid timeout {text!r}: write seconds, e.g. 15, or <n>s or <n>m")
    seconds = float(found[1]) * (60 if found[2] == "m" else 1)
    if not (math.isfinite(seconds) and 0 < seconds <= 60):
        raise ValueError(f"the timeout must be more than 0 and at most a minute, not {text!r}")
    return Timeout(f"{seconds:g}s", timedelta(seconds=seconds))


# --- the environment --------------------------------------------------------------------------------------------------


def value(environ: Mapping[str, str], name: str) -> str | None:
    """`name`'s value; None when it's unset or empty, as a `.env` file's `X=` leaves it. A value wrapped in quotes is
    an error: `docker run --env-file` keeps them, and a quoted URL or origin would never match."""
    found = environ.get(name)
    if not found:
        return None
    if len(found) >= 2 and found[0] == found[-1] and found[0] in "\"'":
        raise EnvError(name, "remove the quotes around the value: the environment keeps them as part of it")
    return found


def secret(environ: Mapping[str, str], name: str) -> str | None:
    """`name`'s value, or the content of the file `name_FILE` names (a Docker or Kubernetes secret), without its
    trailing newlines; giving both is an error. Errors name the variable and the file, never the content."""
    given = value(environ, name)
    path = value(environ, f"{name}_FILE")
    if path is None:
        return given
    if given is not None:
        raise EnvError(name, f"give {name} or {name}_FILE, not both")
    try:
        text = Path(path).read_text(encoding="utf-8")
    except IsADirectoryError:
        raise EnvError(f"{name}_FILE", f"{path!r} is a directory, not a file") from None
    except FileNotFoundError:
        raise EnvError(f"{name}_FILE", f"there is no file {path!r}") from None
    except PermissionError:
        raise EnvError(f"{name}_FILE", f"the file {path!r} can't be read: permission denied") from None
    except UnicodeDecodeError:
        raise EnvError(f"{name}_FILE", f"the file {path!r} isn't UTF-8 text") from None
    except OSError as error:
        raise EnvError(f"{name}_FILE", f"the file {path!r} can't be read: {error.strerror or 'an error'}") from None
    found = text.rstrip("\r\n")
    if not found:
        raise EnvError(f"{name}_FILE", f"the file {path!r} is empty")
    return found


def database_url(environ: Mapping[str, str]) -> str | None:
    """The database URL: `OPEN_SCHEDULER_DATABASE_URL` or its `_FILE`, else `OPEN_SCHEDULER_DATABASE_URL_DEFAULT`
    (which the image sets, so a deployment's `_FILE` doesn't collide with it); None when none is set."""
    return secret(environ, DATABASE_URL) or value(environ, DATABASE_URL_DEFAULT)
