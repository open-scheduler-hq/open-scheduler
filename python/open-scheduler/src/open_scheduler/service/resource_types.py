"""Resource type operations. Reading needs only a user; changes need `tenant.admin` (spec §4.7)."""

import uuid
from collections.abc import Sequence
from functools import partial

from sqlalchemy import or_, select

from ..engine.fields import Issue, validate_field_defs
from ..errors import InUse
from ..schemas import Page, ResourceTypeIn, ResourceTypeOut, ResourceTypePatch
from ..storage import OSSession
from ..storage.models import Calendar, Resource, ResourceType
from . import events
from .context import (
    Context,
    check_filters,
    dump_field_defs,
    ensure_external_id_free,
    field_defs,
    field_shape_issues,
    get_or_404,
    lookup_shared,
    paginate,
    raise_issues,
)
from .convert import resource_type_out
from .files import require_store_for

__all__ = ["ResourceTypes"]


class ResourceTypes:
    def __init__(self, ctx: Context) -> None:
        self._ctx = ctx

    def list(
        self, *, limit: int = 100, cursor: str | None = None, external_id: str | None = None
    ) -> Page[ResourceTypeOut]:
        check_filters(external_id=external_id)
        with self._ctx.read() as s:
            base = select(ResourceType)
            if external_id is not None:
                base = base.where(ResourceType.external_id == external_id)
            return paginate(s, base, ResourceType, limit=limit, cursor=cursor, convert=resource_type_out)

    def get(self, id: uuid.UUID) -> ResourceTypeOut:
        with self._ctx.read() as s:
            return resource_type_out(get_or_404(s, ResourceType, id))

    def create(self, data: ResourceTypeIn) -> ResourceTypeOut:
        with self._ctx.write() as s:
            self._ctx.authorize("tenant.admin", None)
            require_store_for(self._ctx, (), data.field_defs)
            issues = validate_field_defs(data.field_defs, self._ctx.plugins.field_types)
            if data.calendar_id is not None:
                lookup_shared(s, Calendar, data.calendar_id, ("calendar_id",), issues)
            raise_issues(issues)
            ensure_external_id_free(s, ResourceType, data.external_id)
            resource_type = ResourceType(
                name=data.name,
                capacity_unit=data.capacity_unit,
                default_capacity=data.default_capacity,
                field_defs=dump_field_defs(data.field_defs),
                calendar_id=data.calendar_id,
                description=data.description,
                meta=data.metadata,
                external_id=data.external_id,
            )
            s.add(resource_type)
            s.flush()
            out = resource_type_out(resource_type)
            events.created(s, "resource_type", out, workspace_id=None)
            return out

    def update(self, id: uuid.UUID, patch: ResourceTypePatch) -> ResourceTypeOut:
        with self._ctx.write() as s:
            resource_type = get_or_404(s, ResourceType, id)
            self._ctx.authorize("tenant.admin", None)
            before = resource_type_out(resource_type)
            changes = patch.changes()
            issues: list[Issue] = []
            if "field_defs" in changes and patch.field_defs is not None:
                stored = field_defs(resource_type.field_defs)
                require_store_for(self._ctx, stored, patch.field_defs)
                issues.extend(validate_field_defs(patch.field_defs, self._ctx.plugins.field_types, stored))
                held = partial(_resources_hold, s, resource_type.id)
                issues.extend(field_shape_issues(stored, patch.field_defs, holds_values=held, allow_principals=True))
                changes["field_defs"] = dump_field_defs(patch.field_defs)
            if changes.get("calendar_id") is not None:
                lookup_shared(s, Calendar, changes["calendar_id"], ("calendar_id",), issues)
            raise_issues(issues)
            if "external_id" in changes:
                ensure_external_id_free(s, ResourceType, changes["external_id"], resource_type.id)
            for name, value in changes.items():
                setattr(resource_type, "meta" if name == "metadata" else name, value)
            s.flush()
            out = resource_type_out(resource_type)
            events.updated(s, "resource_type", before, out, workspace_id=None)
            return out

    def delete(self, id: uuid.UUID) -> None:
        with self._ctx.write() as s:
            resource_type = get_or_404(s, ResourceType, id)
            self._ctx.authorize("tenant.admin", None)
            if s.scalar(select(Resource.id).where(Resource.resource_type_id == id).limit(1)) is not None:
                raise InUse("resources still use this resource type", code="resource_type.in_use")
            events.deleted(s, "resource_type", resource_type_out(resource_type), workspace_id=None)
            s.delete(resource_type)


def _resources_hold(s: OSSession, type_id: uuid.UUID, keys: Sequence[str]) -> bool:
    """Whether a resource of the type holds a value under one of `keys` (M8 spec §2.2)."""
    held = or_(*(Resource.fields[key].as_string().is_not(None) for key in keys))
    return s.scalar(select(Resource.id).where(Resource.resource_type_id == type_id, held).limit(1)) is not None
