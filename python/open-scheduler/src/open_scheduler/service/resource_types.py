"""Resource type operations. Reading needs only a user; changes need `tenant.admin` (spec §4.7)."""

import uuid

from sqlalchemy import select

from ..engine.fields import validate_field_defs
from ..errors import InUse
from ..schemas import Page, ResourceTypeIn, ResourceTypeOut, ResourceTypePatch
from ..storage.models import Resource, ResourceType
from .context import (
    Context,
    check_filters,
    dump_field_defs,
    ensure_external_id_free,
    get_or_404,
    paginate,
    raise_issues,
)
from .convert import resource_type_out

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
            raise_issues(validate_field_defs(data.field_defs))
            ensure_external_id_free(s, ResourceType, data.external_id)
            resource_type = ResourceType(
                name=data.name,
                capacity_unit=data.capacity_unit,
                default_capacity=data.default_capacity,
                field_defs=dump_field_defs(data.field_defs),
                description=data.description,
                meta=data.metadata,
                external_id=data.external_id,
            )
            s.add(resource_type)
            s.flush()
            return resource_type_out(resource_type)

    def update(self, id: uuid.UUID, patch: ResourceTypePatch) -> ResourceTypeOut:
        with self._ctx.write() as s:
            resource_type = get_or_404(s, ResourceType, id)
            self._ctx.authorize("tenant.admin", None)
            changes = patch.changes()
            if "field_defs" in changes and patch.field_defs is not None:
                raise_issues(validate_field_defs(patch.field_defs))
                changes["field_defs"] = dump_field_defs(patch.field_defs)
            if "external_id" in changes:
                ensure_external_id_free(s, ResourceType, changes["external_id"], resource_type.id)
            for name, value in changes.items():
                setattr(resource_type, "meta" if name == "metadata" else name, value)
            s.flush()
            return resource_type_out(resource_type)

    def delete(self, id: uuid.UUID) -> None:
        with self._ctx.write() as s:
            resource_type = get_or_404(s, ResourceType, id)
            self._ctx.authorize("tenant.admin", None)
            if s.scalar(select(Resource.id).where(Resource.resource_type_id == id).limit(1)) is not None:
                raise InUse("resources still use this resource type", code="resource_type.in_use")
            s.delete(resource_type)
