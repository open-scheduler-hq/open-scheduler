"""Webhooks, managed by tenant admins (M3 spec §7.3–§7.5): URLs and event patterns are checked; the secret is
returned on create and on rotate only, and no event holds it; `include_private` needs `workspace.view_private`
wherever the webhook sends private data; a ping queues one delivery and appends no event."""

import base64
import json
import re
import uuid
from collections.abc import Iterator
from contextlib import ExitStack
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import select

from open_scheduler.errors import ExternalIdTaken, Forbidden, NotFound, ValidationFailed
from open_scheduler.hooks import User
from open_scheduler.ids import uuid7
from open_scheduler.schemas import (
    RoleIn,
    WebhookIn,
    WebhookOut,
    WebhookPatch,
    WebhookSecretOut,
    WorkspaceOut,
)
from open_scheduler.secrets import SecretBox, SecretError
from open_scheduler.service import Scheduler, SchedulerSession, jobs
from open_scheduler.service.webhooks import SECRET_COLUMN, seal_kept_secrets
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event, Job, Webhook, WebhookAttempt

from .build import workspace
from .test_decide_flows import DecideHooks, give

URL = "https://hooks.example.com/open-scheduler"
SECRET = re.compile(r"whsec_[A-Za-z0-9+/]{43}=")


def issues(error: pytest.ExceptionInfo[ValidationFailed]) -> list[tuple[str, list[str | int]]]:
    return [(issue.code, list(issue.path)) for issue in error.value.issues]


def stored(db: Database) -> Webhook:
    with db.session("acme") as s:
        return s.scalars(select(Webhook)).one()


def event_rows(db: Database) -> list[Event]:
    with db.session("acme") as s:
        return list(s.scalars(select(Event).where(Event.subject_kind == "webhook").order_by(Event.seq)))


# --- create, read, update, delete -------------------------------------------------------------------------------------


def test_a_webhook_gets_its_secret_once(s: SchedulerSession, db: Database) -> None:
    made = s.webhooks.create(WebhookIn(url=URL, description="Billing", metadata={"team": "ops"}, external_id="wh-1"))
    assert isinstance(made, WebhookSecretOut)
    assert SECRET.fullmatch(made.secret), made.secret
    assert len(base64.b64decode(made.secret.removeprefix("whsec_"))) == 32
    assert stored(db).secret == made.secret
    assert (made.events, made.workspace_ids, made.include_private, made.active) == (["*"], [], False, True)
    assert (made.description, made.metadata, made.external_id, made.secret_rotated_at) == (
        "Billing",
        {"team": "ops"},
        "wh-1",
        None,
    )
    reads = [s.webhooks.get(made.id), *s.webhooks.list().items, *s.webhooks.list(external_id="wh-1").items]
    assert len(reads) == 3
    for read in reads:
        assert type(read) is WebhookOut
        assert made.secret not in read.model_dump_json()
        assert read.model_dump() == {k: v for k, v in made.model_dump().items() if k != "secret"}
    assert s.webhooks.create(WebhookIn(url=URL)).secret != made.secret  # each its own


def test_an_update_changes_what_it_names(s: SchedulerSession) -> None:
    ws = workspace(s)
    made = s.webhooks.create(WebhookIn(url=URL, events=["booking.*"], description="Old"))
    patch = WebhookPatch(
        url="http://hooks.example.com:8080/v2?source=lab",
        events=["booking.created", "series.*"],
        workspace_ids=[ws.id],
        active=False,
        description=None,
    )
    updated = s.webhooks.update(made.id, patch)
    assert (updated.url, updated.events, updated.workspace_ids, updated.active) == (
        "http://hooks.example.com:8080/v2?source=lab",
        ["booking.created", "series.*"],
        [ws.id],
        False,
    )
    assert updated.description is None
    assert updated.updated_at >= made.updated_at
    assert s.webhooks.get(made.id) == updated
    assert s.webhooks.update(made.id, WebhookPatch()) == updated  # nothing named, nothing changes


def test_deleting_a_webhook_deletes_its_attempts(s: SchedulerSession, db: Database) -> None:
    made = s.webhooks.create(WebhookIn(url=URL))
    kept = s.webhooks.create(WebhookIn(url=URL))
    for webhook in (made, kept):
        add_attempt(db, webhook.id, datetime(2026, 12, 3, 9, tzinfo=UTC))
    s.webhooks.delete(made.id)
    with pytest.raises(NotFound):
        s.webhooks.get(made.id)
    with db.session("acme") as session:
        assert [a.webhook_id for a in session.scalars(select(WebhookAttempt))] == [kept.id]
    with pytest.raises(NotFound):
        s.webhooks.delete(made.id)


def test_an_external_id_is_unique_in_the_tenant(s: SchedulerSession, scheduler: Scheduler) -> None:
    s.webhooks.create(WebhookIn(url=URL, external_id="wh-1"))
    with pytest.raises(ExternalIdTaken):
        s.webhooks.create(WebhookIn(url=URL, external_id="wh-1"))
    other = s.webhooks.create(WebhookIn(url=URL))
    with pytest.raises(ExternalIdTaken):
        s.webhooks.update(other.id, WebhookPatch(external_id="wh-1"))
    with scheduler.session("globex", User(id="gus")) as globex:
        globex.webhooks.create(WebhookIn(url=URL, external_id="wh-1"))


# --- what's checked ---------------------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("url", "reason"),
    [
        ("ftp://hooks.example.com/x", "scheme"),
        ("hooks.example.com/x", "scheme"),
        ("javascript:alert(1)", "scheme"),
        ("https://user:pw@hooks.example.com/x", "credentials"),
        ("https://token@hooks.example.com/x", "credentials"),
        ("https:///x", "host"),
        ("https://", "host"),
        ("http://[::1/x", "host"),
        ("https://hooks.example.com:99999/x", "port"),
        ("https://hooks.example.com:http/x", "port"),
        ("https://hooks.example.com:0/x", "port"),
        ("http://:80/x", "host"),
        ("https://hooks.example.com/a b", "characters"),
        ("https://hooks.example.com/\t", "characters"),
        ("https://hooks.example.com/\x7f", "characters"),
        ("https://bücher.example/x", "characters"),
    ],
)
def test_a_url_must_be_http_or_https_with_a_host_and_no_credentials(s: SchedulerSession, url: str, reason: str) -> None:
    with pytest.raises(ValidationFailed) as error:
        s.webhooks.create(WebhookIn(url=url))
    assert issues(error) == [("webhook.url_invalid", ["url"])]
    assert error.value.issues[0].params == {"reason": reason}
    made = s.webhooks.create(WebhookIn(url=URL))
    with pytest.raises(ValidationFailed) as error:
        s.webhooks.update(made.id, WebhookPatch(url=url))
    assert issues(error) == [("webhook.url_invalid", ["url"])]


def test_a_url_may_name_a_port_a_query_an_address_and_a_fragment(s: SchedulerSession) -> None:
    for url in (
        "HTTPS://Hooks.Example.com/x",
        "http://127.0.0.1:9000/inbox",  # the address check comes at delivery (§7.6)
        "http://[2001:db8::1]:8443/x?a=1&b=%20",
        "https://hooks.example.com/x#ignored",
        "https://xn--bcher-kva.example/x",
    ):
        assert s.webhooks.create(WebhookIn(url=url)).url == url


def test_a_url_is_at_most_2048_characters() -> None:
    long = f"https://hooks.example.com/{'x' * 2022}"
    assert len(long) == 2048
    WebhookIn(url=long)
    with pytest.raises(ValueError):
        WebhookIn(url=f"{long}x")


@pytest.mark.parametrize(
    "pattern",
    [
        "",
        "booking",
        "booking.",
        ".created",
        "*.created",
        "bookings.*",
        "booking.unknown",
        "booking.created.x",
        "BOOKING.*",
        " booking.*",
        "webhook.ping",
        "booking.**",
        "**",
    ],
)
def test_an_event_pattern_is_all_one_kind_or_one_type(s: SchedulerSession, pattern: str) -> None:
    with pytest.raises(ValidationFailed) as error:
        s.webhooks.create(WebhookIn(url=URL, events=["booking.*", pattern]))
    assert issues(error) == [("value.invalid", ["events", 1])]


def test_each_pattern_comes_once_and_at_least_one_comes(s: SchedulerSession) -> None:
    with pytest.raises(ValidationFailed) as error:
        s.webhooks.create(WebhookIn(url=URL, events=["booking.*", "role.created", "booking.*"]))
    assert issues(error) == [("value.invalid", ["events", 2])]
    with pytest.raises(ValueError):
        WebhookIn(url=URL, events=[])
    for patterns in (["*"], ["webhook.deleted", "quota_grant.*", "series.cancelled", "role_assignment.created"]):
        assert s.webhooks.create(WebhookIn(url=URL, events=patterns)).events == patterns


def test_workspace_ids_name_the_tenants_workspaces_once(s: SchedulerSession, scheduler: Scheduler) -> None:
    lab = workspace(s)
    with scheduler.session("globex", User(id="gus")) as globex:
        theirs = workspace(globex)
    with pytest.raises(ValidationFailed) as error:
        s.webhooks.create(WebhookIn(url=URL, workspace_ids=[lab.id, theirs.id, uuid7()]))
    assert issues(error) == [
        ("reference.not_found", ["workspace_ids", 1]),
        ("reference.not_found", ["workspace_ids", 2]),
    ]
    with pytest.raises(ValidationFailed) as error:
        s.webhooks.create(WebhookIn(url=URL, workspace_ids=[lab.id, lab.id]))
    assert issues(error) == [("value.invalid", ["workspace_ids", 1])]


def test_a_deleted_workspace_stays_listed_and_may_be_sent_back(s: SchedulerSession) -> None:
    """A deleted workspace's id stays (the webhook ignores it; dropping it could widen an emptied list to every
    workspace), and an update may send the list back as it read it."""
    lab, garage = workspace(s, "Lab"), workspace(s, "Garage")
    made = s.webhooks.create(WebhookIn(url=URL, workspace_ids=[lab.id, garage.id]))
    s.workspaces.delete(lab.id)
    assert s.webhooks.get(made.id).workspace_ids == [lab.id, garage.id]
    updated = s.webhooks.update(made.id, WebhookPatch(workspace_ids=[lab.id, garage.id], description="Kept"))
    assert updated.workspace_ids == [lab.id, garage.id]
    with pytest.raises(ValidationFailed) as error:
        s.webhooks.update(made.id, WebhookPatch(workspace_ids=[garage.id, uuid7()]))
    assert issues(error) == [("reference.not_found", ["workspace_ids", 1])]
    assert s.webhooks.update(made.id, WebhookPatch(workspace_ids=[garage.id])).workspace_ids == [garage.id]
    with pytest.raises(ValidationFailed):  # once dropped, a deleted workspace can't come back
        s.webhooks.update(made.id, WebhookPatch(workspace_ids=[garage.id, lab.id]))


@pytest.mark.parametrize("name", ["url", "events", "workspace_ids", "include_private", "active", "metadata"])
def test_an_update_refuses_null_where_a_webhook_needs_a_value(name: str) -> None:
    with pytest.raises(ValueError):
        WebhookPatch.model_validate({name: None})


# --- the secret -------------------------------------------------------------------------------------------------------


def test_rotating_the_secret_returns_a_new_one_once(s: SchedulerSession, db: Database) -> None:
    made = s.webhooks.create(WebhookIn(url=URL))
    rotated = s.webhooks.rotate_secret(made.id)
    assert isinstance(rotated, WebhookSecretOut)
    assert SECRET.fullmatch(rotated.secret)
    assert rotated.secret != made.secret
    assert stored(db).secret == rotated.secret
    assert rotated.secret_rotated_at is not None
    assert s.webhooks.get(made.id).secret_rotated_at == rotated.secret_rotated_at
    assert [row.type for row in event_rows(db)] == ["webhook.created", "webhook.updated"]
    assert event_rows(db)[1].changes == {"secret_rotated_at": None}  # the time it was rotated before: never
    with pytest.raises(NotFound):
        s.webhooks.rotate_secret(uuid7())


def test_no_event_holds_the_secret(s: SchedulerSession, db: Database) -> None:
    made = s.webhooks.create(WebhookIn(url=URL))
    rotated = s.webhooks.rotate_secret(made.id)
    s.webhooks.update(made.id, WebhookPatch(url=f"{URL}/v2", active=False))
    s.webhooks.delete(made.id)
    rows = event_rows(db)
    assert [row.type for row in rows] == ["webhook.created", "webhook.updated", "webhook.updated", "webhook.deleted"]
    for row in rows:
        stored_json = json.dumps([row.data, row.changes, row.facts])
        assert "whsec_" not in stored_json
        assert made.secret not in stored_json and rotated.secret not in stored_json
    assert [e.type for e in s.events.list(after=0).items if e.subject_kind == "webhook"] == [r.type for r in rows]


# --- ping and attempts ------------------------------------------------------------------------------------------------


def test_a_ping_queues_one_delivery_to_that_webhook_and_appends_no_event(s: SchedulerSession, db: Database) -> None:
    made = s.webhooks.create(WebhookIn(url=URL, active=False))  # a receiver may be tested before it's switched on
    seq = s.events.list().last_seq
    sent = s.webhooks.ping(made.id)
    assert s.events.list(after=seq).items == []
    with db.session("any") as session:
        queued = session.scalars(select(Job)).one()
    assert (queued.tenant_id, queued.kind, queued.status) == ("acme", "webhook.ping", "queued")
    assert queued.payload == {"webhook_id": str(made.id), "message_id": str(sent.message_id)}
    assert s.webhooks.ping(made.id).message_id != sent.message_id
    with pytest.raises(NotFound):
        s.webhooks.ping(uuid7())


def add_attempt(db: Database, webhook_id: uuid.UUID, at: datetime, **values: Any) -> WebhookAttempt:
    columns: dict[str, Any] = {
        "message_id": uuid7(),
        "type": "booking.created",
        "attempt": 1,
        "duration_ms": 12,
        "status_code": 500,
        "error": None,
        "response": "no",
        "succeeded": False,
        "private": False,
    }
    with db.session("acme") as session:
        attempt = WebhookAttempt(id=uuid7(), webhook_id=webhook_id, attempted_at=at, **(columns | values))
        session.add(attempt)
        session.commit()
        return attempt


def test_the_answer_to_a_private_delivery_shows_only_to_tenant_wide_private_viewers(
    people: tuple[dict[str, SchedulerSession], WorkspaceOut, WorkspaceOut], db: Database
) -> None:
    """A receiver may echo what it was sent: the answer to a delivery that held private data is the receiver's copy
    of private data, of any workspace the webhook reached then."""
    users, lab, _ = people
    made = users["kim"].webhooks.create(WebhookIn(url=URL, workspace_ids=[lab.id], include_private=True))
    at = datetime(2026, 12, 3, 9, tzinfo=UTC)
    add_attempt(db, made.id, at, response="echo: private", private=True)
    add_attempt(db, made.id, at + timedelta(minutes=1), response="ok")
    for name in ("tess", "kim"):  # Kim may see private data in the lab only
        assert [(a.private, a.response) for a in users[name].webhooks.attempts(made.id).items] == [
            (False, "ok"),
            (True, None),
        ], name
    assert [a.response for a in users["alice"].webhooks.attempts(made.id).items] == ["ok", "echo: private"]


def test_attempts_are_listed_newest_first(s: SchedulerSession, db: Database) -> None:
    made = s.webhooks.create(WebhookIn(url=URL))
    other = s.webhooks.create(WebhookIn(url=URL))
    start = datetime(2026, 12, 3, 9, tzinfo=UTC)
    added = [add_attempt(db, made.id, start + timedelta(minutes=n), attempt=n + 1) for n in range(3)]
    add_attempt(db, other.id, start)
    first = s.webhooks.attempts(made.id, limit=2)
    assert [a.id for a in first.items] == [added[2].id, added[1].id]
    assert first.next_cursor is not None
    rest = s.webhooks.attempts(made.id, limit=2, cursor=first.next_cursor)
    assert [a.id for a in rest.items] == [added[0].id]
    assert rest.next_cursor is None
    shown = first.items[0]
    assert (shown.webhook_id, shown.type, shown.attempt, shown.status_code, shown.response, shown.succeeded) == (
        made.id,
        "booking.created",
        3,
        500,
        "no",
        False,
    )
    with pytest.raises(NotFound):
        s.webhooks.attempts(uuid7())


# --- who may ----------------------------------------------------------------------------------------------------------


@pytest.fixture
def people(db: Database) -> Iterator[tuple[dict[str, SchedulerSession], WorkspaceOut, WorkspaceOut]]:
    """Alice owns the tenant. Tess administers it without `booking.view_private`; Kim too, but she may view private
    data in the lab. Walt administers the lab only."""
    with ExitStack() as stack:
        setup = stack.enter_context(Scheduler(db, load_entry_points=False).session("acme", User(id="setup")))
        presets = {str(r.preset): r for r in setup.roles.presets()}
        lab, garage = workspace(setup, "Lab"), workspace(setup, "Garage")
        auditor = setup.roles.create(RoleIn(name="Auditor", permissions=["tenant.admin", "workspace.view"]))
        private = setup.roles.create(RoleIn(name="Private", permissions=["workspace.view", "booking.view_private"]))
        give(setup, presets["owner"], "alice")
        give(setup, auditor, "tess")
        give(setup, auditor, "kim")
        give(setup, private, "kim", lab)
        give(setup, presets["admin"], "walt", lab)
        scheduler = Scheduler(db, DecideHooks(), load_entry_points=False)
        sessions = {
            name: stack.enter_context(scheduler.session("acme", User(id=name)))
            for name in ("alice", "tess", "kim", "walt")
        }
        yield sessions, lab, garage


def test_only_tenant_admins_manage_webhooks(
    people: tuple[dict[str, SchedulerSession], WorkspaceOut, WorkspaceOut],
) -> None:
    users, lab, _ = people
    made = users["alice"].webhooks.create(WebhookIn(url=URL, workspace_ids=[lab.id]))
    walt = users["walt"]  # administers the lab, not the tenant
    for attempt in (
        lambda: walt.webhooks.list(),
        lambda: walt.webhooks.create(WebhookIn(url=URL, workspace_ids=[lab.id])),
        lambda: walt.webhooks.get(made.id),
        lambda: walt.webhooks.update(made.id, WebhookPatch(description="Mine")),
        lambda: walt.webhooks.delete(made.id),
        lambda: walt.webhooks.rotate_secret(made.id),
        lambda: walt.webhooks.ping(made.id),
        lambda: walt.webhooks.attempts(made.id),
    ):
        with pytest.raises(Forbidden):
            attempt()
    tess = users["tess"]
    assert tess.webhooks.get(made.id).id == made.id
    tess.webhooks.update(made.id, WebhookPatch(url=f"{URL}/tess", events=["booking.*"], workspace_ids=[]))
    tess.webhooks.rotate_secret(made.id)
    tess.webhooks.ping(made.id)
    tess.webhooks.delete(made.id)


def test_include_private_needs_view_private_where_the_webhook_reaches(
    people: tuple[dict[str, SchedulerSession], WorkspaceOut, WorkspaceOut],
) -> None:
    """Every workspace it reaches; for a webhook that reaches all of them, also tenant-wide, since workspaces made
    later join it."""
    users, lab, garage = people
    tess, kim, alice = users["tess"], users["kim"], users["alice"]
    for reach in ([lab.id], [garage.id], []):
        with pytest.raises(Forbidden):
            tess.webhooks.create(WebhookIn(url=URL, workspace_ids=reach, include_private=True))
    for reach in ([garage.id], [lab.id, garage.id], []):
        with pytest.raises(Forbidden):
            kim.webhooks.create(WebhookIn(url=URL, workspace_ids=reach, include_private=True))
    assert kim.webhooks.create(WebhookIn(url=URL, workspace_ids=[lab.id], include_private=True)).include_private
    assert alice.webhooks.create(WebhookIn(url=URL, include_private=True)).include_private
    tess.webhooks.create(WebhookIn(url=URL, workspace_ids=[garage.id]))  # without private data: any tenant admin


def test_updates_that_send_private_data_somewhere_new_need_view_private_there(
    people: tuple[dict[str, SchedulerSession], WorkspaceOut, WorkspaceOut],
) -> None:
    """Pointing private data somewhere else or at more is like creating the webhook: changing its url, events or
    workspaces, or turning `include_private` or `active` on. Turning either off, describing it, rotating its secret
    and deleting it need only the tenant."""
    users, lab, garage = people
    tess, kim = users["tess"], users["kim"]
    made = kim.webhooks.create(WebhookIn(url=URL, workspace_ids=[lab.id], include_private=True))
    for patch in (
        WebhookPatch(url=f"{URL}/tess"),
        WebhookPatch(events=["booking.*"]),
        WebhookPatch(workspace_ids=[lab.id, garage.id]),
        WebhookPatch(workspace_ids=[]),
    ):
        with pytest.raises(Forbidden):
            tess.webhooks.update(made.id, patch)
    with pytest.raises(Forbidden):
        kim.webhooks.update(made.id, WebhookPatch(workspace_ids=[lab.id, garage.id]))  # not in the garage
    kim.webhooks.update(made.id, WebhookPatch(url=f"{URL}/kim", events=["booking.*"]))
    tess.webhooks.update(made.id, WebhookPatch(description="Audited", metadata={"by": "tess"}, external_id="wh-9"))
    tess.webhooks.update(made.id, WebhookPatch(active=False))
    with pytest.raises(Forbidden):
        tess.webhooks.update(made.id, WebhookPatch(active=True))
    tess.webhooks.update(made.id, WebhookPatch(url=f"{URL}/tess"))  # off: nothing goes anywhere
    with pytest.raises(Forbidden):
        tess.webhooks.update(made.id, WebhookPatch(active=True))
    kim.webhooks.update(made.id, WebhookPatch(active=True, url=f"{URL}/kim"))
    tess.webhooks.update(made.id, WebhookPatch(include_private=False))
    with pytest.raises(Forbidden):
        tess.webhooks.update(made.id, WebhookPatch(include_private=True))
    tess.webhooks.update(made.id, WebhookPatch(url=f"{URL}/tess", workspace_ids=[]))  # no private data any more
    tess.webhooks.rotate_secret(made.id)
    tess.webhooks.delete(made.id)


def test_jobs_kinds_for_webhooks_are_registered() -> None:
    assert {"webhook.delivery", "webhook.ping"} <= jobs.KINDS.keys()


# --- limits and sealing -----------------------------------------------------------------------------------------------


def test_a_tenant_has_at_most_20_webhooks(s: SchedulerSession, scheduler: Scheduler) -> None:
    """Each webhook is a lane of deliveries the worker runs (M3 spec §7.2): a tenant keeps at most 20."""
    for n in range(20):
        s.webhooks.create(WebhookIn(url=f"{URL}/{n}"))
    with pytest.raises(ValidationFailed) as error:
        s.webhooks.create(WebhookIn(url=URL))
    assert [(i.code, list(i.path), dict(i.params)) for i in error.value.issues] == [
        ("webhook.too_many", [], {"max": 20})
    ]
    with scheduler.session("globex", User(id="alice")) as other:
        other.webhooks.create(WebhookIn(url=URL))  # each tenant has 20 of its own
    s.webhooks.delete(s.webhooks.list().items[0].id)
    s.webhooks.create(WebhookIn(url=URL))


KEY = b"k" * 32


def test_the_secret_is_sealed_with_the_hosts_key(scheduler: Scheduler, db: Database) -> None:
    """With the host's key (M9 spec §2.5), the secret is kept sealed, bound to its row, and opens to what was shown."""
    box = SecretBox(KEY)
    scheduler.secrets = box
    with scheduler.session("acme", User(id="alice")) as s:
        made = s.webhooks.create(WebhookIn(url=URL))
        kept = stored(db).secret
        assert kept.startswith("v1.") and "whsec_" not in kept
        assert box.open(kept, where=SECRET_COLUMN, row_id=made.id).decode() == made.secret
        with pytest.raises(SecretError):
            box.open(kept, where=SECRET_COLUMN, row_id=uuid7())  # another row's
        rotated = s.webhooks.rotate_secret(made.id)
        kept = stored(db).secret
        assert kept.startswith("v1.") and box.open(kept, where=SECRET_COLUMN, row_id=made.id).decode() == rotated.secret


def test_without_a_key_the_secret_is_kept_as_it_is(s: SchedulerSession, db: Database) -> None:
    """A host without a key (no `secret_key`, no `open-scheduler[secrets]`) still has webhooks."""
    made = s.webhooks.create(WebhookIn(url=URL))
    assert stored(db).secret == made.secret


def test_the_worker_seals_secrets_kept_before_there_was_a_key(scheduler: Scheduler, db: Database) -> None:
    """Secrets kept as they were (before this version, or before the host had a key) are sealed once a process with the
    key prunes and seals at its start, across tenants; sealed ones stay as they are."""
    made = {}
    for tenant in ("acme", "globex"):
        with scheduler.session(tenant, User(id="alice")) as s:
            made[tenant] = s.webhooks.create(WebhookIn(url=URL))
    box = SecretBox(KEY)
    assert seal_kept_secrets(db, box) == 2
    for tenant, webhook in made.items():
        with db.session(tenant) as session:
            kept = session.scalars(select(Webhook)).one().secret
        assert box.open(kept, where=SECRET_COLUMN, row_id=webhook.id).decode() == webhook.secret
    assert seal_kept_secrets(db, box) == 0
