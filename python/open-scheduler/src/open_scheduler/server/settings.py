"""The engine's settings (M6 spec §3.2): every setting is an environment variable, read and checked at once, so the
engine refuses to start with every problem listed. No uvicorn needed.

    read_settings(os.environ).settings   # EngineSettings, or SettingsError with .problems

A mistyped name must not turn a check off: an unknown `OPEN_SCHEDULER_JWT_*` name, or one within two letters of an
engine setting's, is a problem; any other unknown `OPEN_SCHEDULER_*` name is a warning (plugins read their own). The
variables Kubernetes adds for a Service named `open-scheduler…` are skipped. Messages name variables, never quote a
secret, and `describe` gives what `--check` prints, with the secrets masked."""

import base64
import hashlib
import ipaddress
import json
import re
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import timedelta
from types import MappingProxyType
from typing import Any, Final, NamedTuple, TypeVar, cast
from urllib.parse import parse_qsl, urlsplit

from ..env import EnvError, Retention, Timeout, database_url, duration, flag, items, retention, secret, value
from ..env import locale as parse_locale
from ..env import webhook_timeout as parse_webhook_timeout
from ..file_settings import FILE_NAMES, FILE_SECRETS, FileSettings, describe_files, read_files
from ..identity.settings import JwtSettings
from ..secrets import key_from_text

__all__ = ["PREFIX", "EngineSettings", "SettingsError", "SettingsRead", "describe", "read_settings"]

PREFIX: Final = "OPEN_SCHEDULER_"
_JWT: Final = PREFIX + "JWT_"
_LOG_LEVELS: Final = ("debug", "info", "warning", "error")
_MIN_BODY: Final = 1024
_KEY_VARIABLES: Final = ("JWT_JWKS_URL", "JWT_PUBLIC_KEYS", "JWT_SECRET")

# The engine's settings, without the prefix (spec §3.2, amended with the part B plan). Secrets may also come from
# `<name>_FILE`.
_SECRETS: Final = ("DATABASE_URL", "JWT_PUBLIC_KEYS", "JWT_SECRET", "SECRET_KEY", "SECRET_KEY_OLD", *FILE_SECRETS)
_NAMES: Final = (
    *FILE_NAMES,
    "DATABASE_URL",
    "DATABASE_URL_DEFAULT",
    "HOST",
    "PORT",
    "PUBLIC_URL",
    "ROOT_PATH",
    "FORWARDED_ALLOW_IPS",
    "MIGRATE",
    "RUN_JOBS",
    "SCHEDULES",
    "LOCALE",
    "CORS_ORIGINS",
    "CORS_HEADERS",
    "MAX_BODY_BYTES",
    "SERVE_OPENAPI",
    "LOG_LEVEL",
    "ACCESS_LOG",
    "PLUGINS",
    "DISABLED_PLUGINS",
    "EVENT_RETENTION",
    "NOTICE_RETENTION",
    "WEBHOOK_TIMEOUT",
    "WEBHOOKS_ALLOW_PRIVATE_NETWORKS",
    "STREAM_MAX_AGE",
    "JWT_ISSUER",
    "JWT_AUDIENCE",
    "JWT_ANY_AUDIENCE",
    "JWT_REQUIRED_CLAIMS",
    "JWT_JWKS_URL",
    "JWT_JWKS_ALLOW_HTTP",
    "JWT_PUBLIC_KEYS",
    "JWT_SECRET",
    "JWT_ALGORITHMS",
    "JWT_LEEWAY",
    "JWT_USER_CLAIM",
    "JWT_NAME_CLAIMS",
    "JWT_GROUPS_CLAIM",
    "JWT_TENANT_CLAIM",
    "TENANT",
    "ROLE_MAP",
    "KNOWN_USERS",
    "KNOWN_USER_MAX_AGE",
    "SECRET_KEY",
    "SECRET_KEY_OLD",
)
# The token hooks' settings: hooks of the host's own (`own_hooks`) leave them out.
_IDENTITY: Final = (
    *(name for name in _NAMES if name.startswith("JWT_")),
    "TENANT",
    "ROLE_MAP",
    "KNOWN_USERS",
    "KNOWN_USER_MAX_AGE",
)
KNOWN: Final = frozenset({PREFIX + name for name in _NAMES} | {f"{PREFIX}{name}_FILE" for name in _SECRETS})

# Kubernetes' service links (decision 11): for a Service named open-scheduler, every pod gets these.
_LINK_NAME: Final = re.compile(r".+_(SERVICE_HOST|SERVICE_PORT(_[A-Z0-9_]+)?|PORT_[0-9]+_(TCP|UDP|SCTP)(_[A-Z]+)?)")
_LINK_VALUE: Final = re.compile(r"(tcp|udp|sctp)://\S+")

# JwtSettings' parameters, as its problems name them, and the variables that set them.
_PARAMETERS: Final = {
    "any_audience": "JWT_ANY_AUDIENCE",
    "required_claims": "JWT_REQUIRED_CLAIMS",
    "jwks_allow_http": "JWT_JWKS_ALLOW_HTTP",
    "jwks_url": "JWT_JWKS_URL",
    "public_keys": "JWT_PUBLIC_KEYS",
    "algorithms": "JWT_ALGORITHMS",
    "user_claim": "JWT_USER_CLAIM",
    "name_claims": "JWT_NAME_CLAIMS",
    "groups_claim": "JWT_GROUPS_CLAIM",
    "tenant_claim": "JWT_TENANT_CLAIM",
    "issuer": "JWT_ISSUER",
    "audience": "JWT_AUDIENCE",
    "secret": "JWT_SECRET",
    "leeway": "JWT_LEEWAY",
    "tenant": "TENANT",
}
# A parameter's name as a word, not "a secret" and not "the issuer's"; `=True` as an environment variable writes it.
_PARAMETER: Final = re.compile(r"(?<!\ba )\b(" + "|".join(_PARAMETERS) + r")\b(?!')(=True)?")

T = TypeVar("T")
_RETENTION: Final = Retention("30d", timedelta(days=30))  # as for `worker` (M3 spec §7.7)
_NOTICE_RETENTION: Final = Retention("90d", timedelta(days=90))  # M7 spec §2.6
_TIMEOUT: Final = Timeout("15s", timedelta(seconds=15))


class SettingsError(ValueError):
    """Settings the engine can't start with: `problems`, one line each, every one naming its variable."""

    def __init__(self, problems: list[str]) -> None:
        super().__init__("\n".join(problems))
        self.problems = problems


@dataclass(frozen=True)
class EngineSettings:
    """What the engine runs with (spec §3.2). Read it with `read_settings`; its `repr` masks the secrets."""

    database_url: str
    jwt: JwtSettings | None  # None: read for hooks of the host's own (`read_settings(..., own_hooks=True)`)
    host: str = "127.0.0.1"
    port: int = 8080
    public_url: str | None = None
    root_path: str = ""
    forwarded_allow_ips: tuple[str, ...] = ("127.0.0.1",)
    migrate: bool = True
    run_jobs: bool = True
    schedules: bool = True
    locale: str = "en"
    cors_origins: tuple[str, ...] = ()
    cors_headers: tuple[str, ...] = ()
    max_body_bytes: int = 1048576
    serve_openapi: bool = True
    log_level: str = "info"
    access_log: bool = False
    plugins: tuple[str, ...] = ()
    disabled_plugins: tuple[str, ...] = ()
    event_retention: Retention = _RETENTION
    notice_retention: Retention = _NOTICE_RETENTION
    webhook_timeout: Timeout = _TIMEOUT
    webhooks_allow_private_networks: bool = False
    stream_max_age: timedelta = timedelta(minutes=15)
    role_map: Mapping[str, str | list[str]] | None = None
    known_users: bool = True
    known_user_max_age: timedelta | None = field(default=timedelta(days=90))
    files: FileSettings = field(default_factory=FileSettings)
    """Where pictures are kept (M8 spec §6.1): off unless `OPEN_SCHEDULER_FILES` says otherwise."""
    secret_key: str | None = None
    """The key that seals stored secrets (M9 spec §2.5), such as plugins' API keys; None: none are stored."""
    secret_key_old: str | None = None
    """The key it replaces, while `open-scheduler rotate-secrets` re-seals what it sealed."""

    def __repr__(self) -> str:
        return (
            f"EngineSettings(database_url={masked_url(self.database_url)!r}, host={self.host!r}, port={self.port}, "
            f"public_url={self.public_url!r}, issuer={self.jwt.issuer if self.jwt else None!r}, "
            f"keys={self.jwt.key_source if self.jwt else None!r})"
        )


class SettingsRead(NamedTuple):
    settings: EngineSettings
    warnings: list[str]


# --- reading ----------------------------------------------------------------------------------------------------------


class _Reader:
    """Reads one variable after another, collecting every problem instead of stopping at the first."""

    def __init__(self, environ: Mapping[str, str]) -> None:
        self.environ = environ
        self.problems: list[str] = []
        self.unread: set[str] = set()  # variables whose value couldn't be used

    def fail(self, name: str, problem: str) -> None:
        self.problems.append(f"{PREFIX}{name}: {problem}")
        self.unread.add(name)

    def text(self, name: str) -> str | None:
        try:
            return value(self.environ, PREFIX + name)
        except EnvError as error:
            self.problems.append(str(error))
            self.unread.add(name)
            return None

    def secret(self, name: str) -> str | None:
        try:
            return secret(self.environ, PREFIX + name)
        except EnvError as error:
            self.problems.append(str(error))
            self.unread.add(name)
            return None

    def parsed(self, name: str, read: Callable[[str], T], default: T) -> T:
        given = self.text(name)
        if given is None:
            return default
        try:
            return read(given)
        except ValueError as error:
            self.fail(name, str(error))
            return default

    def flag(self, name: str, default: bool) -> bool:
        return self.parsed(name, flag, default)

    def items(self, name: str) -> tuple[str, ...]:
        return tuple(items(self.text(name) or ""))


def _port(text: str) -> int:
    if _LINK_VALUE.fullmatch(text):
        raise ValueError(
            f"{text} comes from Kubernetes' service links for a Service named open-scheduler: set "
            "enableServiceLinks: false in the pod's spec, or give the Service another name"
        )
    if not text.isdigit() or not 1 <= int(text) <= 65535:
        raise ValueError(f"write a port from 1 to 65535, not {text!r}")
    return int(text)


def _log_level(text: str) -> str:
    if text.lower() not in _LOG_LEVELS:
        raise ValueError(f"write {', '.join(_LOG_LEVELS[:-1])} or {_LOG_LEVELS[-1]}, not {text!r}")
    return text.lower()


def _body_bytes(text: str) -> int:
    if not text.isdigit() or int(text) < _MIN_BODY:
        raise ValueError(f"write a number of bytes, at least {_MIN_BODY}, not {text!r}")
    return int(text)


def _json_object(text: str) -> dict[str, object]:
    try:
        found: object = json.loads(text)
    except ValueError:
        raise ValueError('write a JSON object, such as {"name": "value"}: this isn\'t JSON') from None
    if not isinstance(found, dict):
        raise ValueError('write a JSON object, such as {"name": "value"}')
    return cast(dict[str, object], found)


def _claims(text: str) -> dict[str, str]:
    found = _json_object(text)
    if not all(isinstance(v, str) for v in found.values()):
        raise ValueError('each claim\'s value must be a string, such as {"azp": "scheduler"}')
    return cast(dict[str, str], found)


def _role_map(text: str) -> Mapping[str, str | list[str]]:
    found = _json_object(text)
    for group, given in found.items():
        is_names = isinstance(given, list) and all(isinstance(p, str) for p in cast(list[object], given))
        if not (isinstance(given, str) or is_names):
            raise ValueError(f"the group {group!r} must map to a preset's name or a list of permissions")
    return MappingProxyType(cast(dict[str, str | list[str]], found))


def _addresses(text: str) -> tuple[str, ...]:
    found = tuple(items(text))
    for address in found:
        if address == "*":
            continue
        try:
            ipaddress.ip_network(address, strict=False)
        except ValueError:
            raise ValueError(f"write addresses or networks (10.0.0.1, 10.0.0.0/8) or *, not {address!r}") from None
    return found


def origin_of(url: str) -> str:
    """The origin of an http(s) URL as a browser sends it: `scheme://host[:port]`, lowercased, without a default port,
    whatever path, query or user the URL has (a `Referer`'s origin, say). `ValueError` for anything else, `null`
    included."""
    parts = urlsplit(url)
    if parts.scheme.lower() not in ("http", "https") or not parts.hostname:
        raise ValueError(f"write http(s)://host[:port], such as https://app.example.com, not {url!r}")
    scheme, host = parts.scheme.lower(), parts.hostname.lower()
    try:
        port = parts.port
    except ValueError:
        raise ValueError(f"the port in {url!r} isn't one") from None
    shown = f"[{host}]" if ":" in host else host
    default = {"http": 80, "https": 443}[scheme]
    return f"{scheme}://{shown}" if port in (None, default) else f"{scheme}://{shown}:{port}"


def _origin(text: str) -> str:
    """An origin as a setting gives it: `origin_of`, refusing a path, query or user."""
    if text == "*":
        return text
    parts = urlsplit(text)
    if (
        parts.scheme.lower() in ("http", "https")
        and parts.hostname
        and (parts.path not in ("", "/") or parts.query or parts.fragment or parts.username or parts.password)
    ):
        raise ValueError(f"an origin has no path, query or user: write {parts.scheme}://{parts.netloc}, not {text!r}")
    return origin_of(text)


def _origins(text: str) -> tuple[str, ...]:
    return tuple(_origin(origin) for origin in items(text))


def _header_names(text: str) -> tuple[str, ...]:
    found = tuple(items(text))
    for name in found:
        if not re.fullmatch(r"[A-Za-z0-9!#$%&'*+.^_`|~-]+", name):
            raise ValueError(f"{name!r} isn't a header name")
    return found


def _public_url(text: str) -> tuple[str, str]:
    """The public URL without a trailing slash, and its path."""
    parts = urlsplit(text)
    if parts.scheme not in ("http", "https") or not parts.netloc:
        raise ValueError(f"write http(s)://host[:port][/path], such as https://scheduler.example.com/api, not {text!r}")
    if parts.query or parts.fragment:
        raise ValueError("write the URL without a query or a fragment")
    try:
        parts.port  # noqa: B018 - parsing it is the check
    except ValueError:
        raise ValueError(f"the port in {text!r} isn't one") from None
    path = parts.path.rstrip("/")
    if path == "/v1" or path.startswith("/v1/"):
        raise ValueError(
            f"its path, {path}, would be one of the API's own paths (/v1/...): serve the engine under another path"
        )
    return f"{parts.scheme}://{parts.netloc}{path}", path


def _database(text: str) -> str:
    from sqlalchemy.engine import make_url
    from sqlalchemy.exc import ArgumentError

    try:
        make_url(text)
    except (ArgumentError, ValueError):
        raise ValueError("this isn't a database URL (dialect+driver://user:password@host/db)") from None
    return text


def _variable_names(problem: str) -> str:
    """A JwtSettings problem as the engine words it: variables, not parameters."""

    def name(found: re.Match[str]) -> str:
        variable = PREFIX + _PARAMETERS[found[1]]
        return f"{variable}=true" if found[2] else variable

    return _PARAMETER.sub(name, problem)


def _distance(a: str, b: str) -> int:
    """The edit distance of `a` and `b`, counting a swap of neighbours as one edit (optimal string alignment)."""
    rows = [list(range(len(b) + 1))]
    for i, x in enumerate(a, 1):
        row = [i] + [0] * len(b)
        for j, y in enumerate(b, 1):
            row[j] = min(rows[-1][j] + 1, row[j - 1] + 1, rows[-1][j - 1] + (x != y))
            if i > 1 and j > 1 and x == b[j - 2] and a[i - 2] == y:
                row[j] = min(row[j], rows[-2][j - 2] + 1)
        rows.append(row)
    return rows[-1][-1]


def _installed_plugins() -> tuple[str, ...]:
    """The names of the installed plugins (their entry points), without loading them."""
    from importlib.metadata import entry_points

    return tuple(point.name for point in entry_points(group="open_scheduler.plugins"))


def _names(environ: Mapping[str, str]) -> tuple[list[str], list[str]]:
    """Problems and warnings about the names in `environ` (decision 11). Names under an installed plugin's own prefix
    (`OPEN_SCHEDULER_AI_` for `ai`) are the plugin's to check (M9 part A)."""
    problems: list[str] = []
    warnings: list[str] = []
    owned = tuple(
        f"{PREFIX}{plugin.upper().replace('-', '_')}_" for plugin in _installed_plugins() if plugin.upper() != "JWT"
    )
    for name in sorted(environ):
        if not name.startswith(PREFIX) or name in KNOWN or name.startswith(owned):
            continue
        if _LINK_NAME.fullmatch(name) or (name.endswith("_PORT") and _LINK_VALUE.fullmatch(environ[name])):
            continue  # Kubernetes' service links
        near = min(KNOWN, key=lambda known: (_distance(name, known), known))
        if _distance(name, near) <= 2:
            problems.append(f"{name} isn't a setting: did you mean {near}?")
        elif name.startswith(_JWT):
            problems.append(f"{name} isn't a setting of the identity adapter")
        else:
            warnings.append(f"{name} isn't one of the engine's settings: a plugin's own is fine, else check its name")
    return problems, warnings


def read_settings(environ: Mapping[str, str], *, own_keys: bool = False, own_hooks: bool = False) -> SettingsRead:
    """The engine's settings from `environ`, and warnings about names it doesn't know; `SettingsError` with every
    problem when one is wrong. `own_keys`: the host checks tokens with a key ring of its own (`create_server(...,
    keys=...)`), so no key variable is read and `OPEN_SCHEDULER_JWT_ALGORITHMS` is required. `own_hooks`: the host's
    own hooks check the users (`create_server(..., hooks=...)`), so the token hooks' settings (`JWT_*`, `TENANT`,
    `ROLE_MAP`, `KNOWN_USERS`, `KNOWN_USER_MAX_AGE`) are neither needed nor allowed, and `jwt` is None."""
    if own_keys and own_hooks:
        raise ValueError("own_keys is for the token hooks' key ring, which hooks of the host's own (own_hooks) replace")
    problems, warnings = _names(environ)
    read = _Reader(environ)
    url = None
    try:
        url = database_url(environ)
    except EnvError as error:
        read.problems.append(str(error))
        read.unread.add("DATABASE_URL")
    if url is None and "DATABASE_URL" not in read.unread:
        read.problems.append(
            f"{PREFIX}DATABASE_URL is required (or {PREFIX}DATABASE_URL_FILE naming a file that holds it)"
        )
    elif url is not None:
        try:
            _database(url)
        except ValueError as error:
            read.fail("DATABASE_URL", str(error))
    public, path = None, ""
    given_public = read.text("PUBLIC_URL")
    if given_public is not None:
        try:
            public, path = _public_url(given_public)
        except ValueError as error:
            read.fail("PUBLIC_URL", str(error))
    root = read.text("ROOT_PATH")
    if root is not None and not root.startswith("/"):
        read.fail("ROOT_PATH", f"write a path that starts with /, such as /scheduler, not {root!r}")
        root = None
    elif root is not None and public is not None and root.rstrip("/") != path:
        read.fail("ROOT_PATH", f"with {PREFIX}PUBLIC_URL, leave it out or give the URL's path, {path or '/'}")
    root_path = path if public is not None else (root or "").rstrip("/")
    jwt = None if own_hooks else _jwt(read, own_keys)
    if own_hooks:
        for name in _IDENTITY:
            if environ.get(PREFIX + name) or (name in _SECRETS and environ.get(f"{PREFIX}{name}_FILE")):
                read.fail(name, "the host's own hooks check the users: leave it out")
    options: dict[str, Any] = dict(
        host=read.text("HOST") or "127.0.0.1",
        port=read.parsed("PORT", _port, 8080),
        public_url=public,
        root_path=root_path,
        forwarded_allow_ips=read.parsed("FORWARDED_ALLOW_IPS", _addresses, ("127.0.0.1",)),
        migrate=read.flag("MIGRATE", True),
        run_jobs=read.flag("RUN_JOBS", True),
        schedules=read.flag("SCHEDULES", True),
        locale=read.parsed("LOCALE", parse_locale, "en"),
        cors_origins=read.parsed("CORS_ORIGINS", _origins, ()),
        cors_headers=read.parsed("CORS_HEADERS", _header_names, ()),
        max_body_bytes=read.parsed("MAX_BODY_BYTES", _body_bytes, 1048576),
        serve_openapi=read.flag("SERVE_OPENAPI", True),
        log_level=read.parsed("LOG_LEVEL", _log_level, "info"),
        access_log=read.flag("ACCESS_LOG", False),
        plugins=read.items("PLUGINS"),
        disabled_plugins=read.items("DISABLED_PLUGINS"),
        event_retention=read.parsed("EVENT_RETENTION", retention, _RETENTION),
        notice_retention=read.parsed("NOTICE_RETENTION", retention, _NOTICE_RETENTION),
        webhook_timeout=read.parsed("WEBHOOK_TIMEOUT", parse_webhook_timeout, _TIMEOUT),
        webhooks_allow_private_networks=read.flag("WEBHOOKS_ALLOW_PRIVATE_NETWORKS", False),
        stream_max_age=read.parsed("STREAM_MAX_AGE", lambda t: duration(t, units="smh"), timedelta(minutes=15)),
        secret_key=_secret_key(read, "SECRET_KEY"),
        secret_key_old=_secret_key(read, "SECRET_KEY_OLD"),
    )
    if options["secret_key_old"] is not None and options["secret_key"] is None:
        read.fail("SECRET_KEY_OLD", f"give {PREFIX}SECRET_KEY too: the old key is read only while rotating")
    elif options["secret_key_old"] is not None and options["secret_key_old"] == options["secret_key"]:
        read.fail("SECRET_KEY_OLD", f"it is {PREFIX}SECRET_KEY itself: give the key it replaces, or leave it out")
    if not own_hooks:
        options |= dict(
            role_map=read.parsed("ROLE_MAP", _role_map, None),
            known_users=read.flag("KNOWN_USERS", True),
            known_user_max_age=read.parsed(
                "KNOWN_USER_MAX_AGE", lambda t: duration(t, units="d", zero=True) or None, timedelta(days=90)
            ),
        )
    files, file_problems = read_files(environ)
    options["files"] = files
    problems.extend(read.problems + file_problems)
    if problems or url is None or (jwt is None and not own_hooks):  # None only with a problem listed
        raise SettingsError(problems)
    return SettingsRead(EngineSettings(database_url=url, jwt=jwt, **options), warnings)


def _secret_key(read: _Reader, name: str) -> str | None:
    """A secret key's text, or None; a problem for one shorter than the library takes."""
    text = read.secret(name)
    if text is None:
        return None
    try:
        key_from_text(text)
    except ValueError as error:
        read.fail(name, str(error))
        return None
    return text.strip()


def _jwt(read: _Reader, own_keys: bool) -> JwtSettings | None:
    """The identity adapter's settings, its problems added to `read`'s, named by variable; None when there are
    some."""
    options: dict[str, Any] = {
        "issuer": read.text("JWT_ISSUER") or "",
        "audience": read.items("JWT_AUDIENCE"),
        "any_audience": read.flag("JWT_ANY_AUDIENCE", False),
        "required_claims": read.parsed("JWT_REQUIRED_CLAIMS", _claims, {}),
        "jwks_allow_http": read.flag("JWT_JWKS_ALLOW_HTTP", False),
        "leeway": read.parsed("JWT_LEEWAY", lambda t: duration(t, units="sm", zero=True), timedelta(seconds=30)),
        "user_claim": read.text("JWT_USER_CLAIM") or "sub",
        "groups_claim": read.text("JWT_GROUPS_CLAIM") or "groups",
        "tenant_claim": read.text("JWT_TENANT_CLAIM"),
        "tenant": read.text("TENANT"),
    }
    names = read.items("JWT_NAME_CLAIMS")
    if names:
        options["name_claims"] = names
    algorithms = read.items("JWT_ALGORITHMS")
    if algorithms:
        options["algorithms"] = algorithms
    if own_keys:
        given = [name for name in _KEY_VARIABLES if read.text(name) or read.text(f"{name}_FILE")]
        for name in given:
            read.fail(name, "the engine checks tokens with the host's own key ring: leave out the key variables")
        if not algorithms:
            read.problems.append(
                f"{_JWT}ALGORITHMS is required with a key ring of the host's own: the algorithms its keys sign with"
            )
        if given or not algorithms:
            return None
        options["custom_keys"] = True
    else:
        options["jwks_url"] = read.text("JWT_JWKS_URL")
        keys = read.secret("JWT_PUBLIC_KEYS")
        options["public_keys"] = (keys,) if keys else ()
        options["secret"] = read.secret("JWT_SECRET")
    try:
        return JwtSettings(**options)
    except ValueError as error:
        lines = str(error).splitlines()[1:]  # after "the JWT settings are wrong:"
        for line in lines:
            problem = _variable_names(line.removeprefix("- "))
            if not any(problem.startswith(PREFIX + name) for name in read.unread):  # said already, as it was read
                read.problems.append(problem)
        return None


# --- what --check prints ----------------------------------------------------------------------------------------------


_USER_AND_PASSWORD: Final = re.compile(r"([^:/]*):(.*)@", re.DOTALL)  # greedy: up to the last @, as SQLAlchemy's


def masked_url(url: str) -> str:
    """`url` with its password, in the user info or as a query parameter, as `***`. Works on the text, so that a URL
    with an unencoded `@` in its password still shows none of it. The password ends where SQLAlchemy ends it: after a
    user without `:` or `/`, everything up to the last `@`, so a `/`, `?` or `#` in it (base64 passwords hold `/`) is
    masked too."""
    scheme, separator, rest = url.partition("://")
    if not separator:
        return "***"
    user_info = ""
    if found := _USER_AND_PASSWORD.match(rest):
        user_info, rest = f"{found.group(1)}:***@", rest[found.end() :]
    end = next((i for i, character in enumerate(rest) if character in "/?"), len(rest))
    authority, tail = user_info + rest[:end], rest[end:]
    path, question, query = tail.partition("?")
    if question:
        pairs = parse_qsl(query, keep_blank_values=True)
        query = "&".join(f"{k}={'***' if 'password' in k.lower() else v}" for k, v in pairs)
    return f"{scheme}://{authority}{path}{question}{query}"


def _fingerprints(text: str) -> str:
    """Each PEM key of `text` as its SHA-256 fingerprint: public keys aren't secret, but a fingerprint reads better."""
    from cryptography.hazmat.primitives import serialization

    blocks = re.findall(r"-----BEGIN [A-Z0-9 ]+-----.*?-----END [A-Z0-9 ]+-----", text, re.DOTALL) or [text]
    shown: list[str] = []
    for block in blocks:
        try:
            key = serialization.load_pem_public_key(block.encode())
            der = key.public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
            digest = base64.b64encode(hashlib.sha256(der).digest()).decode().rstrip("=")
            shown.append(f"SHA256:{digest}")
        except ValueError:
            shown.append("not a PEM public key")
    return f"{len(shown)} key{'s' if len(shown) != 1 else ''}: {', '.join(shown)}"


def _span(delta: timedelta | None) -> str:
    if delta is None or not delta:
        return "0 (always)" if delta is None else "0s"
    seconds = int(delta.total_seconds())
    for unit, size in (("d", 86400), ("h", 3600), ("m", 60)):
        if seconds % size == 0:
            return f"{seconds // size}{unit}"
    return f"{seconds}s"


def _listed(values: tuple[str, ...], empty: str = "(none)") -> str:
    return ", ".join(values) if values else empty


def _flagged(on: bool) -> str:
    return "true" if on else "false"


def describe(settings: EngineSettings) -> list[tuple[str, str]]:
    """Each setting's variable and its value as `open-scheduler serve --check` prints it, secrets as `***`."""
    shown = (
        _engine_lines(settings)
        + describe_files(settings.files)
        + (_identity_lines(settings, settings.jwt) if settings.jwt else [])
    )
    return [(PREFIX + name, text) for name, text in shown]


def _identity_lines(settings: EngineSettings, jwt: JwtSettings) -> list[tuple[str, str]]:
    keys = {
        "jwks": ("JWT_JWKS_URL", jwt.jwks_url or ""),
        "pem": ("JWT_PUBLIC_KEYS", _fingerprints("\n".join(jwt.public_keys))),
        "secret": ("JWT_SECRET", "***"),
        "custom": ("JWT_KEYS", "the host's own key ring"),
        "discovery": ("JWT_JWKS_URL", f"(none: the keys come from {jwt.issuer}'s discovery document)"),
    }[jwt.key_source]
    tenant = ("JWT_TENANT_CLAIM", jwt.tenant_claim) if jwt.tenant_claim else ("TENANT", jwt.fixed_tenant or "")
    return [
        ("JWT_ISSUER", jwt.issuer),
        ("JWT_AUDIENCE", _listed(jwt.audience, "(any)")),
        ("JWT_ANY_AUDIENCE", _flagged(jwt.any_audience)),
        ("JWT_REQUIRED_CLAIMS", json.dumps(dict(jwt.required_claims)) if jwt.required_claims else "(none)"),
        keys,
        ("JWT_JWKS_ALLOW_HTTP", _flagged(jwt.jwks_allow_http)),
        ("JWT_ALGORITHMS", ", ".join(sorted(jwt.allowed_algorithms))),
        ("JWT_LEEWAY", _span(jwt.leeway)),
        ("JWT_USER_CLAIM", jwt.user_claim),
        ("JWT_NAME_CLAIMS", ", ".join(jwt.name_claims)),
        ("JWT_GROUPS_CLAIM", jwt.groups_claim),
        tenant,
        ("ROLE_MAP", json.dumps(dict(settings.role_map)) if settings.role_map else "(none)"),
        ("KNOWN_USERS", _flagged(settings.known_users)),
        ("KNOWN_USER_MAX_AGE", _span(settings.known_user_max_age)),
    ]


def _engine_lines(settings: EngineSettings) -> list[tuple[str, str]]:
    return [
        ("DATABASE_URL", masked_url(settings.database_url)),
        ("HOST", settings.host),
        ("PORT", str(settings.port)),
        ("PUBLIC_URL", settings.public_url or "(none)"),
        ("ROOT_PATH", settings.root_path or "(none)"),
        ("FORWARDED_ALLOW_IPS", _listed(settings.forwarded_allow_ips)),
        ("MIGRATE", _flagged(settings.migrate)),
        ("RUN_JOBS", _flagged(settings.run_jobs)),
        ("SCHEDULES", _flagged(settings.schedules)),
        ("LOCALE", settings.locale),
        ("CORS_ORIGINS", _listed(settings.cors_origins)),
        ("CORS_HEADERS", _listed(settings.cors_headers)),
        ("MAX_BODY_BYTES", str(settings.max_body_bytes)),
        ("SERVE_OPENAPI", _flagged(settings.serve_openapi)),
        ("LOG_LEVEL", settings.log_level),
        ("ACCESS_LOG", _flagged(settings.access_log)),
        ("PLUGINS", _listed(settings.plugins)),
        ("DISABLED_PLUGINS", _listed(settings.disabled_plugins)),
        ("EVENT_RETENTION", settings.event_retention.text),
        ("NOTICE_RETENTION", settings.notice_retention.text),
        ("WEBHOOK_TIMEOUT", settings.webhook_timeout.text),
        ("WEBHOOKS_ALLOW_PRIVATE_NETWORKS", _flagged(settings.webhooks_allow_private_networks)),
        ("STREAM_MAX_AGE", _span(settings.stream_max_age)),
        ("SECRET_KEY", "***" if settings.secret_key else "(none)"),
        ("SECRET_KEY_OLD", "***" if settings.secret_key_old else "(none)"),
    ]
