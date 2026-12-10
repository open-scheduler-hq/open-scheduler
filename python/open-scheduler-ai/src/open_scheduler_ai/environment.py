"""The plugin's settings from the environment (M9 spec §2.4), for the engine and the app's whole instance.

Every `OPEN_SCHEDULER_AI_*` name must be one of ours: a misspelt feature list would otherwise leave a feature on, so
an unknown name stops the start, naming it (Kubernetes' service links excepted)."""

import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Final, Literal
from urllib.parse import urlsplit

from open_scheduler import env
from open_scheduler.plugins import PluginError

__all__ = ["FEATURES", "KINDS", "PREFIX", "AiEnvironment", "check_base_url", "read_environment"]

PREFIX: Final = "OPEN_SCHEDULER_AI_"
KINDS: Final = ("anthropic", "openai", "openai_compatible")
FEATURES: Final = ("setup", "booking", "mcp")
_NAMES: Final = frozenset(
    {
        "PROVIDER",
        "API_KEY",
        "API_KEY_FILE",
        "MODEL",
        "BASE_URL",
        "PRIVATE_NETWORKS",
        "ALLOWED_BASE_URLS",
        "FEATURES",
        "SHARE",
        "PROPOSAL_URL",
        "TURN_SECONDS",
    }
)
# Kubernetes' service links: a Service named open-scheduler-ai gives every pod these.
_LINK: Final = re.compile(r".+_(SERVICE_HOST|SERVICE_PORT(_[A-Z0-9_]+)?|PORT(_[0-9]+_(TCP|UDP|SCTP)(_[A-Z]+)?)?)")
_TURN_RANGE: Final = (30, 270)

Kind = str  # an installed provider: the built-in three (`KINDS`) or one another package adds (M9 spec §2.1)
Share = Literal["all", "none"]


@dataclass(frozen=True)
class AiEnvironment:
    """What the environment sets; None where it says nothing, so the instance's screen may set it."""

    provider: Kind | None = None
    api_key: str | None = field(default=None, repr=False)
    model: str | None = None
    base_url: str | None = None
    private_networks: bool = False
    allowed_base_urls: tuple[str, ...] = ()
    features: frozenset[str] | None = None
    share: Share | None = None
    proposal_url: str | None = None
    turn_seconds: int = 180

    def __repr__(self) -> str:
        return (
            f"AiEnvironment(provider={self.provider!r}, api_key={'***' if self.api_key else None}, "
            f"model={self.model!r}, base_url={self.base_url!r}, private_networks={self.private_networks})"
        )


def check_base_url(text: str) -> str:
    """A base URL as given, checked: http or https, a host, no credentials, query or fragment. `ValueError`
    otherwise. Whether it may be reached is the transport's question, at each request (spec §2.3)."""
    try:
        parts = urlsplit(text)
        parts.port  # noqa: B018 (raises for a port that isn't a number)
    except ValueError:
        raise ValueError(f"{text!r} isn't a URL") from None
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise ValueError(f"write an http or https URL with a host, such as https://llm.example/v1, not {text!r}")
    if parts.username or parts.password or parts.query or parts.fragment:
        raise ValueError("a base URL has no user, password, query or fragment: the key goes in its own setting")
    return text.rstrip("/")


def read_environment(environ: Mapping[str, str]) -> AiEnvironment:
    """The settings in `environ`; `PluginError` listing every problem, each naming its variable."""
    problems: list[str] = []
    for name in sorted(environ):
        if not name.startswith(PREFIX) or name[len(PREFIX) :] in _NAMES or _LINK.fullmatch(name):
            continue
        problems.append(f"{name} isn't a setting of the AI plugin: check its name (see docs/ai.md)")

    def text(name: str, *, secret: bool = False) -> str | None:
        try:
            return (env.secret if secret else env.value)(environ, PREFIX + name)
        except env.EnvError as error:
            problems.append(str(error))
            return None

    def fail(name: str, problem: str) -> None:
        problems.append(f"{PREFIX}{name}: {problem}")

    provider = text("PROVIDER")
    from .providers import kinds  # the providers' registry, read when the settings are

    installed = kinds()
    if provider is not None and provider not in installed:
        fail("PROVIDER", f"one of {', '.join(installed)}, not {provider!r}")
        provider = None
    base_url = text("BASE_URL")
    if base_url is not None:
        try:
            base_url = check_base_url(base_url)
        except ValueError as error:
            fail("BASE_URL", str(error))
            base_url = None
    if provider == "openai_compatible" and base_url is None and text("BASE_URL") is None:
        fail("BASE_URL", "an OpenAI-compatible provider needs its base URL")
    allowed: list[str] = []
    for item in env.items(text("ALLOWED_BASE_URLS") or ""):
        try:
            allowed.append(check_base_url(item))
        except ValueError as error:
            fail("ALLOWED_BASE_URLS", str(error))
    features: frozenset[str] | None = None
    given = text("FEATURES")
    if given is not None:
        listed = env.items(given)
        unknown = [item for item in listed if item not in FEATURES]
        if unknown:
            fail("FEATURES", f"{', '.join(unknown)} isn't a feature: list some of {', '.join(FEATURES)}")
        features = frozenset(item for item in listed if item in FEATURES)
    share = text("SHARE")
    if share is not None and share not in ("all", "none"):
        fail("SHARE", f"all or none, not {share!r}")
        share = None
    proposal_url = text("PROPOSAL_URL")
    if proposal_url is not None and "{id}" not in proposal_url:
        fail("PROPOSAL_URL", "it must hold {id}, where the proposal's id goes")
        proposal_url = None
    private = False
    if (flag_text := text("PRIVATE_NETWORKS")) is not None:
        try:
            private = env.flag(flag_text)
        except ValueError as error:
            fail("PRIVATE_NETWORKS", str(error))
    turn = 180
    if (turn_text := text("TURN_SECONDS")) is not None:
        low, high = _TURN_RANGE
        if not turn_text.isdigit() or not low <= int(turn_text) <= high:
            fail("TURN_SECONDS", f"a whole number of seconds, {low} to {high}, under the job lease")
        else:
            turn = int(turn_text)
    key = text("API_KEY", secret=True)
    if problems:
        raise PluginError("the AI plugin's settings are wrong:\n" + "\n".join(f"- {p}" for p in problems))
    return AiEnvironment(
        provider=provider,
        api_key=key,
        model=text("MODEL"),
        base_url=base_url,
        private_networks=private,
        allowed_base_urls=tuple(allowed),
        features=features,
        share=share,  # type: ignore[arg-type]  # checked above
        proposal_url=proposal_url,
        turn_seconds=turn,
    )
