"""The app's settings (M7 spec §4.2), read in two halves: the engine's, by the library with
hooks of the host's own, from a copy of the environment without the app's names; and the app's own. Every problem
names its variable, all of them at once, and reading creates nothing on disk."""

import re
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import timedelta
from pathlib import Path
from typing import Final, TypeVar
from urllib.parse import urlsplit

from open_scheduler import env
from open_scheduler.server import EngineSettings, SettingsError, origin_of, read_settings
from open_scheduler.server.settings import KNOWN as ENGINE_NAMES
from open_scheduler.server.settings import PREFIX
from open_scheduler.server.settings import describe as describe_engine

from .mail.config import SMTP_NAMES, SmtpConfig, smtp_from_environment
from .oidc.providers import Provider, providers_from_environment

__all__ = [
    "AppSettings",
    "Limit",
    "ThrottleLimits",
    "describe",
    "normalize_setup_code",
    "read_app_settings",
]

T = TypeVar("T")

# The app's own settings, without the prefix; secrets may also come from `<name>_FILE`.
_SECRETS: Final = ("SECRET_KEY", "SECRET_KEY_OLD", "SETUP_CODE")
_THROTTLES: Final = {
    "THROTTLE_ACCOUNT_ADDRESS": "account_address",
    "THROTTLE_ACCOUNT": "account",
    "THROTTLE_ADDRESS": "address",
    "THROTTLE_EMAILS": "emails",
    "THROTTLE_INVITATIONS": "invitations",
    "THROTTLE_SIGN_UPS": "sign_ups",
    "THROTTLE_OIDC": "oidc_start",
    "THROTTLE_LOOKUPS": "member_lookups",
    "THROTTLE_SECOND_FACTOR": "second_factor_day",
}
_NAMES: Final = (
    "DATA_DIR",
    *_SECRETS,
    "SESSION_IDLE",
    "SESSION_MAX",
    *_THROTTLES,
    *SMTP_NAMES,
    "OIDC_PROVIDERS",
    "OIDC_PROVIDERS_FILE",
)
APP_NAMES: Final = frozenset({PREFIX + name for name in _NAMES} | {f"{PREFIX}{name}_FILE" for name in _SECRETS})
# Names under these are the app's: an unknown one is a typo that would silently do nothing.
_FAMILIES: Final = tuple(PREFIX + family for family in ("SMTP_", "OIDC_", "SESSION_", "THROTTLE_"))
# The engine's settings the app has no use for: setting one means a misunderstanding.
_REFUSED: Final = {
    "ROOT_PATH": "the app is served at the root of its public URL: leave it out",
    "SERVE_OPENAPI": "the app serves its own API documents: leave it out",
    "CORS_HEADERS": "the app's pages and API share an origin, and sessions need no extra headers: leave it out",
}
_LOCAL_HOSTS: Final = frozenset({"127.0.0.1", "::1", "[::1]", "localhost"})
_MIN_KEY_BYTES: Final = 32
_MIN_SETUP_CODE: Final = 16
_CROCKFORD: Final = re.compile(r"[0-9A-HJKMNP-TV-Z]+")  # Crockford's base32: no I, L, O or U
_DATABASE_FILE: Final = "open-scheduler.db"
_FILES_DIR: Final = "files"  # pictures, under the data directory unless OPEN_SCHEDULER_FILES_DIR says


@dataclass(frozen=True)
class Limit:
    """At most `count` in `window`; written `<count>/<window>`, such as `5/15m`."""

    count: int
    window: timedelta

    def __str__(self) -> str:
        return f"{self.count}/{_span(self.window)}"


@dataclass(frozen=True)
class ThrottleLimits:
    """The throttle's limits (spec §5.5; decision 9)."""

    account_address: Limit = Limit(5, timedelta(minutes=15))
    account: Limit = Limit(50, timedelta(hours=1))
    address: Limit = Limit(100, timedelta(minutes=15))
    emails: Limit = Limit(3, timedelta(hours=1))
    invitations: Limit = Limit(100, timedelta(hours=1))
    sign_ups: Limit = Limit(20, timedelta(hours=1))  # accounts made without an invitation, per address (part D)
    oidc_start: Limit = Limit(300, timedelta(minutes=10))  # provider sign-ins started, per address (part E)
    member_lookups: Limit = Limit(30, timedelta(hours=1))  # colleagues looked up by email, per user (M8 part B)
    second_factor_day: Limit = Limit(20, timedelta(days=1))  # a user's wrong second-factor codes, then a day's wait


@dataclass(frozen=True)
class AppSettings:
    """What the app runs with. `engine` was read with hooks of the host's own; its `public_url` is set only when the
    environment gives one, while `public_url` here always is (`http://localhost:<port>` on a local host). The `repr`
    shows no secret."""

    engine: EngineSettings
    data_dir: Path  # absolute
    public_url: str  # without a trailing slash
    origins: tuple[str, ...]  # the origins a browser may send from: the public URL's, and on localhost its aliases
    secret_key: str | None = None  # None: kept in the data directory
    secret_key_old: str | None = None
    setup_code: str | None = None  # normalized; None: generated and logged at the first start
    session_idle: timedelta = timedelta(days=14)
    session_max: timedelta = timedelta(days=30)
    throttle: ThrottleLimits = field(default_factory=ThrottleLimits)
    smtp: SmtpConfig | None = None  # the environment's; an instance admin may save other settings (part E)
    oidc_providers: tuple[Provider, ...] = ()  # the environment's; the saved ones are rows

    @property
    def https(self) -> bool:
        return self.public_url.startswith("https://")

    def __repr__(self) -> str:
        return (
            f"AppSettings(engine={self.engine!r}, data_dir={str(self.data_dir)!r}, public_url={self.public_url!r}, "
            f"secret_key={_set(self.secret_key)}, secret_key_old={_set(self.secret_key_old)}, "
            f"setup_code={_set(self.setup_code)})"
        )


def _set(value: str | None) -> str:
    return "'(set)'" if value is not None else "None"


# --- parsers ----------------------------------------------------------------------------------------------------------


def _limit(text: str) -> Limit:
    found = re.fullmatch(r"([0-9]{1,9})/(.+)", text)
    if found is None:
        raise ValueError(f"write <count>/<window>, such as 5/15m, not {text!r}")
    count = int(found[1])
    if count < 1:
        raise ValueError(f"the count must be at least 1, not {count}")
    return Limit(count, env.duration(found[2], units="smhd"))


def normalize_setup_code(text: str) -> str:
    """A setup code as typed, compared as Crockford's base32 reads it: upper case, without spaces or hyphens, `O` as
    `0`, `I` and `L` as `1`."""
    cleaned = re.sub(r"[\s-]+", "", text).upper()
    return cleaned.translate(str.maketrans({"O": "0", "I": "1", "L": "1"}))


def _setup_code(text: str) -> str:
    code = normalize_setup_code(text)
    if not _CROCKFORD.fullmatch(code):
        raise ValueError("use digits and the letters A-Z but U (hyphens and spaces are ignored)")
    if len(code) < _MIN_SETUP_CODE:
        raise ValueError(
            f"at least {_MIN_SETUP_CODE} characters, without hyphens and spaces; this one has {len(code)}. Generate "
            'one with: python -c "import secrets; print(secrets.token_hex(10).upper())"'
        )
    return code


def _distance(a: str, b: str) -> int:
    """The edit distance of `a` and `b`, a swap of neighbours counting as one edit (optimal string alignment)."""
    rows = [list(range(len(b) + 1))]
    for i, x in enumerate(a, 1):
        row = [i] + [0] * len(b)
        for j, y in enumerate(b, 1):
            row[j] = min(rows[-1][j] + 1, row[j - 1] + 1, rows[-1][j - 1] + (x != y))
            if i > 1 and j > 1 and x == b[j - 2] and a[i - 2] == y:
                row[j] = min(row[j], rows[-2][j - 2] + 1)
        rows.append(row)
    return rows[-1][-1]


def _span(delta: timedelta) -> str:
    seconds = int(delta.total_seconds())
    for unit, size in (("d", 86400), ("h", 3600), ("m", 60)):
        if seconds % size == 0:
            return f"{seconds // size}{unit}"
    return f"{seconds}s"


# --- reading ----------------------------------------------------------------------------------------------------------


class _Reader:
    """The app's own variables, collecting every problem."""

    def __init__(self, environ: Mapping[str, str]) -> None:
        self.environ = environ
        self.problems: list[str] = []

    def fail(self, name: str, problem: str) -> None:
        self.problems.append(f"{PREFIX}{name}: {problem}")

    def text(self, name: str) -> str | None:
        try:
            return env.value(self.environ, PREFIX + name)
        except env.EnvError as error:
            self.problems.append(str(error))
            return None

    def secret(self, name: str) -> str | None:
        try:
            return env.secret(self.environ, PREFIX + name)
        except env.EnvError as error:
            self.problems.append(str(error))
            return None

    def parsed(self, name: str, read: Callable[[str], T], default: T, *, secret: bool = False) -> T:
        given = self.secret(name) if secret else self.text(name)
        if given is None:
            return default
        try:
            return read(given)
        except ValueError as error:
            self.fail(name, str(error))
            return default


def _key(text: str) -> str:
    size = len(text.encode())
    if size < _MIN_KEY_BYTES:
        raise ValueError(
            f"at least {_MIN_KEY_BYTES} bytes; this one has {size}. Generate one with: openssl rand -base64 32"
        )
    return text


def _split(environ: Mapping[str, str]) -> tuple[dict[str, str], list[str], list[str]]:
    """The engine's copy of `environ`, and the problems and warnings about the names the app reads itself."""
    engine: dict[str, str] = {}
    problems: list[str] = []
    warnings: list[str] = []
    for name, text in environ.items():
        if not name.startswith(PREFIX):
            engine[name] = text
        elif name[len(PREFIX) :] in _REFUSED:
            if text:
                problems.append(f"{name}: {_REFUSED[name[len(PREFIX) :]]}")
        elif name in APP_NAMES:
            continue  # the app reads these itself, the secret key too, which the engine knows as well
        elif name in ENGINE_NAMES:
            engine[name] = text
        else:
            ours = APP_NAMES
            near = min(ours | ENGINE_NAMES, key=lambda known: (_distance(name, known), known))
            if near in ours and _distance(name, near) <= 2:
                problems.append(f"{name} isn't a setting: did you mean {near}?")
            elif name.startswith(_FAMILIES):
                problems.append(f"{name} isn't a setting of the app")
            else:
                engine[name] = text  # the engine's near-misses, plugins' own names, Kubernetes' service links
    return engine, problems, warnings


def read_app_settings(environ: Mapping[str, str]) -> tuple[AppSettings, list[str]]:
    """The app's settings from `environ`, and warnings; `SettingsError` with every problem when one is wrong."""
    engine_environ, problems, warnings = _split(environ)
    read = _Reader(environ)
    data_dir = Path(read.text("DATA_DIR") or "data").expanduser().resolve()
    if not environ.get(env.DATABASE_URL_DEFAULT):
        engine_environ[env.DATABASE_URL_DEFAULT] = f"sqlite:///{data_dir / _DATABASE_FILE}"
    # Pictures (M8 part E): the engine keeps none unless told; the app keeps them in its data directory.
    if not environ.get(PREFIX + "FILES"):
        engine_environ[PREFIX + "FILES"] = "local"
    if not environ.get(PREFIX + "FILES_DIR"):
        engine_environ[PREFIX + "FILES_DIR"] = str(data_dir / _FILES_DIR)
    engine = None
    try:
        engine, engine_warnings = read_settings(engine_environ, own_hooks=True)
        warnings.extend(engine_warnings)
    except SettingsError as error:
        problems.extend(error.problems)

    secret_key = read.parsed("SECRET_KEY", _key, None, secret=True)
    secret_key_old = read.parsed("SECRET_KEY_OLD", _key, None, secret=True)
    if secret_key is not None and secret_key == secret_key_old:
        read.fail("SECRET_KEY_OLD", f"it is {PREFIX}SECRET_KEY itself: give the key it replaces, or leave it out")
    setup_code = read.parsed("SETUP_CODE", _setup_code, None, secret=True)
    in_days: Callable[[str], timedelta] = lambda text: env.duration(text, units="mhd")  # noqa: E731
    session_idle = read.parsed("SESSION_IDLE", in_days, timedelta(days=14))
    session_max = read.parsed("SESSION_MAX", in_days, timedelta(days=30))
    if session_max < session_idle:
        read.fail("SESSION_MAX", f"it must be at least {PREFIX}SESSION_IDLE ({_span(session_idle)})")
    defaults = ThrottleLimits()
    throttle = ThrottleLimits(
        **{field: read.parsed(name, _limit, getattr(defaults, field)) for name, field in _THROTTLES.items()}
    )
    problems.extend(read.problems)
    smtp: SmtpConfig | None = None
    oidc_providers: tuple[Provider, ...] = ()
    try:
        smtp = smtp_from_environment(environ)
    except SettingsError as error:
        problems.extend(error.problems)
    try:
        oidc_providers = providers_from_environment(environ)
    except SettingsError as error:
        problems.extend(error.problems)

    host = environ.get(PREFIX + "HOST") or "127.0.0.1"
    given = environ.get(PREFIX + "PUBLIC_URL")
    if given:
        parts = urlsplit(given)
        if parts.scheme in ("http", "https") and parts.netloc and parts.path not in ("", "/"):
            problems.append(
                f"{PREFIX}PUBLIC_URL: the app is served at the root of its address: write "
                f"{parts.scheme}://{parts.netloc}, without {parts.path}"
            )
    elif host not in _LOCAL_HOSTS:
        problems.append(
            f"{PREFIX}PUBLIC_URL is required when the app listens on {host}, not on localhost: give the address "
            "people open, such as https://scheduler.example.com (emails link to it, and sign-in checks it)"
        )
    if problems or engine is None:
        raise SettingsError(problems)

    if engine.public_url is not None:
        public_url = engine.public_url
        origins: tuple[str, ...] = (origin_of(public_url),)
        hostname = urlsplit(public_url).hostname or ""
        if public_url.startswith("http://") and hostname not in _LOCAL_HOSTS and not hostname.endswith(".localhost"):
            warnings.append(
                f"{PREFIX}PUBLIC_URL is http://, so the session cookie can't be Secure and anyone on the way can read "
                "it: serve the app over https"
            )
    else:
        public_url = f"http://localhost:{engine.port}"
        origins = (public_url, f"http://127.0.0.1:{engine.port}", f"http://[::1]:{engine.port}")
    settings = AppSettings(
        engine=engine,
        data_dir=data_dir,
        public_url=public_url,
        origins=origins,
        secret_key=secret_key,
        secret_key_old=secret_key_old,
        setup_code=setup_code,
        session_idle=session_idle,
        session_max=session_max,
        throttle=throttle,
        smtp=smtp,
        oidc_providers=oidc_providers,
    )
    return settings, warnings


# --- showing them -----------------------------------------------------------------------------------------------------


def describe(settings: AppSettings) -> list[tuple[str, str]]:
    """Each setting's variable and its value as `open-scheduler app serve --check` prints it: the engine's (without
    those the app refuses), then the app's, every secret as `(set)`."""
    refused = {PREFIX + name for name in _REFUSED}
    lines = [
        (name, settings.public_url if name == PREFIX + "PUBLIC_URL" else text)
        for name, text in describe_engine(settings.engine)
        if name not in refused
    ]
    lines += [
        (PREFIX + "DATA_DIR", str(settings.data_dir)),
        (PREFIX + "SECRET_KEY", "(set)" if settings.secret_key else f"(none: kept in {settings.data_dir})"),
        (PREFIX + "SECRET_KEY_OLD", "(set)" if settings.secret_key_old else "(none)"),
        (PREFIX + "SETUP_CODE", "(set)" if settings.setup_code else "(none: generated and logged at the first start)"),
        (PREFIX + "SESSION_IDLE", _span(settings.session_idle)),
        (PREFIX + "SESSION_MAX", _span(settings.session_max)),
    ]
    lines += [(PREFIX + name, str(getattr(settings.throttle, field))) for name, field in _THROTTLES.items()]
    smtp = settings.smtp
    if smtp is None:
        lines.append((PREFIX + "SMTP_HOST", "(none: emails are logged; an instance admin can set SMTP in the app)"))
    else:
        lines += [
            (PREFIX + "SMTP_HOST", smtp.host),
            (PREFIX + "SMTP_PORT", str(smtp.port)),
            (PREFIX + "SMTP_SECURITY", smtp.security),
            (PREFIX + "SMTP_USERNAME", smtp.username if smtp.username is not None else "(none)"),
            (PREFIX + "SMTP_PASSWORD", "(set)" if smtp.password is not None else "(none)"),
            (PREFIX + "SMTP_FROM", smtp.sender),
        ]
    providers = ", ".join(f"{provider.slug} ({provider.issuer})" for provider in settings.oidc_providers)
    lines.append((PREFIX + "OIDC_PROVIDERS", providers or "(none)"))
    return lines
