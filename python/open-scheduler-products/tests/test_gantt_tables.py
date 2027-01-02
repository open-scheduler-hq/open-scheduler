"""Gantt plans' tables (M12 spec §4.2): the migration and the models agree, up and down, and what goes with a deleted
organization or account (§9)."""

import uuid
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import create_engine, insert, inspect, select, text
from sqlalchemy.engine import Engine, make_url
from sqlalchemy.exc import IntegrityError

from open_scheduler.hooks import User
from open_scheduler.plugins import Plugins
from open_scheduler.storage import Database, migrate, schema_diff
from open_scheduler.storage.migrate import downgrade_plugin
from open_scheduler_products import plugin
from open_scheduler_products.models import (
    GanttChangeRow,
    GanttLinkRow,
    GanttMemberRow,
    GanttPeriodRow,
    GanttPlanRow,
    GanttTaskRow,
    GanttTemplateRow,
    GanttViewRow,
)

from .conftest import POSTGRES_URL
from .helpers import OWNER
from .people_helpers import Place, place_at

MODELS = (
    GanttPlanRow,
    GanttTaskRow,
    GanttLinkRow,
    GanttMemberRow,
    GanttPeriodRow,
    GanttViewRow,
    GanttTemplateRow,
    GanttChangeRow,
)
TABLES = {model.__tablename__ for model in MODELS}


@pytest.fixture(params=["sqlite", pytest.param("postgres", marks=pytest.mark.postgres)])
def empty_engine(request: pytest.FixtureRequest, tmp_path: Path) -> Iterator[Engine]:
    """A database of its own, as the shared ones must stay at the latest revision."""
    if request.param == "sqlite":
        engine = create_engine(f"sqlite:///{tmp_path / 'empty.db'}")
        yield engine
        engine.dispose()
        return
    if not POSTGRES_URL:
        pytest.skip("OS_TEST_POSTGRES_URL is not set")
    schema = f"os_gantt_{uuid.uuid4().hex[:12]}"
    admin = create_engine(POSTGRES_URL)
    with admin.begin() as connection:
        connection.execute(text(f'CREATE SCHEMA "{schema}"'))
    engine = create_engine(make_url(POSTGRES_URL).update_query_dict({"options": f"-csearch_path={schema}"}))
    yield engine
    engine.dispose()
    with admin.begin() as connection:
        connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
    admin.dispose()


def _up(engine: Engine) -> None:
    migrate(engine, plugins=[plugin], load_entry_points=False)


def _names(engine: Engine) -> set[str]:
    return set(inspect(engine).get_table_names())


def test_the_migration_agrees_with_the_models_up_and_down(empty_engine: Engine) -> None:
    _up(empty_engine)
    assert _names(empty_engine) >= TABLES
    assert schema_diff(empty_engine, plugin="products") == []
    before = _names(empty_engine) - TABLES
    downgrade_plugin(empty_engine, Plugins([plugin], load_entry_points=False), "products", "0006")
    assert _names(empty_engine) == before
    _up(empty_engine)
    assert schema_diff(empty_engine, plugin="products") == []


def test_a_period_may_have_no_color_from_0008_on(empty_engine: Engine) -> None:
    """Up, each keeps its own; down, where there is none the chart's own on a light page is written."""
    plugins, table = Plugins([plugin], load_entry_points=False), "osp_products_gantt_period"
    _up(empty_engine)
    downgrade_plugin(empty_engine, plugins, "products", "0007")
    now = datetime(2027, 1, 2, tzinfo=UTC)
    row = {"tenant_id": "t", "created_at": now, "updated_at": now, "plan_id": uuid.uuid4(), "start": 1, "finish": 2}
    add = insert(GanttPeriodRow)
    with empty_engine.begin() as connection:
        connection.execute(add, {**row, "id": uuid.uuid4(), "name": "Red", "color": "#aa0000"})
    with pytest.raises(IntegrityError), empty_engine.begin() as connection:
        connection.execute(add, {**row, "id": uuid.uuid4(), "name": "Bare", "color": None})
    _up(empty_engine)
    with empty_engine.begin() as connection:
        connection.execute(add, {**row, "id": uuid.uuid4(), "name": "Bare", "color": None})
    colors = text(f"SELECT name, color FROM {table} ORDER BY name")
    with empty_engine.connect() as connection:
        assert [tuple(each) for each in connection.execute(colors)] == [("Bare", None), ("Red", "#aa0000")]
    downgrade_plugin(empty_engine, plugins, "products", "0007")
    with empty_engine.connect() as connection:
        assert [tuple(each) for each in connection.execute(colors)] == [("Bare", "#546e7a"), ("Red", "#aa0000")]
    assert {each["name"] for each in inspect(empty_engine).get_indexes(table)} == {"ix_osp_products_gantt_period_plan"}


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db) as made:
        yield made


def _write(place: Place, tenant: str, *rows: object) -> None:
    with place.scheduler.session(tenant, User(id=OWNER)) as session, session.write() as s:
        s.add_all(rows)


def _read(place: Place, tenant: str, model: Any) -> list[Any]:
    with place.scheduler.session(tenant, User(id=OWNER)) as session, session.read() as s:
        rows = list(s.scalars(select(model).order_by(model.created_at, model.id)))
        s.expunge_all()
        return rows


def _plan(**given: Any) -> GanttPlanRow:
    made = {"name": "Move", "color": "#336699", "unit": "day", "direction": "forward", "anchor": 739_000}
    return GanttPlanRow(**{"workspace_id": uuid.uuid4(), "access": "open", **made, **given})


def _rows(owner: str = "mia") -> list[object]:
    """One row in every table: a plan of `owner`'s, who is its member, has a view of their own and made its change."""
    plan = _plan(id=uuid.uuid4(), owner_id=owner)
    task = uuid.uuid4()
    return [
        plan,
        GanttTaskRow(id=task, plan_id=plan.id, position=0, name="Dig", duration=3),
        GanttLinkRow(plan_id=plan.id, source_id=task, target_id=uuid.uuid4(), type="fs", lag=0),
        GanttMemberRow(plan_id=plan.id, user_id=owner, role="manager"),
        GanttPeriodRow(plan_id=plan.id, name="Closed", color="#000000", start=739_001, finish=739_002),
        GanttViewRow(workspace_id=plan.workspace_id, plan_id=plan.id, owner_id=owner, name="Mine", settings={}),
        GanttTemplateRow(workspace_id=plan.workspace_id, name="Ours", document={}),
        GanttChangeRow(plan_id=plan.id, revision=1, user_id=owner, kind="edit", before={}, after={}, summary={}),
    ]


def test_a_deleted_organization_leaves_no_row(place: Place) -> None:
    for tenant in ("acme", "globex"):
        _write(place, tenant, *_rows())
    place.scheduler.delete_tenant("acme")
    assert [len(_read(place, "acme", model)) for model in MODELS] == [0] * len(MODELS)
    assert [len(_read(place, "globex", model)) for model in MODELS] == [1] * len(MODELS)


def test_a_deleted_account_leaves_the_plan_without_its_name(place: Place) -> None:
    shared = GanttViewRow(workspace_id=uuid.uuid4(), owner_id=None, name="Shared", settings={})
    for tenant in ("acme", "globex"):
        _write(place, tenant, *_rows("mia"))
    _write(place, "acme", *_rows("ben"), shared)

    report = place.scheduler.purge_user("acme", "mia")

    assert report.plugins["products"] == 2  # the membership and the personal view
    assert [r.user_id for r in _read(place, "acme", GanttMemberRow)] == ["ben"]
    assert sorted((r.name, r.owner_id) for r in _read(place, "acme", GanttViewRow)) == [
        ("Mine", "ben"),
        ("Shared", None),
    ]
    assert [r.owner_id for r in _read(place, "acme", GanttPlanRow)] == [None, "ben"]  # the plan stays
    assert [r.user_id for r in _read(place, "acme", GanttChangeRow)] == [None, "ben"]

    assert [r.owner_id for r in _read(place, "globex", GanttPlanRow)] == ["mia"]
    assert [r.user_id for r in _read(place, "globex", GanttMemberRow)] == ["mia"]
    assert [r.owner_id for r in _read(place, "globex", GanttViewRow)] == ["mia"]
    assert [r.user_id for r in _read(place, "globex", GanttChangeRow)] == ["mia"]


def test_purging_an_account_again_changes_nothing(place: Place) -> None:
    _write(place, "acme", *_rows("mia"))

    def left() -> list[Any]:
        return [
            [(r.id, r.updated_at) for r in _read(place, "acme", model)]
            for model in (GanttPlanRow, GanttMemberRow, GanttViewRow, GanttChangeRow)
        ]

    place.scheduler.purge_user("acme", "mia")
    after_once = left()
    assert place.scheduler.purge_user("acme", "mia").plugins["products"] == 0
    assert left() == after_once


@pytest.mark.parametrize("twice", ["link", "member", "revision"])
def test_what_a_plan_holds_only_once(place: Place, twice: str) -> None:
    plan, source, target = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()

    def row() -> object:
        if twice == "link":
            return GanttLinkRow(plan_id=plan, source_id=source, target_id=target, type="fs", lag=0)
        if twice == "member":
            return GanttMemberRow(plan_id=plan, user_id="mia", role="viewer")
        return GanttChangeRow(plan_id=plan, revision=1, user_id="mia", kind="edit", before={}, after={}, summary={})

    _write(place, "acme", row())
    _write(place, "globex", row())  # another organization's is its own
    with pytest.raises(IntegrityError):
        _write(place, "acme", row())
