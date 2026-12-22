"""`deploy/compose/` against what a deployment relies on: the app published on 127.0.0.1
only and run hardened, the PostgreSQL override with its own image and a URL that can't be forgotten, no secret in any
file, and `.env.example` naming every setting the guide's table names, but the four the image sets."""

import asyncio
import re
from pathlib import Path
from typing import Any

import pytest
import yaml
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

from open_scheduler.server import SettingsError
from open_scheduler_app.settings import read_app_settings

REPO = Path(__file__).resolve().parents[3]
COMPOSE = REPO / "deploy" / "compose"
GUIDE = REPO / "docs" / "self-hosting.md"
NAME = re.compile(r"\bOPEN_SCHEDULER_[A-Z0-9_]+\b")
ASSIGNED = re.compile(r"^#? ?(OPEN_SCHEDULER_[A-Z0-9_]+)=(.*)$", re.MULTILINE)
IMAGE_SETS = {f"OPEN_SCHEDULER_{name}" for name in ("HOST", "PORT", "DATA_DIR", "DATABASE_URL_DEFAULT")}
SECRETS = (
    "SECRET_KEY",
    "SECRET_KEY_OLD",
    "SETUP_CODE",
    "SMTP_PASSWORD",
    "DATABASE_URL",
    "OIDC_PROVIDERS",
    "S3_SECRET_ACCESS_KEY",
)


def load(name: str) -> dict[str, Any]:
    return yaml.safe_load((COMPOSE / name).read_text(encoding="utf-8"))


def app(name: str) -> dict[str, Any]:
    return load(name)["services"]["app"]


def published(service: dict[str, Any]) -> list[str]:
    return [str(port) for port in service.get("ports", [])]


def test_the_project_has_its_own_name() -> None:
    """Else Compose names it after the folder, `compose`, and its volumes `compose_data`."""
    assert load("compose.yaml")["name"] == "open-scheduler"


@pytest.mark.parametrize("name", ["compose.yaml", "compose.postgres.yaml", "compose.mail.yaml"])
def test_every_published_port_is_on_localhost_only(name: str) -> None:
    for service, settings in load(name)["services"].items():
        for port in published(settings):
            assert port.startswith("127.0.0.1:"), (name, service, port)


def test_the_app_runs_hardened() -> None:
    service = app("compose.yaml")
    assert service["read_only"] is True
    assert service["cap_drop"] == ["ALL"]
    assert service["security_opt"] == ["no-new-privileges:true"]
    assert service["tmpfs"] == ["/tmp"]
    assert service["stop_grace_period"] == "75s"  # the app drains for 30 s, then finishes its jobs
    assert service["volumes"] == ["data:/data"]
    assert "data" in load("compose.yaml")["volumes"]
    assert service["ports"] == ["127.0.0.1:${APP_PORT:-8080}:8080"]
    assert service["env_file"] == [{"path": ".env", "required": False}]
    assert service["build"]["dockerfile"] == "deploy/app/Dockerfile"


def test_the_public_url_follows_the_port() -> None:
    """Changing `APP_PORT` alone keeps the app's origin check right: the default URL names the same port."""
    url = app("compose.yaml")["environment"]["OPEN_SCHEDULER_PUBLIC_URL"]
    assert url == "${OPEN_SCHEDULER_PUBLIC_URL:-http://localhost:${APP_PORT:-8080}}"


def test_the_postgresql_override_has_its_own_image_and_a_url_that_cant_be_forgotten() -> None:
    files = load("compose.postgres.yaml")
    service = files["services"]["app"]
    assert service["image"] == "open-scheduler-app:local-postgres"
    assert app("compose.yaml")["image"] == "open-scheduler-app:local"
    assert service["build"]["args"] == {"EXTRAS": "postgres"}
    url = service["environment"]["OPEN_SCHEDULER_DATABASE_URL"]
    assert url.startswith("postgresql+psycopg://open_scheduler:${POSTGRES_PASSWORD:?"), url
    assert url.endswith("}@db:5432/open_scheduler"), url
    assert service["depends_on"] == {"db": {"condition": "service_healthy"}}
    db = files["services"]["db"]
    assert db["image"].startswith("postgres:17")
    assert db["environment"]["POSTGRES_PASSWORD"].startswith("${POSTGRES_PASSWORD:?")
    assert "ports" not in db
    assert db["healthcheck"]["test"][:2] == ["CMD", "pg_isready"]
    # Over TCP: the image's first-start server answers on its socket only, while it runs the init and before it
    # restarts; a socket check passed then, and the app met "the database system is starting up".
    assert db["healthcheck"]["test"][2:4] == ["-h", "127.0.0.1"]


def test_the_mail_override_points_the_app_at_mailpit() -> None:
    files = load("compose.mail.yaml")
    environment = files["services"]["app"]["environment"]
    assert environment["OPEN_SCHEDULER_SMTP_HOST"] == "mail"
    assert str(environment["OPEN_SCHEDULER_SMTP_PORT"]) == "1025"
    assert environment["OPEN_SCHEDULER_SMTP_SECURITY"] == "none"
    assert environment["OPEN_SCHEDULER_SMTP_FROM"].endswith(".test>")
    assert files["services"]["mail"]["image"].startswith("axllent/mailpit:")


@pytest.mark.parametrize("name", ["compose.yaml", "compose.postgres.yaml", "compose.mail.yaml", ".env.example"])
def test_no_file_holds_a_secret(name: str) -> None:
    text = (COMPOSE / name).read_text(encoding="utf-8")
    for secret in SECRETS:
        for match in re.finditer(rf"OPEN_SCHEDULER_{secret}(?:_FILE)?[ \t]*[:=][ \t]*(\S*)", text):
            value = match.group(1)
            interpolated = value.startswith(("${", "postgresql+psycopg://open_scheduler:${"))
            assert value == "" or interpolated, (name, match.group(0))
    assert re.search(r"^POSTGRES_PASSWORD=\S", text, re.MULTILINE) is None, name


def example() -> str:
    return (COMPOSE / ".env.example").read_text(encoding="utf-8")


def guide_settings() -> set[str]:
    section = GUIDE.read_text(encoding="utf-8").split("\n## Settings\n", 1)[1].split("\n## ", 1)[0]
    rows = [line for line in section.splitlines() if line.startswith("| `OPEN_SCHEDULER_")]
    return {name for row in rows for name in NAME.findall(row)}


def test_the_example_names_every_setting_of_the_guide_but_the_images_four() -> None:
    assigned = {name for name, _ in ASSIGNED.findall(example())}
    expected = guide_settings() - IMAGE_SETS
    assert expected - assigned == set()
    assert assigned & IMAGE_SETS == set()


def test_the_example_says_what_the_image_sets() -> None:
    text = example()
    assert all(f"OPEN_SCHEDULER_{name}" in text for name in ("HOST", "PORT", "DATA_DIR", "DATABASE_URL_DEFAULT"))
    assert "isn't logged" in text  # a setup code given here never is


def test_the_example_has_compose_names_first() -> None:
    text = example()
    first = ASSIGNED.search(text)
    assert first is not None
    assert text.index("APP_PORT=") < text.index("POSTGRES_PASSWORD=") < first.start()
    assert f"OPEN_SCHEDULER_FORWARDED_ALLOW_IPS={DOCKER_NETWORKS}" in text  # the proxy on the host, with its sentence


# Docker's own networks (its default address pools): a proxy on the host reaches the container from its network's
# gateway, such as 172.17.0.1 or 172.18.0.1, and so does a proxy in a container beside the app.
DOCKER_NETWORKS = "172.16.0.0/12,192.168.0.0/16"


def client_seen(trusted: tuple[str, ...], forwarded_for: str, peer: str) -> str:
    """The client address the app's server (uvicorn's proxy headers, as serve.py starts it) gives a request from
    `peer` carrying `forwarded_for`."""
    seen: dict[str, str] = {}

    async def app(scope: Any, receive: Any, send: Any) -> None:
        seen["client"] = scope["client"][0]

    scope = {
        "type": "http",
        "client": (peer, 5555),
        "scheme": "http",
        "headers": [(b"x-forwarded-for", forwarded_for.encode())],
    }
    asyncio.run(ProxyHeadersMiddleware(app, trusted_hosts=list(trusted))(scope, None, None))  # type: ignore[arg-type]
    return seen["client"]


def test_the_proxy_the_example_trusts_can_t_be_told_a_client_s_own_address() -> None:
    """Security review L3: `*` took the leftmost `X-Forwarded-For`, the one a client writes when a proxy appends its
    peer (nginx's `$proxy_add_x_forwarded_for`), and let anything that reaches the port choose its address, and with it
    the throttles and the logs. Docker's networks instead: the app reads the header from the right, past them."""
    found = re.search(r"^# OPEN_SCHEDULER_FORWARDED_ALLOW_IPS=(\S+)$", example(), re.MULTILINE)
    assert found is not None
    settings = read_app_settings({"OPEN_SCHEDULER_DATA_DIR": "/data", "OPEN_SCHEDULER_FORWARDED_ALLOW_IPS": found[1]})[
        0
    ]
    trusted = settings.engine.forwarded_allow_ips
    for proxy in ("172.17.0.1", "172.18.0.1", "192.168.16.1"):  # the default bridge's gateway, a project network's
        assert client_seen(trusted, "198.51.100.1, 203.0.113.7", proxy) == "203.0.113.7", proxy
        assert client_seen(trusted, "203.0.113.7", proxy) == "203.0.113.7", proxy
    assert client_seen(trusted, "198.51.100.1", "203.0.113.50") == "203.0.113.50"  # anyone else: never trusted
    assert "*" not in trusted


@pytest.mark.parametrize("page", [GUIDE, COMPOSE / "README.md", COMPOSE / ".env.example"], ids=lambda page: page.name)
def test_no_page_suggests_trusting_every_address(page: Path) -> None:
    text = page.read_text(encoding="utf-8")
    assert "FORWARDED_ALLOW_IPS=*" not in text, page
    assert DOCKER_NETWORKS in text, page


def test_mailpit_says_it_is_for_trying_the_app_only() -> None:
    """It keeps every email, password-reset links included, in an inbox without a password."""
    text = (COMPOSE / "compose.mail.yaml").read_text(encoding="utf-8")
    header = " ".join(text.split("\nservices:\n", 1)[0].replace("#", " ").split())
    assert "For trying the app only, never in production" in header
    assert "for trying the app only" in (COMPOSE / "README.md").read_text(encoding="utf-8")


def test_every_name_in_the_example_is_read() -> None:
    def unknown(name: str) -> bool:
        try:
            problems = read_app_settings({"OPEN_SCHEDULER_DATA_DIR": "/data", name: "x"})[1]
        except SettingsError as error:
            problems = error.problems
        return any(f"{name} isn't" in problem for problem in problems)

    named = set(NAME.findall(example())) - IMAGE_SETS
    assert named and [name for name in sorted(named) if unknown(name)] == []


def test_the_example_suggests_naming_the_postgresql_override_once() -> None:
    """On PostgreSQL, a `docker compose up` that forgets `-f compose.postgres.yaml` starts an empty
    SQLite app beside the data. COMPOSE_FILE in `.env` names both files for every command; the files exist."""
    found = re.search(r"^# COMPOSE_FILE=(\S+)$", example(), re.MULTILINE)
    assert found is not None
    assert found[1].split(":") == ["compose.yaml", "compose.postgres.yaml"]
    assert all((COMPOSE / name).is_file() for name in found[1].split(":"))


def test_the_example_assigns_nothing_live() -> None:
    """Every setting is commented: copied as it is, `.env` changes nothing but compose's own names."""
    assert re.search(r"^OPEN_SCHEDULER_", example(), re.MULTILINE) is None


def test_the_example_warns_that_compose_reads_a_dollar_sign() -> None:
    """Compose interpolates `.env`: `pa$word` arrives as `pa`, with only a warning."""
    assert "$$" in example() and "single quotes" in example()


def test_a_published_image_replaces_the_build_and_the_image_name() -> None:
    """Replacing `build:` with `image:` left two `image:` keys, which Compose refuses."""
    for text in ((COMPOSE / "compose.yaml").read_text(encoding="utf-8"), GUIDE.read_text(encoding="utf-8")):
        flat = " ".join(text.replace("#", " ").split())
        assert "replace `build:`" not in flat
        assert "remove `build:`" in flat.lower() or "delete `build:`" in flat.lower(), flat[:200]
