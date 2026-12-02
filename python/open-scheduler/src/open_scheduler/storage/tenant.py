"""The automatic tenant filter (spec §4.4).

Our own `OSSession` subclass carries one tenant in `session.info`. Every ORM select, relationship load, update and
delete on a `TenantScoped` table gets `tenant_id = :tenant` added; every flush fills in `tenant_id` and refuses objects
of another tenant. A session without a tenant raises instead of returning every tenant's rows. The host's own sessions
and engine are never touched.
"""

from itertools import chain
from typing import Any, cast

from sqlalchemy import event
from sqlalchemy.orm import ORMExecuteState, Session, UOWTransaction, with_loader_criteria
from sqlalchemy.sql.elements import ClauseElement
from sqlalchemy.sql.util import find_tables

from .base import TenantScoped

__all__ = ["TENANT_KEY", "CrossTenantError", "OSSession", "TenantNotSetError", "session_tenant"]

TENANT_KEY = "open_scheduler.tenant_id"


class TenantNotSetError(RuntimeError):
    """A statement on our tables ran in a session that has no tenant (or the statement kind isn't filtered)."""


class CrossTenantError(RuntimeError):
    """A flush contained an object that belongs to another tenant."""


class OSSession(Session):
    """The library's session class. Create it through `Database.session(tenant_id)`."""


def session_tenant(session: Session) -> str:
    tenant = session.info.get(TENANT_KEY)
    if not isinstance(tenant, str) or not tenant:
        raise TenantNotSetError("this session has no tenant; open it with Database.session(tenant_id)")
    return tenant


def _tenant_tables() -> set[Any]:
    from .base import Base

    return {mapper.local_table for mapper in Base.registry.mappers if issubclass(mapper.class_, TenantScoped)}


def _touches_tenant_tables(state: ORMExecuteState) -> bool:
    if any(issubclass(mapper.class_, TenantScoped) for mapper in state.all_mappers):
        return True
    tables = _tenant_tables()
    found = find_tables(
        cast(ClauseElement, state.statement), include_aliases=True, include_joins=True, include_crud=True
    )
    return any(getattr(table, "element", table) in tables or table in tables for table in found)


@event.listens_for(OSSession, "do_orm_execute")
def _add_tenant_criteria(state: ORMExecuteState) -> None:
    if not (state.is_select or state.is_update or state.is_delete or state.is_insert):
        return
    if not _touches_tenant_tables(state):
        return
    tenant = session_tenant(state.session)
    if state.is_insert:
        raise TenantNotSetError("insert statements on tenant tables are not supported; use Session.add()")
    state.statement = state.statement.options(
        with_loader_criteria(TenantScoped, lambda cls: cls.tenant_id == tenant, include_aliases=True)
    )


@event.listens_for(OSSession, "before_flush")
def _check_flush(session: Session, flush_context: UOWTransaction, instances: object) -> None:
    scoped = [obj for obj in chain(session.new, session.dirty, session.deleted) if isinstance(obj, TenantScoped)]
    if not scoped:
        return
    tenant = session_tenant(session)
    new = set(session.new)
    for obj in scoped:
        current = getattr(obj, "tenant_id", None)
        if current is None and obj in new:
            obj.tenant_id = tenant
        elif current != tenant:
            raise CrossTenantError(f"{type(obj).__name__} belongs to another tenant")
