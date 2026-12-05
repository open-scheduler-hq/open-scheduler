"""The automatic tenant filter (spec §4.4) and the database-level tenant guards (spec §2.1)."""

import uuid
from datetime import UTC, datetime
from decimal import Decimal
from typing import cast

import pytest
from sqlalchemy import Table, delete, event, func, insert, select, update
from sqlalchemy.engine import Connection
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import aliased

from open_scheduler.ids import uuid7
from open_scheduler.storage import CrossTenantError, Database, OSSession, TenantNotSetError, session_tenant
from open_scheduler.storage.models import (
    Booking,
    BookingResource,
    BookingType,
    Event,
    EventCounter,
    Job,
    KnownUserRow,
    Resource,
    ResourceType,
    Webhook,
    WebhookAttempt,
    Workspace,
    WorkspaceNode,
)


def seed(db: Database, tenant: str) -> dict[str, uuid.UUID]:
    """One of everything for `tenant`; returns the ids."""
    with db.session(tenant) as s:
        workspace = Workspace(name=f"{tenant} workspace")
        resource_type = ResourceType(name="Device", capacity_unit="units", default_capacity=Decimal(1))
        s.add_all([workspace, resource_type])
        s.flush()
        resource = Resource(resource_type_id=resource_type.id, name=f"{tenant} microscope", capacity=Decimal(1))
        booking_type = BookingType(
            workspace_id=workspace.id, name="Booking", color="#3366cc", blocks="shared", on_conflict="reject"
        )
        s.add_all([resource, booking_type])
        s.flush()
        node = WorkspaceNode(workspace_id=workspace.id, resource_id=resource.id, position=0)
        booking = Booking(
            workspace_id=workspace.id,
            booking_type_id=booking_type.id,
            start_at=datetime(2026, 12, 14, 9, tzinfo=UTC),
            end_at=datetime(2026, 12, 14, 10, tzinfo=UTC),
            created_by="alice",
            allocations=[BookingResource(resource_id=resource.id, amount=None)],
        )
        s.add_all([node, booking])
        s.commit()
        return {
            "workspace": workspace.id,
            "resource_type": resource_type.id,
            "resource": resource.id,
            "booking_type": booking_type.id,
            "node": node.id,
            "booking": booking.id,
        }


@pytest.fixture
def two(db: Database) -> tuple[Database, dict[str, uuid.UUID], dict[str, uuid.UUID]]:
    return db, seed(db, "a"), seed(db, "b")


Two = tuple[Database, dict[str, uuid.UUID], dict[str, uuid.UUID]]


def test_session_without_tenant_raises_on_query(db: Database) -> None:
    with OSSession(bind=db.engine) as s:
        with pytest.raises(TenantNotSetError):
            s.execute(select(Workspace))
        with pytest.raises(TenantNotSetError):
            s.execute(select(func.count()).select_from(Resource))
        with pytest.raises(TenantNotSetError):
            session_tenant(s)


def test_session_without_tenant_raises_on_flush(db: Database) -> None:
    with OSSession(bind=db.engine) as s:
        s.add(Workspace(name="x"))
        with pytest.raises(TenantNotSetError):
            s.flush()


@pytest.mark.parametrize("tenant", ["", "x" * 65])
def test_tenant_id_must_be_1_to_64_characters(db: Database, tenant: str) -> None:
    with pytest.raises(ValueError, match="tenant"):
        db.session(tenant)


def test_insert_fills_tenant_id(db: Database) -> None:
    ids = seed(db, "a")
    with db.session("a") as s:
        assert s.get(Workspace, ids["workspace"]) is not None
        assert {r.tenant_id for r in s.scalars(select(BookingResource))} == {"a"}
        assert session_tenant(s) == "a"


def test_selects_see_only_own_tenant(two: Two) -> None:
    db, a, b = two
    with db.session("a") as s:
        assert s.scalars(select(Workspace.id)).all() == [a["workspace"]]
        assert s.scalar(select(func.count()).select_from(Resource)) == 1
        assert s.get(Workspace, b["workspace"]) is None
        assert s.get(Booking, b["booking"]) is None
        joined = select(Booking.id).join(BookingResource, BookingResource.booking_id == Booking.id)
        assert s.scalars(joined).all() == [a["booking"]]
        other = aliased(Resource)
        assert s.scalars(select(other.id)).all() == [a["resource"]]
        subquery = select(Resource.id).scalar_subquery()
        assert s.scalars(select(Workspace.id).where(Workspace.id != subquery)).all() == [a["workspace"]]


def test_relationship_loads_see_only_own_tenant(two: Two) -> None:
    db, a, _ = two
    with db.session("a") as s:
        booking = s.get(Booking, a["booking"])
        assert booking is not None
        assert [r.resource_id for r in booking.allocations] == [a["resource"]]
        resource = s.get(Resource, a["resource"])
        assert resource is not None and resource.resource_type.id == a["resource_type"]


def test_orm_update_and_delete_touch_only_own_tenant(two: Two) -> None:
    db, _, b = two
    with db.session("a") as s:
        s.execute(update(Workspace).values(name="renamed"))
        s.execute(delete(WorkspaceNode))
        s.commit()
    with db.session("b") as s:
        assert s.scalars(select(Workspace.name)).all() == ["b workspace"]
        assert s.scalars(select(WorkspaceNode.id)).all() == [b["node"]]
    with db.session("a") as s:
        assert s.scalars(select(Workspace.name)).all() == ["renamed"]
        assert s.scalars(select(WorkspaceNode.id)).all() == []


def test_every_statement_on_our_tables_carries_the_tenant(two: Two) -> None:
    db, a, _ = two
    statements: list[tuple[str, object]] = []

    def capture(conn: Connection, cursor: object, sql: str, params: object, context: object, many: bool) -> None:
        statements.append((sql, params))

    event.listen(db.engine, "before_cursor_execute", capture)
    try:
        with db.session("a") as s:
            booking = s.get(Booking, a["booking"])
            assert booking is not None
            _ = booking.allocations, booking.booking_type
            s.execute(update(Resource).values(name="x"))
            s.rollback()
    finally:
        event.remove(db.engine, "before_cursor_execute", capture)
    reads = [
        (sql, params) for sql, params in statements if "os_" in sql and not sql.lstrip().upper().startswith("INSERT")
    ]
    assert reads, "expected statements"
    for sql, params in reads:
        assert "tenant_id" in sql, sql
        values = list(params.values()) if isinstance(params, dict) else list(params)  # type: ignore[arg-type]
        assert "a" in values, (sql, params)


def test_the_event_log_is_filtered_and_its_counter_is_not(db: Database) -> None:
    """`os_event` belongs to tenants like every table. `os_event_counter` is a system table (M3 spec §5.1): a session
    reads every tenant's counter, so only the counter statement and pruning touch it."""
    for tenant in ("a", "b"):
        with db.session(tenant) as s:
            s.add(
                Event(
                    seq=1,
                    type="workspace.created",
                    occurred_at=datetime(2026, 12, 3, 8, tzinfo=UTC),
                    actor="alice",
                    subject_kind="workspace",
                    subject_id=uuid7(),
                    data={},
                )
            )
            s.add(EventCounter(tenant_id=tenant, last_seq=1))
            s.commit()
    with db.session("a") as s:
        assert [e.tenant_id for e in s.scalars(select(Event))] == ["a"]
        assert sorted(c.tenant_id for c in s.scalars(select(EventCounter))) == ["a", "b"]


def test_jobs_are_not_filtered_and_webhooks_are(db: Database) -> None:
    """`os_job` is a system table (M3 spec §7.1): a worker claims every tenant's jobs through one session, and each
    job runs in a session of its own tenant. Webhooks and their attempts belong to tenants like every other table."""
    run_at = datetime(2026, 12, 3, 8, tzinfo=UTC)
    for tenant in ("a", "b"):
        with db.session(tenant) as s:
            hook = Webhook(url=f"https://{tenant}.example.org/", secret="whsec_x")
            s.add(hook)
            s.flush()
            s.add(
                WebhookAttempt(
                    webhook_id=hook.id,
                    message_id=uuid7(),
                    type="booking.created",
                    attempt=1,
                    attempted_at=run_at,
                    duration_ms=1,
                )
            )
            s.add(Job(tenant_id=tenant, kind="webhook.deliver", payload={}, run_at=run_at))
            s.commit()
    with db.session("a") as s:
        assert [w.url for w in s.scalars(select(Webhook))] == ["https://a.example.org/"]
        assert len(s.scalars(select(WebhookAttempt)).all()) == 1
        assert sorted(j.tenant_id for j in s.scalars(select(Job))) == ["a", "b"]


def test_known_users_are_not_filtered_and_are_written_without_a_tenant(db: Database) -> None:
    """`os_known_user` is a system table (M6 spec §2.5): `KnownUsers` writes it through `Database.system_write()`,
    outside any tenant, and names the tenant in every statement itself; a tenant's session isn't filtered on it."""
    from open_scheduler.hooks import User
    from open_scheduler.identity import KnownUsers

    known = KnownUsers(db)
    for tenant in ("a", "b"):
        known.record(tenant, User(id="alice", display_name=tenant.upper()), issued_at=None)
    with db.session("a") as s:
        assert sorted((u.tenant_id, u.display_name) for u in s.scalars(select(KnownUserRow))) == [
            ("a", "A"),
            ("b", "B"),
        ]
    assert known.get("a", "alice") == User(id="alice", display_name="A")


def test_flush_with_another_tenants_object_fails(db: Database) -> None:
    with db.session("a") as s:
        s.add(Workspace(name="smuggled", tenant_id="b"))
        with pytest.raises(CrossTenantError):
            s.flush()


def test_changing_tenant_id_of_a_loaded_object_fails(db: Database) -> None:
    ids = seed(db, "a")
    with db.session("a") as s:
        workspace = s.get(Workspace, ids["workspace"])
        assert workspace is not None
        workspace.tenant_id = "b"
        with pytest.raises(CrossTenantError):
            s.flush()


def test_orm_insert_statements_on_tenant_tables_are_refused(db: Database) -> None:
    with db.session("a") as s, pytest.raises(TenantNotSetError, match="insert"):
        s.execute(insert(Workspace), [{"id": uuid7(), "name": "bulk"}])


def test_database_refuses_cross_tenant_foreign_keys(two: Two) -> None:
    db, a, _ = two
    now = datetime(2026, 12, 14, tzinfo=UTC)
    row = {
        "id": uuid7(),
        "tenant_id": "b",
        "resource_type_id": a["resource_type"],
        "name": "cross",
        "capacity": Decimal(1),
        "fields": {},
        "metadata": {},
        "created_at": now,
        "updated_at": now,
    }
    with pytest.raises(IntegrityError), db.engine.begin() as connection:
        connection.execute(insert(cast(Table, Resource.__table__)), [row])


def test_same_external_id_allowed_in_different_tenants(db: Database) -> None:
    for tenant in ("a", "b"):
        with db.session(tenant) as s:
            s.add(Workspace(name="w", external_id="hr-1"))
            s.commit()
    with db.session("a") as s:
        s.add(Workspace(name="w2", external_id="hr-1"))
        with pytest.raises(IntegrityError):
            s.commit()
