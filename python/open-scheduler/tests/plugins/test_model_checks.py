"""What the library checks of the models on its `Base` when plugins load (M4 spec §6): table names, the tenant filter or
`SystemTable`, and keys to the core's tables that cascade with the tenant. The models here are on a base of the tests'
own, served through a patched `_mappers`, so the library's `Base` stays as it is."""

import uuid
from collections.abc import Callable

import pytest
from sqlalchemy import ForeignKeyConstraint, Integer, Uuid
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

import open_scheduler.storage.model_checks as model_checks
from open_scheduler.plugins import PluginError, Plugins
from open_scheduler.storage import Record, SystemTable
from open_scheduler.storage.model_checks import check_models

TO_BOOKING = (["tenant_id", "booking_id"], ["os_booking.tenant_id", "os_booking.id"])


class Other(DeclarativeBase):
    pass


class HostThing(Other):
    __tablename__ = "host_thing"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)


class FakeCore(Other):
    __tablename__ = "os_fake"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)


class Loose(Other):
    """Neither tenant-scoped nor a system table: it would lose the tenant filter."""

    __tablename__ = "osp_notes_loose"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)


class Pinned(Record, Other):
    """A key to a core table that doesn't cascade: the core's deletes would fail."""

    __tablename__ = "osp_notes_pinned"
    __table_args__ = (ForeignKeyConstraint(*TO_BOOKING),)

    booking_id: Mapped[uuid.UUID] = mapped_column(Uuid)


class Untenanted(Record, Other):
    """A cascading key to a core table without the tenant in it."""

    __tablename__ = "osp_notes_untenanted"
    __table_args__ = (ForeignKeyConstraint(["booking_id"], ["os_booking.id"], ondelete="CASCADE"),)

    booking_id: Mapped[uuid.UUID] = mapped_column(Uuid)


class Good(Record, Other):
    __tablename__ = "osp_notes_good"
    __table_args__ = (ForeignKeyConstraint(*TO_BOOKING, ondelete="CASCADE"),)

    booking_id: Mapped[uuid.UUID] = mapped_column(Uuid)


class Shared(SystemTable, Other):
    __tablename__ = "osp_notes_shared"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)


@pytest.fixture
def models(monkeypatch: pytest.MonkeyPatch) -> Callable[..., None]:
    """Check these models instead of the library's."""

    def use(*classes: type[Other]) -> None:
        monkeypatch.setattr(model_checks, "_mappers", lambda: [cls.__mapper__ for cls in classes])

    return use


def test_a_model_on_the_base_has_a_core_or_a_plugin_table(models: Callable[..., None]) -> None:
    models(HostThing)
    with pytest.raises(PluginError, match=r"test_model_checks\.HostThing.*'host_thing'.*osp_"):
        check_models(["notes"])


def test_only_the_librarys_models_have_core_tables(models: Callable[..., None]) -> None:
    models(FakeCore)
    with pytest.raises(PluginError, match=r"test_model_checks\.FakeCore.*'os_fake'"):
        check_models(["notes"])


def test_a_plugin_table_is_tenant_scoped_or_a_system_table(models: Callable[..., None]) -> None:
    models(Loose)
    with pytest.raises(PluginError, match=r"plugin 'notes'.*'osp_notes_loose'.*SystemTable"):
        check_models(["notes"])
    with pytest.raises(PluginError, match=r"test_model_checks\.Loose.*'osp_notes_loose'"):
        check_models([])  # of no active plugin: named by its module


@pytest.mark.parametrize("model", [Pinned, Untenanted])
def test_an_active_plugins_key_to_a_core_table_cascades_with_the_tenant(
    models: Callable[..., None], model: type[Other]
) -> None:
    models(model)
    with pytest.raises(PluginError, match=rf"plugin 'notes'.*'{model.__tablename__}'.*os_booking"):
        check_models(["notes"])
    check_models([])  # an inactive plugin's tables aren't migrated: their keys aren't checked


def test_valid_models_pass(models: Callable[..., None]) -> None:
    models(Good, Shared)
    check_models(["notes"])


def test_the_models_are_checked_when_plugins_load(models: Callable[..., None]) -> None:
    models(Loose)
    with pytest.raises(PluginError, match="'osp_notes_loose'"):
        Plugins(load_entry_points=False)


def test_the_librarys_own_models_and_the_test_plugins_pass() -> None:
    check_models(["notes"])
