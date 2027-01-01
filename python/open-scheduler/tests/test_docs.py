"""The Python examples in docs/getting-started.md run as written: in order, in one namespace (spec §9).

A `print(...)` in an example carries its output as a comment on the same line, and the output must match.
"""

import re
from pathlib import Path

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from sqlalchemy import create_engine

from open_scheduler.storage import migrate

GUIDE = Path(__file__).resolve().parents[3] / "docs" / "getting-started.md"
README = GUIDE.parents[1] / "README.md"
PYTHON_BLOCK = re.compile(r"^```python\n(.*?)^```", re.DOTALL | re.MULTILINE)
PRINT_WITH_OUTPUT = re.compile(r"^\s*print\(.*\)  # (.*)$", re.MULTILINE)
# The line right above the example of mounting the API, in the guide and in the README.
EMBEDDING_MARKER = "<!-- The embedding example: python/open-scheduler/tests/test_docs.py runs it and calls it. -->"


def test_the_getting_started_examples_run(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    blocks = PYTHON_BLOCK.findall(GUIDE.read_text(encoding="utf-8"))
    assert len(blocks) == 42, (
        "expected the examples for migrations, mounting, your own engine, calls without HTTP, the engine alone, "
        "calendars, booking rules, rules across resources, approvals, quotas, approval in stages, substitutes, "
        "carry-over and pro-rating, bridge days, handover, files and pictures, staffing, series, the two on "
        "permissions, privacy, the two on events, "
        "webhooks, the five on plugins (one widening a decision, one with events of its own), "
        "the two on exporting, templates, "
        "anchored dates and parameter defaults, "
        "the four on service mode, the engine "
        "under another server, the workspace's views, and the three on building an app (commands, the server in "
        "pieces, purging)"
    )
    monkeypatch.chdir(tmp_path)  # the examples use sqlite:///scheduler.db, a file in the working directory
    monkeypatch.setenv("SESSION_SECRET", "a secret for the tests only")  # the mounting example signs its cookie
    namespace: dict[str, object] = {"__name__": "getting_started"}
    for number, block in enumerate(blocks, 1):
        exec(compile(block, f"{GUIDE.name}, Python example {number}", "exec"), namespace)
        printed = capsys.readouterr().out.splitlines()
        assert printed == PRINT_WITH_OUTPUT.findall(block), f"Python example {number} printed something else"


def _embedding_example(path: Path) -> str:
    """The Python example right under `EMBEDDING_MARKER` in `path`."""
    text = path.read_text(encoding="utf-8")
    assert text.count(EMBEDDING_MARKER) == 1, f"{path.name} marks its embedding example once"
    found = PYTHON_BLOCK.match(text.split(EMBEDDING_MARKER, 1)[1].lstrip("\n"))
    assert found, f"{path.name}: the embedding example comes right after its marker"
    return found.group(1)


@pytest.mark.parametrize("path", [GUIDE, README], ids=["getting-started", "README"])
def test_the_embedding_example_answers_as_the_docs_say(
    path: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Copied as it stands, the example answers 401 to a caller nobody signed in, and serves one the login did."""
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("SESSION_SECRET", "a secret for the tests only")
    engine = create_engine("sqlite:///scheduler.db")
    migrate(engine)  # "Create the tables" comes first in both
    engine.dispose()
    namespace: dict[str, object] = {"__name__": "embedding_example"}
    exec(compile(_embedding_example(path), f"{path.name}, the embedding example", "exec"), namespace)
    app = namespace["app"]
    assert isinstance(app, FastAPI)

    @app.post("/login", status_code=204)  # the host's own login, which the example leaves to it
    def login(request: Request) -> None:
        request.session["user_id"] = "alice"

    with TestClient(app) as client:
        assert client.get("/scheduler/v1/workspaces").status_code == 401
        assert client.post("/login").status_code == 204
        signed_in = client.get("/scheduler/v1/workspaces")
        assert signed_in.status_code == 200, signed_in.text


def test_the_guide_tells_hosts_what_the_spec_asks_it_to() -> None:
    guide = GUIDE.read_text(encoding="utf-8")
    assert "SameSite=Lax" in guide  # spec §5.1: with JSON-only bodies, this stops cross-site form posts
    assert "only trusted plugins" in guide  # spec §4.8
    assert "PRAGMA foreign_keys" in guide  # a host's own SQLite engine needs it for the tenant foreign keys
    assert "link people's rows to their users" in guide  # M3 spec §2.3, before giving them `member`
    assert "roles bootstrap --url" in guide  # M3 spec §3.4: how the first owner comes in
    assert "allow the new ones as later milestones add them" in guide  # M3 spec §3.1
    assert "Plugins receive everything" in guide  # M3 spec §4.4: privacy doesn't reach into the host's own code
    assert "order them by the event's `seq`" in guide  # M3 spec §7.5: deliveries aren't ordered
    assert "webhooks_allow_private_networks=True" in guide  # M3 spec §7.6: a receiver on your own network
    assert "open-scheduler worker" in guide and "run_jobs=False" in guide  # M3 spec §7.2: a worker of its own


def test_the_guide_tells_plugin_authors_what_the_m4_spec_asks_it_to() -> None:
    guide = GUIDE.read_text(encoding="utf-8")
    assert "## 13. Plugins" in guide
    assert "run the same plugins in every process" in guide  # M4 spec §2.3
    assert "inside your `session.write()` join it" in guide  # M4 spec §13.3: the services join an open write
    assert "`session.savepoint()`" in guide and "Another session's calls inside yours raise" in guide
    assert "queues no jobs for its handlers" in guide  # M4 spec §19: what a process without the plugin does
    assert "--plugin MODULE:ATTRIBUTE" in guide and "OPEN_SCHEDULER_PLUGINS" in guide  # M4 spec §2.3: the commands
    assert "disabled_plugins=" in guide and "unavailable(hooks)" in guide  # M4 spec §2.3
    assert "POST /v1/roles/presets" in guide and "catches up" in guide  # M4 spec §5.2
    assert "answer the plugin's actions yourself" in guide  # M4 spec §5.3: a host with its own `authorize`
    assert "two plugins can still feed each other" in guide  # M4 spec §4.2
    assert "ON DELETE CASCADE" in guide  # M4 spec §6
    assert "db downgrade --plugin <name> base" in guide  # M4 spec §6: before uninstalling
    assert "plugin_migrations/0001_comments.py" in guide  # the demo plugin's files, linked
    assert "experimental during 0.x" in guide  # M4 spec §2.2


def test_the_guide_tells_plugin_authors_about_field_types_rule_kinds_and_texts() -> None:
    guide = " ".join(GUIDE.read_text(encoding="utf-8").split())  # a paragraph's line breaks are spaces
    assert "**Field types.**" in guide and "**Rule kinds.**" in guide and "**Messages.**" in guide  # M4 spec part B
    assert guide.count("at most 4 KiB") >= 2  # M4 spec §7 and §8: settings and params
    assert "a value of a plugin's type is JSON of at most 16 KiB" in guide  # as metadata is
    assert "field.type_unavailable" in guide and "rule.unavailable" in guide  # M4 spec §7, §8: a plugin that's gone
    assert "field.unknown_type" in guide and "rule.unknown_kind" in guide  # and editing its types
    assert "use `stored` to look only at what the change moves" in guide
    # When rules run: as the code decides (service/bookings.py), not on every update.
    assert "updates that change the times, resources or amounts, the type, or whom it's for" in guide
    assert "approving, declining and cancelling" in guide and "A rule sees no description or field values" in guide
    assert "on every check of a booking of the type" not in guide and "whom it's for or its status" not in guide
    # The params the core reads, and what reaches the person booking.
    assert "name other bookings only under `booking_ids`" in guide
    assert "`resource_name`" in guide and "a `quota_id` with a `subject`" in guide
    assert "falling back key by key" in guide  # M4 spec §9.2
    assert "a pattern of its own that one pass matches" in guide  # settings are an admin's input
    assert "`demo.ticket`" in guide and "`demo.weekdays`" in guide  # the demo plugin's, linked


def test_the_guide_tells_ui_plugin_authors_what_the_m4_spec_asks_it_to() -> None:
    guide = " ".join(GUIDE.read_text(encoding="utf-8").split())
    assert "**UI plugins.**" in guide  # M4 spec §10
    for point in ("`messages`", "`barText`", "`tooltipLines`", "`bookingActions`", "`toolbarActions`"):
        assert point in guide  # §10.2: the five points
    assert "`requires`" in guide and "only where `GET /v1/plugins` lists" in guide  # §10.1
    assert "**Text, not HTML.**" in guide and "skipped and logged once" in guide  # §10.2
    assert "a `label` is a message key" in guide  # §10.2
    assert "`allowed`" in guide and "`reload()`" in guide and "are copies" in guide  # the contexts
    assert "a key in the registry wins" in guide  # §9.3: the order of the catalogs
    assert "`<code>.<param>.<item>`" in guide  # §9.3: a list param's items
    assert "one registry per page" in guide  # the bundle and the package share `defaultRegistry`
    assert "src/demo_host/ui.js" in guide  # the demo's UI plugin, linked
    assert "asks again when it reloads" in guide  # a failed `GET /v1/plugins` keeps what the element had
    assert "never answer the dialog" in guide  # buttons a plugin puts in a dialog's body
    assert "never in place of a text the core has in that language" in guide  # English rewordings of core texts


def test_the_guide_tells_hosts_about_exporting_what_the_m4_spec_asks_it_to() -> None:
    guide = " ".join(GUIDE.read_text(encoding="utf-8").split())
    assert "## 14. Exporting" in guide
    for route in ("/v1/plugins/csv/bookings", "/v1/plugins/csv/resources", "/v1/plugins/csv/balances"):
        assert route in guide  # M4 spec §11.1
    for option in ("`locale`", "`headers=keys`", "`delimiter=semicolon`", "`decimal`", "`guard`", "`time_zone`"):
        assert option in guide  # §11.1
    assert "doesn't run it as a formula" in guide and "`csv.too_many_rows`" in guide  # §11.2, §11.5
    assert "shown once" in guide and "stored hashed" in guide and "busy/free" in guide  # §12.2, §12.5
    assert "`include_private`" in guide and "`workspace.view_private`" in guide  # §12.3
    assert "`IcsPlugin(allow_private=True)`" in guide  # §12.7: a host decides whether private data may leave
    assert "`get_user(tenant_id, user_id)`" in guide and "`AllowAll`" in guide  # §12.6
    assert "let `/v1/plugins/ics/f/` through" in guide  # §17: a host that wraps the mount in its own sign-in
    assert "keep your access logs private" in guide and "every few hours" in guide  # §18
    assert "`private_block_id(booking_id)`" in guide  # a plugin names a private block as the timeline does
    assert "`csv.export`" in guide and "`ics.subscribe`" in guide  # replacing the built-in buttons
    assert "Access-Control-Expose-Headers" in guide  # the file's name, from an API on another origin


def test_the_guide_tells_hosts_about_templates_what_the_m4_spec_asks_it_to() -> None:
    guide = " ".join(GUIDE.read_text(encoding="utf-8").split())
    assert "## 15. Templates" in guide
    sections = ("workspace", "calendars", "resource_types", "resources", "tree", "booking_types", "quotas")
    for section in (*sections, "blocked_periods", "assignments", "bookings"):
        assert f"`{section}`" in guide  # M4 spec §13.1
    for substitution in ('`{"$ref": "<ref>"}`', '`{"$param": "<key>"}`', "**Localized text**", '`{"$relative": '):
        assert substitution in guide  # §13.1: the four substitutions
    assert '`"format": 1`' in guide and "1 MiB" in guide and "1,000 items" in guide and "500 bookings" in guide
    assert "`templates()`" in guide and "`Template(name, document)`" in guide  # §13.4
    assert "`GET /v1/templates`" in guide and "`POST /v1/templates/apply`" in guide
    assert "`dry_run`" in guide and "`samples`" in guide and "in one write" in guide  # §13.3
    assert "left out with a warning" in guide  # samples, best effort
    assert "by `id` or `external_id`" in guide and "never with the `id` the item gives" in guide  # §13.2
    assert "`GET /v1/workspaces/{id}/template`" in guide and "`resources=true`" in guide  # §13.4
    assert "Never bookings" in guide and "allowances and grants" in guide  # what an export leaves out
    assert "the round trip" in guide


def test_the_guide_tells_hosts_about_the_form_what_the_m5_spec_asks() -> None:
    guide = " ".join(GUIDE.read_text(encoding="utf-8").split())
    assert "## 16. The elements" in guide
    section = guide[guide.index("## 16. The elements") : guide.index("## The REST API")]
    assert "`<os-booking-form>`" in section  # M5 spec §4
    for attribute in ("api-base", "workspace", "booking", "booking-type", "resources", "start", "end", "time-zone"):
        assert f"| `{attribute}` |" in section  # §4.1
    for prop in ("draft", "registry", "getHeaders", "readOnly", "context"):
        assert f"`{prop}`" in section
    for event in ("os-booking-saved", "os-booking-deleted", "os-close", "os-error"):
        assert f"`{event}`" in section
    assert "`fieldEditors`" in section and "`onChange(listener)`" in section  # §5.1, with an example
    assert "as JSON" in section  # §5.2: a field type without an editor
    assert "`GET /v1/me`" in section and "`include=actions`" in section  # §3.1, §3.2
    # The example answer has every field of `MeOut`, the user's groups too.
    assert '`{"user": {"id": "bob", "display_name": "Bob", "groups": [' in section
    for action in ("workspace.book_others", "workspace.approve", "workspace.override"):
        assert f"| `{action}` |" in guide  # §3.2: the list of actions gains them
    assert "hides those parts of the UI, and nothing more" in guide  # §3.2: what a strict `authorize` hides
    assert "`view_private`" in section  # §3.3


def test_the_guide_tells_hosts_about_series_in_the_form() -> None:
    guide = " ".join(GUIDE.read_text(encoding="utf-8").split())
    section = guide[guide.index("## 16. The elements") : guide.index("## The REST API")]
    assert "### Repeating bookings" in section  # M5 spec §7
    assert "| `series` |" in section  # the attribute that opens a series
    for event in ("os-series-saved", "os-series-deleted"):
        assert f"| `{event}` |" in section
    for words in ("If some dates collide", "Skip those dates", "Edit the series", "a new series"):
        assert words in section  # §7.2, §7.3
    rest = guide[guide.index("## The REST API") :]
    assert "`POST /v1/series?dry_run=true`" in rest and "`PATCH /v1/series/{id}?dry_run=true`" in rest  # §7.1
    assert "`series_allowed`" in rest  # §7.1


def test_the_guide_tells_hosts_about_filtering_and_views() -> None:
    guide = " ".join(GUIDE.read_text(encoding="utf-8").split())
    timeline = guide[guide.index("## 8. Put `<os-timeline>` on a page") : guide.index("## 9. Permissions")]
    assert "| `view` | `day`, `week`, `month` or `year` (section 16) |" in timeline  # M5 spec §10
    assert "| `controls` |" in timeline
    for event in ("os-view-change", "os-filter-change"):
        assert f"| `{event}` |" in timeline  # §2.1
    section = guide[guide.index("## 16. The elements") : guide.index("## The REST API")]
    assert "### Views, filtering and grouping" in section
    for words in ("Today", "Back", "Forward", "Woche 53, 2026", "at least 3 px", "400 days"):
        assert words in section  # §10
    for prop in ("filter", "groupBy"):
        assert f"`{prop}`" in section  # §8.2, §9
    for part in ("text?: string", "fields?: Record<string, string[]>", "bookingTypes?: string[]", "mine?: boolean"):
        assert part in section  # §8.1
    for words in ("Only mine", "Clear", "No <label>", "Expand all", "Collapse all", "a drop onto a group row"):
        assert words in section  # §8.2, §9


def test_the_guide_tells_hosts_about_the_calendar_and_the_list() -> None:
    guide = " ".join(GUIDE.read_text(encoding="utf-8").split())
    timeline = guide[guide.index("## 8. Put `<os-timeline>` on a page") : guide.index("## 9. Permissions")]
    for element in ("`<os-calendar>`", "`<os-list>`"):
        assert f"| {element} |" in timeline  # M5 spec §11, §12: the elements on offer
    assert "@open-scheduler/elements/calendar" in timeline
    assert "@bryntum/calendar-community" in timeline  # its optional peer
    section = guide[guide.index("## 16. The elements") : guide.index("## The REST API")]
    calendar = section[section.index("### The calendar") : section.index("### The list and the approvals inbox")]
    for attribute in ("view", "date", "resources", "time-zone", "controls", "live"):
        assert f"| `{attribute}` |" in calendar  # §11.1
    for words in ("`agenda`", "600 px", "os-resources-change", "exactly one", "all-day", "snaps back"):
        assert words in calendar  # §11.1, §11.2
    inbox = section[section.index("### The list and the approvals inbox") :]
    for attribute in ("from", "to", "status", "mine"):
        assert f"| `{attribute}` |" in inbox  # §12.1
    for words in ('status="requested"', "1,000", "90 days", "FilterBar", "Columns", "Created by", "os-view-change"):
        assert words in inbox  # §12.1, §12.2
    api = guide[guide.index("## The REST API") :]
    assert "include=allowed,users" in api  # §12.4
    assert "`get_user`" in api  # §12.5: where the names come from


def test_the_guide_tells_hosts_about_utilization() -> None:
    guide = " ".join(GUIDE.read_text(encoding="utf-8").split())
    timeline = guide[guide.index("## 8. Put `<os-timeline>` on a page") : guide.index("## 9. Permissions")]
    assert "| `utilization` |" in timeline  # M5 spec §14: the attribute
    assert "groupBy, utilization }" in timeline  # os-view-change's new field
    section = guide[guide.index("## 16. The elements") : guide.index("## The REST API")]
    utilization = section[section.index("### Utilization") : section.index("### The calendar")]
    for words in ("`utilization`", "aria-pressed", "14 px", "18 px", "80 %", "100 %", "Away", "a week", "500 ms"):
        assert words in utilization  # §14
    for prop in ("--os-utilization-calm", "--os-utilization-full", "--os-utilization-over", "--os-utilization-away"):
        assert f"`{prop}`" in utilization  # §14: theming
    api = guide[guide.index("## The REST API") :]
    assert "/v1/workspaces/{id}/utilization" in api  # §13
    for words in ("`step`", "`week_start`", "`present`", "`available`", "`booked`", "`ratio`", "`everywhere`"):
        assert words in api  # §13.2, §13.3


def test_the_guide_tells_hosts_about_language_themes_phones_and_react() -> None:
    guide = " ".join(GUIDE.read_text(encoding="utf-8").split())
    timeline = guide[guide.index("## 8. Put `<os-timeline>` on a page") : guide.index("## 9. Permissions")]
    assert "BCP 47" in timeline  # M5 spec §15.1: `locale` takes a tag
    assert "| `theme` |" in timeline  # §16.3
    section = guide[guide.index("## 16. The elements") : guide.index("## The REST API")]
    language = section[section.index("### Language and region") : section.index("### Themes")]
    for words in ("`en-GB`", "`de-AT`", "`fr`", "Sunday", "Monday", "`en-XA`", "⟦", "one language per page"):
        assert words in language  # §15
    for words in ("Gregorian", "follow the text's language", "0 bookings"):
        assert words in language  # calendars, and the words inside an English text
    themes = section[section.index("### Themes") : section.index("### Phones and touch")]
    for words in ("`light`", "`dark`", "`auto`", "prefers-color-scheme", "`--os-surface`", "`--os-text`"):
        assert words in themes  # §16.3
    # M11 spec §4: a page's own corners, controls and bars. js/elements/test/look.test.ts checks the table is complete.
    for words in ("`--os-radius`", "`--os-row-height`", "`--os-bar-tint`", "`--os-form-accent`", "22 %", "60 px"):
        assert words in themes
    phones = section[section.index("### Phones and touch") : section.index("## 17. React")]
    for words in ("600 px", "own width", "⋯", "120 px", "agenda", "Status, Type, Start and Resources", "tap"):
        assert words in phones  # §16.1, §16.2
    for words in ("700 ms", "200 ms"):
        assert words in phones  # §16.2: Bryntum's hold and drag
    react = section[section.index("## 17. React") :]
    for words in (
        "@open-scheduler/react/calendar",
        "`BookingList`",
        "camelCase",
        "onBookingSaved",
        "`ref`",
        "'use client'",
        "<os-timeline></os-timeline>",
        "examples/react",
        "just react-demo",
        "`Object.is`",  # a property is set when its prop changes
    ):
        assert words in react  # §17


def test_the_guide_tells_service_hosts_what_the_m6_spec_asks_it_to() -> None:
    guide = GUIDE.read_text(encoding="utf-8")
    assert "## 18. Service mode" in guide
    assert "pip install 'open-scheduler[jwt]'" in guide  # M6 spec §3.8: the extra
    assert "The issuer and the audience are both" in guide  # M6 spec §2.1: both required
    assert "a stolen token works until then" in guide  # M6 spec §2.1: no revocation list
    assert "not the tenant's role of that name" in guide  # M6 spec §2.4: presets as the library defines them
    assert "but they aren't assignments" in guide  # M6 spec §2.4: the last admin counts assignments alone
    assert "Their groups count for 24" in guide  # M6 spec §2.5
    assert "`DELETE /v1/users?id=<user id>`" in guide and "stop the identity provider" in guide  # M6 spec §2.5
    assert "may take up to 5 minutes to record them again" in guide  # M6 spec §2.5: another engine's memory
    assert "a path can't reach a key that holds a dot" in guide  # M6 spec §2.3
    assert "ten a\nminute one by one" in guide  # M6 spec §2.6: refusals are logged at a limited rate
    assert "48 for HS384 and 64 for HS512" in guide and "custom_keys=True" in guide
    assert "`DELETE /v1/users?id=`, section 18" in guide  # the REST overview lists it
    assert "`Retry-After: 30`" in guide  # M6 spec §2.2: no keys, no new sign-in
    assert 'error="invalid_token"' in guide and "a client refreshes its token" in guide  # M6 spec §2.6
    assert 'groups_claim="realm_access.roles"' in guide and "past 200 groups" in guide  # providers
    assert "`bind_scheduler(scheduler) -> None`" in guide and "`forget_user(tenant_id, user_id) -> bool`" in guide


def test_the_guide_tells_engine_operators_what_the_m6_spec_asks_it_to() -> None:
    guide = GUIDE.read_text(encoding="utf-8")
    engine = guide[guide.index("### The engine: `open-scheduler serve`") : guide.index("## The REST API")]
    for words in (
        "pip install 'open-scheduler[jwt,server]'",  # M6 spec §3.8
        "open-scheduler serve --check",  # §3.1
        "| `JWT_LEEWAY` | `30s` |",  # §3.2: the settings table
        "OPEN_SCHEDULER_JWT_SECRET_FILE=/run/secrets/jwt-secret",  # §3.2: values from files
        "`docker run --env-file` keeps quotes",  # §3.2: .env files without quotes
        "`enableServiceLinks: false`",  # §3.2: Kubernetes' service links
        "OPEN_SCHEDULER_JWT_GROUPS_CLAIM=realm_access.roles",  # the providers as variables
        "proxy_set_header Host $host;",  # §3.4: the engine never reads X-Forwarded-Host
        "`OPEN_SCHEDULER_PUBLIC_URL`",  # §3.4
        "keep it for development",  # §3.4: CORS `*`
        "The engine reads tokens, never cookies",  # §3.4
        "**The access log** is off",  # §3.6: feed secrets in URLs
        "`LISTEN`/`NOTIFY`",  # §3.7: scaling
        "**Upgrades,** in this order",  # §3.3
        "`terminationGracePeriodSeconds: 75`",  # §3.1, decision 7
        "psycopg is LGPL-3.0",  # §4.1: never bundled
        "--build-arg EXTRAS=jwt,server,postgres",
        "The same plugins and the same plugin settings go to every process",  # M4 spec §2.3
        "readinessProbe:",  # §3.3
        "`getHeaders`",  # §2.8: UI only
        "`unauthorizedRetries`",  # §2.8
        "never in\n`localStorage` or a URL",  # CLAUDE.md §4.9
        "`create_server`",
        "since only `serve` ends them at once",  # decision 7
        "`read_settings(environ, own_keys=True)`",  # a host's own key ring
        "a function given the engine's\n`Database`",  # the hooks' factory
        "`read_settings(environ, own_hooks=True)`",  # own hooks need no JWT variables
    ):
        assert words in engine, words


def test_the_guide_tells_hosts_about_notifications_what_the_m7_spec_asks() -> None:
    guide = GUIDE.read_text(encoding="utf-8")
    section = guide[guide.index("## 20. Notifications") : guide.index("## The REST API")]
    for words in (
        "`notices.make`",  # §2.2: a core job per write
        "never hears about it",  # §2.3: not the actor
        "makes one notice, not one per occurrence",  # §2.2: no floods
        '`disabled_plugins=["notices"]`',  # §2.2: the built-in kinds are a plugin
        "Notices need **`get_user`**",  # §2.6: fail closed
        "`notices are off`",  # the startup warning
        "**`UserDirectory`**",  # §2.4
        "**`PermissionHolders`**",
        "at most 1,000 people",  # §2.4
        "its private block",  # §2.5
        "`notification_channels()`",  # §2.6
        "`texts(locale, time_zone)`",
        "`<name>.title`",  # texts of a plugin's kind
        "**`NotificationPreferences`**",  # §2.7
        "`GET /v1/notices/count`",  # §2.6: the inbox
        "`OPEN_SCHEDULER_NOTICE_RETENTION`",
        "`KNOWN_USERS`",  # service mode
        "`notice jobs wait`",  # a worker without get_user leaves them
        "`RUN_JOBS=true` on at least one engine process",
    ):
        assert words in section, words
    assert "| `NOTICE_RETENTION` | `90d` |" in guide


def test_the_guide_tells_hosts_and_plugin_authors_what_the_m7_spec_asks_of_part_b() -> None:
    guide = " ".join(GUIDE.read_text(encoding="utf-8").split())
    for words in (
        "`ui_module()` hook",  # §3.1
        "**without asking any hook**",  # §3.1: world-readable
        "holds no data and no secrets",
        "one self-contained file",
        "`loadPluginUi({ client, registry, locale })`",  # §3.1
        "`register(registry, context)`",
        "lets `/v1/plugins/*/ui.js` through",  # hosts with their own sign-in
        "`script-src`",  # embedded hosts on another origin
        "`settingsPanels`",  # §3.2
        "`mountSettingsPanel(registry, panel, element, context)`",
        "## 21. Building an app on the library",
        "`open_scheduler.cli`",  # §3.3
        "so import lightly",
        "`open_scheduler.server`",  # §3.4
        "`MigrationHistory(name, version_table, config)`",
        "`read_settings(environ, *, own_keys=False, own_hooks=False)`",
        "`origin_of(url)`",
        "`database_problems(url)`",
        "`masked_url(url)`",
        "`problem_response(status, code, detail, params=None, *, errors=None, headers=None)`",
        "`validation_problem(items, detail)`",
        "`install_problem_handlers(app)`",
        "`Database(url, hide_parameters=True)`",
        "`Scheduler.purge_user(tenant_id, user_id)`",  # §3.6
        "`Scheduler.principals(tenant_id, permission, workspace_id=None)`",  # M7 part D
        "`purge_user(context, user_id)`",
        "deleted, not paused",  # the engine's offboarding
        "`mine=true` or `approvable=true`",  # §3.5
        "`GET /v1/holidays/countries/{code}`",  # §3.5 as decision 14 has it
        "`new Intl.DisplayNames(locale, { type: 'region' }).of(code)`",  # decision 14
        "(`/v1/plugins/notes/ui.js?v=…`)",  # what `ui` holds
        '"British Columbia"',  # region names are the holiday library's, not always local
    ):
        assert words in guide, words
    assert "named in the country's own language" not in guide


def test_the_guide_tells_hosts_what_the_m7_spec_asks_of_part_h1() -> None:
    """The library's additions for the admin screens, which serve every host."""
    guide = " ".join(GUIDE.read_text(encoding="utf-8").split())
    for words in (
        "`GET /v1/event-types`",
        "its `reason` `unknown_pattern`",
        "`POST /v1/templates/describe`",
        "reads and writes nothing of the tenant",
        "`@open-scheduler/elements/fields`",
        "`buildField(field, { registry, serverPlugins, initial, context, document })`",
        "`CORE_FIELD_TYPES`",
        "`csvQuery(locale)`",
        "`attachmentName(header)`",
        "`saveDownload(blob, name)`",
        "`missing_base_week`",
    ):
        assert words in guide, words


def test_the_guide_tells_hosts_what_the_m7_spec_asks_of_part_h2() -> None:
    """Core's zone arithmetic for a screen of the host's own."""
    guide = " ".join(GUIDE.read_text(encoding="utf-8").split())
    for words in ("`naiveMs(utc, zone)`", "`instantOf(naive, zone)`", "never a `Date`'s local fields"):
        assert words in guide, words


def test_the_guide_tells_hosts_what_the_m8_spec_asks_of_part_b() -> None:
    """The stage facts, the private-type warning (decision 25), the history's names (decision 28) and
    substitutes in service mode (decision 31)."""
    guide = " ".join(GUIDE.read_text(encoding="utf-8").split())
    for words in (
        "`stage_approver`",
        "`stage_permission`",
        "`escalation`",
        "A field stage on a **private** type waits for someone who may see its bookings",
        "`approvable=true`",
        "`booking.stage_approved`",
        "`/v1/approval-substitutes`",
        "`substitute.self`",
        "`substitute.too_long`",
        "`substitute.no_view`",
        "Without it, they act on field stages only",
    ):
        assert words in guide, words


def test_the_guide_tells_hosts_what_the_m8_spec_asks_of_part_c() -> None:
    """M8 spec §4 (part C): schedules and hosts' own cron, carry-over, pro-rating with BUrlG's rule, weight, balances'
    privacy, bridge days, `<os-balances>` and the form's `os-draft-change`."""
    guide = " ".join(GUIDE.read_text(encoding="utf-8").split())
    for words in (
        "`schedules()`",
        "`OPEN_SCHEDULER_SCHEDULES=off`",
        "`POST /v1/schedules/{name}/run`",
        "`quotas.carry_over`",
        "`carried_from`",
        "`grant.carried_over`",
        "`POST /v1/quotas/{id}/carry-over`",
        "`period_not_ended`",
        "`force`",
        "§ 5 BUrlG",
        "§ 7 BUrlG",
        "`allowance_full`",
        '`"pro_rate": false`',
        '`weight: "share"`',
        '`balances: "own"`',
        "`booking.view_private`",
        "`GET /v1/workspaces/{id}/bridge-days?resource=&from=&to=&max_days=2`",
        "`<os-balances>`",
        "`bridge-days`",
        "`os-draft-change`",
        "`Balances`",
        "`onDraftChange`",
    ):
        assert words in guide, words


def test_the_guide_tells_hosts_what_the_m8_spec_asks_of_part_d() -> None:
    """M8 spec §5 (part D): handover's routes, states, refusals, release, overdue and its schedule; the workspace's
    views and what wins; the strip's units left; handover in the elements."""
    guide = " ".join(GUIDE.read_text(encoding="utf-8").split())
    for words in (
        '`"staff"`',
        '`"self"`',
        "`booking.handover`",
        "`POST /v1/bookings/{id}/check-out`",
        "`POST /v1/bookings/{id}/return`",
        "`handover.state`",
        "`handover.too_early`",
        "`handover.off`",
        "`before_check_out`",
        "`release: true`",
        "`booking.checked_out`",
        "`booking.returned`",
        "`booking.overdue`",
        "`bookings.overdue`",
        '`params.reason: "needs_approval"`',
        "`GET /v1/bookings?overdue=true`",
        "`checked_out_at`",
        "`returned_by`",
        "`views`",
        "`host`",
        "4 KiB",
        "A PATCH replaces the whole object",
        "One more read",
        "The user's pick stays",
        '`utilization="left"`',
        '"3 of 5"',
        "`peak`",
        "`os-checked-out`",
        "`os-overdue`",
        "Overdue since",
        '`status="overdue"`',
        "End the booking now",
    ):
        assert words in guide, words


def test_the_guide_tells_hosts_what_the_m8_spec_asks_of_part_f() -> None:
    """M8 spec §7 (part F): tentative bookings, categories, archived types, the strip's tentative share, the feed's
    status, the filter and the budget as a quota."""
    guide = " ".join(GUIDE.read_text(encoding="utf-8").split())
    for words in (
        "### Tentative bookings, categories and archived types",
        "`booking.tentative_off`",
        "`booking_type.archived`",
        "never sends a booking back for approval",
        "counts like any other",
        "`STATUS:TENTATIVE`",
        "`os-tentative`",
        "`hideTentative`",
        "Show archived types",
        '`unit: "working_hours"`',
        '`weight: "share"`',
        '`period: "none"`',
        "Budget",
    ):
        assert words in guide, words


DEVELOPERS = GUIDE.parent / "developers"
TEMPLATES = DEVELOPERS / "templates.md"


def test_the_templates_page_tells_admins_what_the_m8_spec_asks_of_part_g() -> None:
    """M8 spec §12: the three templates, each parameter with its default, where a template
    applied with no parameters is (Berlin, Germany) first thing, what to fill in after, removing the samples, the turn
    of the year being a one-off, and writing a pack of one's own."""
    page = TEMPLATES.read_text(encoding="utf-8")
    first = " ".join(page.split("\n## ", 2)[1].split())
    assert "Berlin" in first and "Germany" in first
    words = " ".join(page.split())
    for phrase in (
        "`products.leave`",
        "`products.equipment`",
        "`products.planning`",
        "`time_zone` | `Europe/Berlin`",
        "`country` | `DE`",
        "`days` | `30`",
        "`carry_over_max` | `5`",
        "`carry_over_expires_after` | `P3M`",
        "`max_away` | `2`",
        "`opening` | `08:00`",
        "`closing` | `18:00`",
        "`hours_per_day` | `8`",
        "`default_allocation` | `4`",
        "## What to fill in after",
        "## Removing the samples",
        "only for the coming turn of the year",
        "## Write your own pack",
        "a file store",
        # Removing the samples: the list needs a window, and only deleted bookings free a sample person.
        "&from=",
        "delete them",
    ):
        assert phrase in words, phrase
    # Vacation's samples are month-anchored and may fall on a weekend.
    assert "never land on a weekend" not in words


def test_the_guide_tells_hosts_about_anchored_dates_and_the_today_list() -> None:
    """M8 spec §8.1 and §8.4 (part G): anchors, parameter defaults, and the Today list's `from`, `to` and `sort`."""
    guide = " ".join(GUIDE.read_text(encoding="utf-8").split())
    for words in (
        "### Anchored dates and parameter defaults",
        '"anchor": "week"',
        "first day of the week",
        "`defaults`",
        'from="2027-03-10" to="2027-03-10"',
        'sort="typeName,resources"',
    ):
        assert words in guide, words
    # `GET /v1/templates/{id}` answers the document itself, with no `defaults` map.
    assert "`GET /v1/templates/{id}` and `POST /v1/templates/describe` give the template's `defaults`" not in guide


EXCERPT_BLOCK = re.compile(r"^```py\n(.*?)^```", re.DOTALL | re.MULTILINE)
EXAMPLE_PACKAGES = (
    GUIDE.parents[1] / "examples" / "django" / "scheduler_site",
    GUIDE.parents[1] / "examples" / "flask" / "scheduler_app",
)


def _without_line_end_spaces(text: str) -> str:
    return "\n".join(line.rstrip() for line in text.splitlines())


def _django_and_flask(guide: str) -> str:
    return guide[guide.index("## 19. Django and Flask") : guide.index("## The REST API")]


def test_the_guide_tells_hosts_in_other_languages_about_the_spring_boot_example() -> None:
    guide = GUIDE.read_text(encoding="utf-8")
    assert "> **Status:** the v1 roadmap (M1–M11) is done" in guide
    section = guide[guide.index("### A backend in another language: the Spring Boot example") : guide.index("## 19.")]
    for words in (
        "`examples/spring-boot`",  # M6 spec §7
        "RFC 7638 thumbprint",  # §7: a new key never reuses an old `kid`
        "`JWT_JWKS_ALLOW_HTTP=true` on the compose network only",  # §7
        "it learns each user from their first token",  # done-when 11
        "finds each thing by its `external_id`",  # §7: a restart creates nothing twice
        "which it keeps in memory only",  # §7, §12.17: rotated at each start
        "compared in constant time",  # spec decision 12
        "`WEBHOOKS_ALLOW_PRIVATE_NETWORKS=true`",  # §7
        "derives them all from `APP_PORT` and `ENGINE_PORT`",
        "`just e2e-service`",  # §9
    ):
        assert words in section, words


def test_the_guide_tells_django_and_flask_hosts_what_the_m6_spec_asks_it_to() -> None:
    guide = GUIDE.read_text(encoding="utf-8")
    assert "come later" not in guide[: guide.index("## 2. Call it without HTTP")]  # section 1 points to section 19
    section = _django_and_flask(guide)
    for words in (
        "`examples/django`",  # M6 spec §5
        "`examples/flask`",  # §6
        "`root_path`",  # §5: the URLs the API makes hold the mount
        "`close_old_connections()`",  # §5: Django's connections in the hooks' threads
        "`django.contrib.auth.get_user`",  # §5: a changed password signs the session out
        "`django:superusers`",  # §5: superusers are owners; a real group of that name gives nothing
        "`DispatcherMiddleware`",  # §6
        "`mount_asgi`",  # a2wsgi never ends a stream whose browser went away
        "its task would wait, for good",  # what a2wsgi alone leaks: the stream and its task, not the thread
        "plain `uvicorn scheduler_site.asgi:application` would wait for them",  # serve ends the streams first
        "an HMAC of the user's password hash",  # decision 5
        "`SameSite=Lax`",  # CLAUDE.md §4.9 with the API's JSON-only bodies
        "`DJANGO_DEBUG=1`",  # decision 3
        "`FLASK_DEBUG=1`",  # decision 6
        "one of waitress's threads",  # decision 1: one thread per open timeline
        "`uv run serve --trusted-proxy",  # decision 6
        "`uv run serve --forwarded-allow-ips",  # decision 2
        "`hub.close()`",  # decision 2: a stop ends the streams first
        "`SECRET_KEY_FALLBACKS`",  # the sessions outlive a new key
    ):
        assert words in section, words


def test_the_guide_s_django_and_flask_excerpts_are_the_examples_own_code() -> None:
    """Section 19's ```py blocks are excerpts, not run here: each must stand, line for line, in the examples' tested
    code."""
    blocks = EXCERPT_BLOCK.findall(_django_and_flask(GUIDE.read_text(encoding="utf-8")))
    assert len(blocks) >= 4
    code = "\n".join(
        _without_line_end_spaces(path.read_text(encoding="utf-8"))
        for package in EXAMPLE_PACKAGES
        for path in sorted(package.rglob("*.py"))
    )
    for block in blocks:
        assert _without_line_end_spaces(block).strip("\n") in code, block


def test_the_guide_tells_hosts_about_sealed_secrets_and_ai_what_the_m9_spec_asks() -> None:
    guide = GUIDE.read_text(encoding="utf-8")
    engine = guide[guide.index("### The engine: `open-scheduler serve`") : guide.index("## The REST API")]
    for words in (
        "`OPEN_SCHEDULER_SECRET_KEY`",  # M9 spec §2.5
        "`OPEN_SCHEDULER_SECRET_KEY_OLD`",
        "open-scheduler rotate-secrets",
        "pip install 'open-scheduler[jwt,server,secrets]'",
        "(ai.md)",
    ):
        assert words in engine, words
    assert "`secret_key=`" in guide  # an embedded host's own key


def test_the_guide_tells_hosts_about_describes_preview() -> None:
    """`describe` takes a pack's name and `parameters`, and answers `preview`."""
    guide = " ".join(GUIDE.read_text(encoding="utf-8").split())
    for words in (
        "`POST /v1/templates/describe` takes a whole document or an installed template's name as `template`",
        "`parameters`",
        "`preview`",
        "facts, not sentences",
        "to three levels",
    ):
        assert words in guide, words


def test_the_guide_has_the_describe_it_recipe_and_the_drafts_repeat() -> None:
    """The form's `draft` takes `rule` and `tentative`; a recipe puts a proposal into the form."""
    text = GUIDE.read_text(encoding="utf-8")
    [row] = [line for line in text.splitlines() if line.startswith("| `draft` |")]
    assert "`rule`" in row and "`tentative`" in row
    assert "```html\n<!-- recipe: describe-it -->\n" in text
    assert "form.draft = answer.draft" in text


def test_the_guide_tells_hosts_about_free_time_and_the_credential_hook() -> None:
    """`GET /v1/availability/free` and `Availability.free`; the `request_credential` hook
    a plugin reads through `credential_of`."""
    guide = " ".join(GUIDE.read_text(encoding="utf-8").split())
    for words in (
        "`GET /v1/availability/free`",
        "`session.availability.free(",
        "`cut`",
        "`refused`",
        "`request_credential`",
        "`Credential(kind, read_only)`",
        "`credential_of(request)`",
    ):
        assert words in guide, words


def test_the_guide_tells_hosts_and_plugin_authors_what_the_m10_spec_asks_of_permissions() -> None:
    """The targeted writes (M10 spec §3.1), widening (§3.2), writing as a plugin (§3.3), and kinds, prototypes and
    copies (§3.6), with the note for hosts whose hook refuses actions it doesn't know."""
    guide = " ".join(GUIDE.read_text(encoding="utf-8").split())
    for words in (
        "`resource.write`",
        "`resource_type.write`",
        "`calendar.write`",
        "`file.write`",
        "`node.write`",
        "`booking_type.write`",
        "`quota.write`",
        "`principals.search`",
        "`widen(check, held, read)`",
        "`WIDENABLE`",
        "`field.private`",
        "`session.as_plugin()`",
        "`via`",
        "`booking_type.manage:<kind>`",
        "`prototype`",
        "/copy",
        "If your hook refuses actions it doesn't know",
    ):
        assert words in guide, words


def test_the_guide_covers_the_m10_engine_features() -> None:
    """Unique and `resource` fields (M10 spec §3.4), what a booking type books (§3.6), rules for some resources (§3.7),
    the plugin's tables and refusals (§3.8), retired resources (§3.15), and the template places that name them."""
    guide = " ".join(GUIDE.read_text(encoding="utf-8").split())
    for words in (
        "`unique`",
        '`"resource"`',
        "`resource_type_ids`",
        "`resource_ids`",
        "`refused_resources`",
        "`check.tables`",
        "`active_until`",
        "`include_inactive`",
        "can learn whether a value exists",
    ):
        assert words in guide, words
    templates = " ".join(TEMPLATES.read_text(encoding="utf-8").split())
    for words in ("`resource_types`", "`resources`", "a `resource` field"):
        assert words in templates, words


def test_the_guide_covers_the_m10_reads_and_data() -> None:
    """A dry run's working time (M10 spec §3.9), the balance's parts (§3.10), anonymizing (§3.11), the resource
    import (§3.13), deleting a tenant (§3.14) and plugins' own body limits."""
    guide = " ".join(GUIDE.read_text(encoding="utf-8").split())
    for words in (
        "`working_time`",
        "`used_past`",
        "`carried_over`",
        "/anonymize",
        "/v1/plugins/csv/resources/import",
        "`Scheduler.delete_tenant(tenant_id)`",
        "`purge_tenant`",
        "`body_limits`",
    ):
        assert words in guide, words


def test_the_developer_guide_covers_products() -> None:
    """M10 spec §2: a product's declaration, its checks, activation and its retry, roles and their scopes, pages,
    notice texts; the getting-started guide points to it."""
    guide = " ".join((DEVELOPERS / "products.md").read_text(encoding="utf-8").split())
    for words in (
        "`products()`",
        "`notice_texts`",
        "`delivery`",
        "`workspace.product`",
        "`product:<id>`",
        "`created`",
        "`setup`",
        "`teardown`",
        "`role.scope`",
        "`product.active`",
        "`uses_people`",
        "`defaults`",
    ):
        assert words in guide, words
    assert "developers/products.md" in GUIDE.read_text(encoding="utf-8")


REPO = GUIDE.parents[1]
RELEASING = DEVELOPERS / "releasing.md"
RELEASE_WORKFLOW = REPO / ".github" / "workflows" / "release.yml"
JUST_RECIPE = re.compile(r"^([a-z][a-z0-9-]*)(?:[ \t][^:\n]*)?:(?!=)", re.MULTILINE)
RELATIVE_LINK = re.compile(r"\]\((?!https?://|#|mailto:)([^)#\s]+)")


def published_packages() -> list[str]:
    """Every package a release publishes: the four Python ones and the npm ones that aren't private."""
    import json
    import tomllib

    names = [tomllib.loads(path.read_text("utf-8"))["project"]["name"] for path in REPO.glob("python/*/pyproject.toml")]
    for path in REPO.glob("js/*/package.json"):
        manifest = json.loads(path.read_text("utf-8"))
        if not manifest.get("private"):
            names.append(manifest["name"])
    return sorted(names)


def test_the_releasing_guide_names_what_the_workflow_runs() -> None:
    """The owner's one-time setup must name what release.yml runs: PyPI's and npm's trusted publishers trust one
    workflow file in one environment, so a guide with another name sets up a publisher nothing matches. Its jobs, its
    environment, the images, the chart's place, every published package, the verifying commands, and the recipes it
    names exist."""
    import yaml

    workflow = yaml.safe_load(RELEASE_WORKFLOW.read_text(encoding="utf-8"))
    guide = RELEASING.read_text(encoding="utf-8")
    words = " ".join(guide.split())
    for job in workflow["jobs"]:
        assert f"`{job}`" in guide, job
    environments = {
        (job["environment"]["name"] if isinstance(job["environment"], dict) else job["environment"])
        for job in workflow["jobs"].values()
        if "environment" in job
    }
    assert environments == {"release"}, environments
    for image in (workflow["env"]["IMAGE"], workflow["env"]["APP_IMAGE"]):
        assert f"`{image}" in guide, image
    chart = "oci://ghcr.io/open-scheduler-hq/charts/open-scheduler"
    assert chart in guide and "ghcr.io/open-scheduler-hq/charts" in RELEASE_WORKFLOW.read_text(encoding="utf-8")
    for name in published_packages():
        assert f"`{name}`" in guide, name
    for phrase in (
        "`open-scheduler-hq`",  # the trusted publishers' owner, and the repository
        "`release.yml`",
        "`release`",
        "pending publisher",
        "disallow tokens",
        "npm deprecate",
        "`v*`",
        "gh workflow enable",
        "public",
        "--tag next",
        "gh attestation verify oci://",
        "pypi-attestations verify",
        "npm audit signatures",
        "gh run rerun",
    ):
        assert phrase in words, phrase
    recipes = set(JUST_RECIPE.findall((REPO / "justfile").read_text(encoding="utf-8")))
    assert set(re.findall(r"\bjust ([a-z][a-z0-9-]*)", guide)) - recipes == set()
    assert all(len(line) <= 120 for line in guide.splitlines() if not line.lstrip().startswith("|"))  # tables aside
    for target in RELATIVE_LINK.findall(guide):
        assert (RELEASING.parent / target).exists(), target


def test_the_releasing_guide_s_order_and_first_release() -> None:
    """The publishing batch's review: npm's names are taken before the repository goes public, and PyPI's pending
    publishers come right before the first tag, one at a time (PyPI keeps one pending publisher per repository,
    workflow and environment), in the order the upload reaches the projects: dist/'s sorted file names, wheels first.
    The first tag is a release candidate, since the publishing jobs can't run in a dry run. npm's trusted publisher
    must allow `npm publish`; the environment gets no bypass for admins; nothing is built again once something is
    out; and the checks pin the tag and the workflow, since GHCR takes a push from any of the repository's workflows."""
    import tomllib

    words = " ".join(RELEASING.read_text(encoding="utf-8").split())
    setup = words.split("## One-time setup", 1)[1].split("## Making a release", 1)[0]
    order = (
        "Add Organization",
        "npm publish --access public",
        "Change visibility",
        "gh workflow enable",
        "Required reviewers",
        "New tag ruleset",
        "Add a new pending publisher",
    )
    positions = [setup.index(step) for step in order]
    assert positions == sorted(positions), order
    manifests = REPO.glob("python/*/pyproject.toml")
    python = [tomllib.loads(path.read_text("utf-8"))["project"]["name"] for path in manifests]
    # The wheels' file names in C order, as the upload globs them: open_scheduler-0.1.0… < open_scheduler_ai-0.1.0…
    uploaded = sorted(python, key=lambda name: name.replace("-", "_") + "-")
    assert ", ".join(f"`{name}`" for name in uploaded) in words
    for phrase in (
        "v0.1.0-rc.1",
        "dry run",
        "Allowed actions",
        "delete it and create it again",
        "Allow administrators to bypass configured protection rules",
        "Re-run all jobs",
        "--source-ref refs/tags/v0.1.0",
        "--signer-workflow open-scheduler-hq/open-scheduler/.github/workflows/release.yml",
    ):
        assert phrase in words, phrase
    assert "covers every project" not in words  # one token reifies one pending publisher


def test_the_releasing_guide_is_linked_for_contributors() -> None:
    for page in (README, REPO / "CONTRIBUTING.md"):
        assert "docs/developers/releasing.md" in page.read_text(encoding="utf-8"), page


# Pages that told people nothing is published yet: since 0.1.0 the packages, the images and the chart are.
INSTALL_PAGES = (
    README,
    GUIDE,
    GUIDE.parent / "self-hosting.md",
    GUIDE.parent / "ai.md",
    REPO / "deploy" / "helm" / "open-scheduler" / "README.md",
    *sorted(REPO.glob("python/*/README.md")),
    *(REPO / "js" / name / "README.md" for name in ("core", "elements", "react")),
    *sorted(REPO.glob("examples/*/README.md")),
    *sorted(REPO.glob("examples/*/pyproject.toml")),
)


@pytest.mark.parametrize("page", INSTALL_PAGES, ids=lambda page: page.relative_to(REPO).as_posix())
def test_no_page_says_the_packages_are_never_published(page: Path) -> None:
    """A release publishes every package, image and the chart (docs/developers/releasing.md): a page may say how to
    install a version that isn't released yet from a checkout, but not that nothing is published."""
    words = " ".join(page.read_text(encoding="utf-8").replace("\n#", "\n").split())
    for stale in (
        "isn't on PyPI yet",
        "aren't on npm yet",
        "Nothing is on PyPI",
        "no packages on PyPI",
        "isn't published yet",
        "aren't published yet",
        "isn't published to a chart repository yet",
        "until it's on PyPI",
        "rom 0.1.0 on",
        "once it's published",
        "once it's on npm",
        "Open Scheduler isn't released yet",
    ):
        assert stale not in words, stale
