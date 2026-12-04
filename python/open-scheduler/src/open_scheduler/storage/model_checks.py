"""What the library checks of the models on its `Base` when plugins load (M4 spec §6), so that a plugin's table can't
lose the tenant filter by a forgotten mixin, nor make the core's deletes fail by a key that doesn't cascade.

1. A table is the library's (`os_…`, from `open_scheduler.storage.models`) or a plugin's (`osp_…`).
2. A plugin's model is tenant-scoped (`Record`, `TenantScoped`) or a `SystemTable`.
3. An active plugin's key to a core table cascades on delete and carries the tenant, as the core's own keys do.
4. Every table on the `Base` has a model: the tenant filter covers models, so a plain `Table` would escape it.
"""

from collections.abc import Collection, Iterable
from typing import Any

from sqlalchemy import ForeignKeyConstraint, Table
from sqlalchemy.orm import Mapper

from .base import SystemTable, TenantScoped

__all__ = ["check_models"]

CORE_MODULE = "open_scheduler.storage.models"


def _mappers() -> Iterable[Mapper[Any]]:
    """The models to check: every one on the library's `Base` (tests serve their own)."""
    from .base import Base

    return Base.registry.mappers


def _tables() -> Iterable[Table]:
    """The tables to check for a model: every one on the library's `Base` (tests serve their own)."""
    from .base import Base

    return Base.metadata.tables.values()


def _owner(table: str, active: Collection[str]) -> str | None:
    """The active plugin whose prefix the table has."""
    return next((name for name in active if table.startswith(f"osp_{name}_")), None)


def _target(constraint: ForeignKeyConstraint) -> list[tuple[str, str, str]]:
    """(local column, referred table, referred column) for each column of the key, read from its spec, so a key to a
    table of another metadata needs no lookup."""
    targets: list[tuple[str, str, str]] = []
    for element in constraint.elements:
        *_, table, column = element.target_fullname.split(".")
        targets.append((element.parent.name, table, column))
    return targets


def check_models(active_names: Collection[str]) -> None:
    """Raise `PluginError` for the first model that breaks a rule; `active_names` are the running plugins'. Errors name
    the plugin whose prefix the table has, else the model's module."""
    from ..plugins.declarations import PluginError  # the plugin package imports storage: not at module level

    mapped: set[str] = set()  # the keys of the tables the models map, as `MetaData.tables` has them
    for mapper in _mappers():
        model = mapper.class_
        table = mapper.local_table
        if not isinstance(table, Table):
            continue  # mapped to a join or a select, not to a table
        mapped.add(table.key)
        name = table.name
        where = f"the model {model.__module__}.{model.__qualname__}"
        if name.startswith("os_"):
            if model.__module__ != CORE_MODULE:
                raise PluginError(
                    f"{where} has the table {name!r}, but only the library's models have os_ tables: a plugin's are "
                    "named osp_<plugin>_…"
                )
            continue
        if not name.startswith("osp_"):
            raise PluginError(
                f"{where} has the table {name!r}: models on open_scheduler's Base have the library's os_ tables or a "
                "plugin's osp_<plugin>_ ones"
            )
        owner = _owner(name, active_names)
        named = f"plugin {owner!r}: the model {model.__qualname__}" if owner is not None else where
        if not issubclass(model, (TenantScoped, SystemTable)):
            raise PluginError(
                f"{named} has the table {name!r}, but is neither tenant-scoped (Record, TenantScoped) nor a "
                "SystemTable: a plugin's table keeps the tenant filter, or says it has none"
            )
        if owner is None:
            continue  # an inactive plugin's tables aren't migrated
        for constraint in table.foreign_key_constraints:
            targets = _target(constraint)
            referred = sorted({target for _, target, _ in targets if target.startswith("os_")})
            if not referred:
                continue
            if (constraint.ondelete or "").upper() != "CASCADE":
                raise PluginError(
                    f"{named} has the table {name!r}, whose key to {', '.join(referred)} doesn't cascade on delete: "
                    "give it ondelete='CASCADE', or the core's deletes fail"
                )
            if not any(local == "tenant_id" and column == "tenant_id" for local, _, column in targets):
                raise PluginError(
                    f"{named} has the table {name!r}, whose key to {', '.join(referred)} doesn't carry the tenant: "
                    "key (tenant_id, …) to the core table's (tenant_id, id), as the core's own keys do"
                )
    for table in _tables():
        if table.key not in mapped:
            owner = _owner(table.name, active_names)
            named = f"plugin {owner!r}: the table" if owner is not None else "the table"
            raise PluginError(
                f"{named} {table.name!r} is on open_scheduler's Base with no model, so the tenant filter, which covers "
                "models, would miss it: make it a model that subclasses Base with Record (or SystemTable)"
            )
