"""`docs/self-hosting.md` against the code: every `OPEN_SCHEDULER_*` name the page gives is one
the app reads, every setting the app reads is on the page, and every `open-scheduler app|admin …` command it gives is
registered. The app's own test, so the library's never imports the app."""

import re
from pathlib import Path

import pytest

from open_scheduler.cli import CliCommands
from open_scheduler.server import SettingsError
from open_scheduler_app.cli import extend
from open_scheduler_app.settings import describe, read_app_settings

PAGE = Path(__file__).resolve().parents[3] / "docs" / "self-hosting.md"
NAME = re.compile(r"\bOPEN_SCHEDULER_[A-Z0-9_]+\b")
COMMAND = re.compile(r"\bopen-scheduler ((?:app|admin) [a-z][a-z0-9-]*)")
BASE = {"OPEN_SCHEDULER_DATA_DIR": "/srv/open-scheduler"}


def answers(name: str) -> list[str]:
    try:
        return read_app_settings({**BASE, name: "x"})[1]
    except SettingsError as error:
        return error.problems


def test_every_setting_on_the_page_is_read() -> None:
    named = set(NAME.findall(PAGE.read_text(encoding="utf-8")))
    unknown = [name for name in sorted(named) if any(f"{name} isn't" in text for text in answers(name))]
    assert unknown == []


def test_every_setting_the_app_reads_is_on_the_page() -> None:
    text = PAGE.read_text(encoding="utf-8")
    settings = read_app_settings(BASE)[0]
    missing = [name for name, _ in describe(settings) if f"`{name}`" not in text]
    assert missing == []


def test_every_command_on_the_page_is_registered() -> None:
    commands = CliCommands()
    extend(commands)
    registered = {" ".join(command.path) for command in commands.commands}
    given = set(COMMAND.findall(PAGE.read_text(encoding="utf-8")))
    assert given and given <= registered, given - registered
    assert registered <= given, registered - given  # and the page shows them all


def test_the_proxy_must_set_the_forwarded_header_itself() -> None:
    """A proxy that passes on a client's own `X-Forwarded-For` lets the client choose its address, and
    with it the throttling keys its guesses count against. The page says to set the header in the proxy."""
    page = PAGE.read_text(encoding="utf-8")
    section = page.split("## Throttling", 1)[1].split("\n## ", 1)[0]
    assert "proxy_set_header X-Forwarded-For $remote_addr" in section
    assert all(len(line) <= 120 for line in section.splitlines())


PART_D = {
    "## Second factor": (
        "POST /api/app/v1/me/totp",
        "recovery code",
        "`require_2fa`",
        "second_factor.setup_required",
        "`checks_second_factor`",
        "they aren't deleted",
        "`open-scheduler admin disable-2fa --email E`",
    ),
    "## API tokens": (
        "POST /api/app/v1/me/tokens",
        "Authorization: Bearer",
        "read-only",
        "`token_max_days`",
        "token.session_required",
        "DELETE /api/app/v1/me/tokens/{id}",
    ),
    "## Administering an organization": (
        "/api/app/v1/organization/members",
        "/api/app/v1/organization/groups",
        "/api/app/v1/organization/invitations",
        "/link",
        "only what they hold",
        "403 `forbidden`",
        "403 `invitation.not_allowed`",
        "member.last_admin",
        "/api/app/v1/instance/organizations/{id}/owner",
    ),
    "## The instance admin": (
        "PATCH /api/app/v1/instance",
        "`auto_join_domains`",
        "verification.sign_in_required",
        "revoked",
        "/reset-link",
        "DELETE /api/app/v1/instance/users/{id}",
        "bookings keep",
        "reauth.required",
    ),
}


def test_the_page_explains_the_second_factor_tokens_and_administration() -> None:
    """Each of part D's sections is on the page, with what a self-hoster needs from it."""
    page = PAGE.read_text(encoding="utf-8")
    for heading, phrases in PART_D.items():
        assert f"\n{heading}\n" in page, heading
        section = page.split(f"\n{heading}\n", 1)[1].split("\n## ", 1)[0]
        assert [phrase for phrase in phrases if phrase not in section] == [], heading
        assert all(len(line) <= 120 for line in section.splitlines()), heading


PART_E = {
    "## Email (SMTP)": (
        "/api/app/v1/instance/smtp",
        "POST /api/app/v1/instance/smtp/test",
        "smtp.environment",
        "smtp.off",
        "/reset-link",
        "`SMTPUTF8`",
        "1, 10 and 60 minutes",
    ),
    "## Notification preferences": ("/api/app/v1/me/notifications", "`email.email`", "`inbox`"),
    "## Signing in with OIDC": (
        "/api/app/v1/auth/oidc/<slug>/callback",
        "`OPEN_SCHEDULER_OIDC_PROVIDERS`",
        "/api/app/v1/instance/oidc-providers",
        "`email_verified_claim`",
        "`xms_edov`",
        "`link_by_email`",
        "POST /api/app/v1/auth/oidc/link",
        "identity.last_way",
        "reauth.needs_provider",
        "`checks_second_factor`",
        "`sync_groups`",
        "group.synced",
        "`OPEN_SCHEDULER_THROTTLE_OIDC`",
        "`auth_time`",
        "Google supports neither",
        "### Keycloak",
        "### Authentik",
        "### Microsoft Entra ID",
        "### Google",
    ),
    "## Offboarding": ("disable", "`OPEN_SCHEDULER_SESSION_MAX`"),
}


def test_the_page_explains_email_and_signing_in_with_oidc() -> None:
    """Each of part E's sections is on the page, with what a self-hoster needs from it."""
    page = PAGE.read_text(encoding="utf-8")
    for heading, phrases in PART_E.items():
        assert f"\n{heading}\n" in page, heading
        section = page.split(f"\n{heading}\n", 1)[1].split("\n## ", 1)[0]
        assert [phrase for phrase in phrases if phrase not in section] == [], heading
        assert all(len(line) <= 120 for line in section.splitlines() if not line.startswith("|")), heading


PART_F = {
    "## The web app": (
        "`just app`",
        "`just app-web`",
        "web_dist",
        "http://localhost:5173",
        "DEV0-DEV0-DEV0-DEV0",
        "`just e2e-app`",
        "/setup",
    ),
}


def test_the_page_explains_the_web_app() -> None:
    """The web app's section says how it's served, built and tried out."""
    page = PAGE.read_text(encoding="utf-8")
    for heading, phrases in PART_F.items():
        assert f"\n{heading}\n" in page, heading
        section = page.split(f"\n{heading}\n", 1)[1].split("\n## ", 1)[0]
        assert [phrase for phrase in phrases if phrase not in section] == [], heading
        assert all(len(line) <= 120 for line in section.splitlines() if not line.startswith("|")), heading


PART_G = {
    "## Administering an organization": (
        "/o/<organization>/admin",
        "Administration",
        "Add missing preset roles",
        "<plugin>.permission.<rest>",
        "You can only give or take away what you hold yourself",
        "member.last_admin",
        "Disabled members leave the group",
        "a provider syncs",
    ),
    "## The instance admin": (
        "/admin/settings",
        "/admin/users",
        "Instance administration",
        "reauth.required",
        "Replaced by the environment",
        "shown once",
        "instance.last_admin",
    ),
}


def test_the_page_explains_the_admin_screens() -> None:
    """The two admin sections say where their screens are, who sees them and what they do."""
    page = PAGE.read_text(encoding="utf-8")
    for heading, phrases in PART_G.items():
        assert f"\n{heading}\n" in page, heading
        section = page.split(f"\n{heading}\n", 1)[1].split("\n## ", 1)[0]
        assert [phrase for phrase in phrases if phrase not in section] == [], heading
        assert all(len(line) <= 120 for line in section.splitlines() if not line.startswith("|")), heading


PART_H1 = (
    "Its sections come in four groups",
    "**Products**",
    "Delete the product’s data",
    "Switch off",
    "**Advanced**",
    "holds the product",
    "**Workspaces**",
    "New workspace",
    "A template file",
    "Download template",
    "typing its name",
    "**Resource types**",
    "**Resources**",
    "**Calendars**",
    "Open around the clock",
    "Move to a weekday when it falls on a weekend",
    "**Integrations**",
    "**Webhooks**",
    "Signing secret",
    "Send a ping",
    "**Plugins**",
    "**Data**",
    "CSV exports are turned off on this server.",
)


def test_the_page_explains_the_scheduling_and_integration_screens() -> None:
    """An organization's screens name the Products, Advanced and Integrations groups (M10 spec §2.5) and what each of
    their sections does, with the labels the screens show."""
    page = PAGE.read_text(encoding="utf-8")
    section = page.split("\n## Administering an organization\n", 1)[1].split("\n## ", 1)[0]
    assert all(len(line) <= 120 for line in section.splitlines() if not line.startswith("|"))
    words = " ".join(section.split())
    assert [phrase for phrase in PART_H1 if phrase not in words] == []


PART_H2 = (
    "An admin of a workspace only",
    "only **Workspaces**",
    "**Settings**",
    "**Tree**",
    "Into …",
    "At the end",
    "**Booking types**",
    "**Quotas**",
    "Balances",
    "Compute usage again",
    "**Blocked periods**",
    "Whole days",
    "**Assignments**",
    "A group",
    "**Data**",
    "a workspace's settings panels",
    # `GET /api/v1/me` says only `tenant_admin`; a workspace's admins come from the workspaces' actions.
    "the workspaces' `actions` say where",
)


def test_the_page_explains_a_workspace_s_screens() -> None:
    """A workspace's own sections, what each does with the labels the screens show, and what an
    admin of a workspace only sees."""
    page = PAGE.read_text(encoding="utf-8")
    section = page.split("\n## Administering an organization\n", 1)[1].split("\n## ", 1)[0]
    assert all(len(line) <= 120 for line in section.splitlines() if not line.startswith("|"))
    words = " ".join(section.split())
    assert [phrase for phrase in PART_H2 if phrase not in words] == []


PART_I = {
    "## Docker": (
        "just app-image",
        "--build-arg EXTRAS=postgres",
        "psycopg is LGPL-3.0",
        "uid 10001",
        "chown 10001",
        "--read-only",
        "`/data`",
        "`OPEN_SCHEDULER_HOST`",
        "`OPEN_SCHEDULER_PORT`",
        "`OPEN_SCHEDULER_DATA_DIR`",
        "`OPEN_SCHEDULER_DATABASE_URL_DEFAULT`",
        "`/readyz`",
        "just app-smoke",
    ),
    "## Docker Compose": (
        "Compose 2.24 or later",
        "docker compose up -d --build",
        "docker compose logs app",
        "the last one",  # a setup code, when the app restarted before setup
        "Open `localhost`, not `127.0.0.1`",
        "compose.postgres.yaml",
        "compose.mail.yaml",
        "`POSTGRES_PASSWORD`",
        "Caddy",
        "reverse_proxy 127.0.0.1:8080",
        "`OPEN_SCHEDULER_FORWARDED_ALLOW_IPS=172.16.0.0/12,192.168.0.0/16`",
        "**Backups.**",
        "pg_dump",
        "**Upgrades.**",
        "the database is newer than this engine",
        "`ghcr.io/open-scheduler-hq/open-scheduler:<version>`",
        "just app-compose",
    ),
    "## Kubernetes (Helm)": (
        "helm install",
        "oci://ghcr.io/open-scheduler-hq/charts/open-scheduler --version <version>",  # a release's
        "helm install scheduler deploy/helm/open-scheduler",  # an unreleased version, from a checkout
        "helm upgrade",
        "`publicUrl`",
        "--build-arg EXTRAS=postgres",
        "`worker.enabled`",
        "`migrations.job`",
        "`database.existingSecret`",
        "`existingSecret`",
        "`secretKey`",
        "`setupCode`",
        "GitOps",
        "jsonpath='{.data.setupCode}'",
        "`helm.sh/resource-policy: keep`",
        "`forwardedAllowIps`",
        "network storage",
        "PgBouncer",
        "transaction mode",
        "[Memory](#memory)",
        "just helm-check",
    ),
}


def section_of(page: str, heading: str) -> str:
    assert f"\n{heading}\n" in page, heading
    return page.split(f"\n{heading}\n", 1)[1].split("\n## ", 1)[0]


def test_the_page_explains_docker_compose_and_kubernetes() -> None:
    """The image, Compose and the Helm chart, each in its own section."""
    page = PAGE.read_text(encoding="utf-8")
    for heading, phrases in PART_I.items():
        section = section_of(page, heading)
        words = " ".join(section.split())
        assert [phrase for phrase in phrases if phrase not in section and phrase not in words] == [], heading
        assert all(len(line) <= 120 for line in section.splitlines() if not line.startswith("|")), heading


def test_the_banner_no_longer_promises_part_i() -> None:
    banner = " ".join(PAGE.read_text(encoding="utf-8").split("\n\n", 2)[1].replace("\n>", " ").split())
    assert "part I" not in banner and "Docker" in banner, banner


JUST = re.compile(r"\bjust ([a-z][a-z0-9-]*)")
RECIPE = re.compile(r"^([a-z][a-z0-9-]*)(?:[ \t][^:\n]*)?:(?!=)", re.MULTILINE)


def test_every_just_recipe_the_docs_name_exists() -> None:
    recipes = set(RECIPE.findall((REPO / "justfile").read_text(encoding="utf-8")))
    for path in (PAGE, *DEPLOY_PAGES):
        named = set(JUST.findall(path.read_text(encoding="utf-8")))
        assert named - recipes == set(), path


REPO = PAGE.parents[1]
CHART = REPO / "deploy" / "helm" / "open-scheduler"
DEPLOY_PAGES = (
    REPO / "deploy" / "app" / "README.md",
    REPO / "deploy" / "compose" / "README.md",
    CHART / "README.md",
)
VALUE = re.compile(r"`([a-z][A-Za-z]*(?:\.[a-z][A-Za-z]*)+)`")  # a dotted path, such as `image.repository`
TOP = ("publicUrl", "existingSecret", "replicaCount", "forwardedAllowIps")


def test_every_value_the_docs_name_is_in_the_chart() -> None:
    import yaml

    values = yaml.safe_load((CHART / "values.yaml").read_text(encoding="utf-8"))
    for text in (
        section_of(PAGE.read_text(encoding="utf-8"), "## Kubernetes (Helm)"),
        (CHART / "README.md").read_text(),
    ):
        for path in VALUE.findall(text):
            if path.startswith(("helm.sh", "app.kubernetes")) or path.endswith((".yaml", ".md", ".sh", ".com")):
                continue
            node = values
            for part in path.split("."):
                assert isinstance(node, dict) and part in node, path
                node = node[part]
        assert all(f"`{name}`" in text for name in TOP), [name for name in TOP if f"`{name}`" not in text]


BUILD_TAG = re.compile(r"docker build [^`\n]*-t (\S+)")
RUN_IMAGE = re.compile(r"^docker run (?:[^\n]*\\\n)*[^\n]*", re.MULTILINE)  # the command with its continued lines


@pytest.mark.parametrize("page", [PAGE, REPO / "deploy" / "app" / "README.md"], ids=lambda page: page.parent.name)
def test_the_image_the_docs_build_is_the_one_they_run(page: Path) -> None:
    """`docker build -t open-scheduler-app`, then `docker run … open-scheduler-app:dev`: no such image. A page whose
    command starts the published image names the built one to start in its place."""
    text = page.read_text(encoding="utf-8")
    words = " ".join(text.split())
    run = " ".join(RUN_IMAGE.findall(text))
    tags = BUILD_TAG.findall(text)
    assert tags and run
    for tag in tags:
        in_place = "ghcr.io/open-scheduler-hq/open-scheduler:" in run and (
            f"start `{tag}` in place of the published image" in words
        )
        runs = re.search(rf"\s{re.escape(tag)}(\s|$)", run)
        assert runs or in_place, f"{tag} is built, but the run starts another image"


def test_the_chart_s_quick_start_says_how_to_install_an_unreleased_version() -> None:
    """No release has published that version's image: it's built and named."""
    readme = (CHART / "README.md").read_text(encoding="utf-8")
    quick_start = readme.split("\n## ", 1)[0]
    assert "image.repository" in quick_start and "just app-image" in quick_start


@pytest.mark.parametrize("page", [PAGE, CHART / "README.md"], ids=lambda page: page.parent.name)
def test_moving_to_an_existing_secret_keeps_the_key(page: Path) -> None:
    """A new key for an installation that runs makes the app refuse its database."""
    text = page.read_text(encoding="utf-8")
    assert "jsonpath='{.data.secretKey}'" in text, page


def test_the_page_explains_the_start_page_and_the_sample_company() -> None:
    """M10 spec §8: after setup, the start page (the company, the products, people) resumed after a reload; the sample
    company apart from one's own; the templates under Advanced; and the engine image with the packs added in a `FROM`
    of one's own (M8 spec §12)."""
    page = PAGE.read_text(encoding="utf-8")
    section = page.split("\n## Products and sample data\n", 1)[1].split("\n## ", 1)[0]
    words = " ".join(section.split())
    for phrase in (
        "Set up your organization",
        "time zone",
        "Later",
        "a reload",
        "Try it with sample data",
        "Sample company",
        "Admin → Products",
        "New workspace",
        "Add the template’s sample bookings",  # as the form says it
        "FROM ghcr.io/open-scheduler-hq/open-scheduler-engine",
        "pip install open-scheduler-products==<version>",
        "a version that isn't released yet",  # it isn't on PyPI: from a checkout
        "docs/developers/templates.md",
    ):
        assert phrase in words, phrase


def test_the_page_points_to_the_ai_guide_with_its_settings() -> None:
    """The AI plugin's variables (its own, so `describe` doesn't list them), the proxy, rotation."""
    from open_scheduler_ai.environment import _NAMES, PREFIX  # pyright: ignore[reportPrivateUsage]

    page = PAGE.read_text(encoding="utf-8")
    section = page.split("## AI", 1)[1].split("\n## ", 1)[0]
    assert "(ai.md)" in section
    missing = [f"{PREFIX}{name}" for name in sorted(_NAMES) if f"`{PREFIX}{name}`" not in section]
    assert missing == []
    for words in ("`HTTPS_PROXY`", "open-scheduler app rotate-secrets", "Instance → AI"):
        assert words in section, words
