"""Booking type operations (spec §2.2). Changes need `workspace.admin` on the type's workspace."""

import uuid

from sqlalchemy import select

from ..engine.fields import Issue, validate_field_defs
from ..errors import InUse
from ..schemas import BookingTypeIn, BookingTypeOut, BookingTypePatch, Page
from ..storage.models import Booking, BookingType, Workspace
from .context import (
    Context,
    check_filters,
    dump_field_defs,
    ensure_external_id_free,
    get_or_404,
    lookup,
    paginate,
    raise_issues,
)
from .convert import booking_type_out, workspace_out

__all__ = ["BookingTypes"]


class BookingTypes:
    def __init__(self, ctx: Context) -> None:
        self._ctx = ctx

    def list(
        self,
        workspace_id: uuid.UUID,
        *,
        limit: int = 100,
        cursor: str | None = None,
        external_id: str | None = None,
    ) -> Page[BookingTypeOut]:
        check_filters(external_id=external_id)
        with self._ctx.read() as s:
            workspace = get_or_404(s, Workspace, workspace_id)
            self._ctx.authorize("workspace.view", workspace_out(workspace))
            base = select(BookingType).where(BookingType.workspace_id == workspace_id)
            if external_id is not None:
                base = base.where(BookingType.external_id == external_id)
            return paginate(s, base, BookingType, limit=limit, cursor=cursor, convert=booking_type_out)

    def get(self, id: uuid.UUID) -> BookingTypeOut:
        with self._ctx.read() as s:
            booking_type = get_or_404(s, BookingType, id)
            workspace = get_or_404(s, Workspace, booking_type.workspace_id)
            self._ctx.authorize("workspace.view", workspace_out(workspace))
            return booking_type_out(booking_type)

    def create(self, data: BookingTypeIn) -> BookingTypeOut:
        with self._ctx.write() as s:
            issues: list[Issue] = []
            workspace = lookup(s, Workspace, data.workspace_id, ("workspace_id",), issues)
            raise_issues(issues)
            assert workspace is not None
            self._ctx.authorize("workspace.admin", workspace_out(workspace))
            raise_issues(validate_field_defs(data.field_defs))
            ensure_external_id_free(s, BookingType, data.external_id)
            booking_type = BookingType(
                workspace_id=workspace.id,
                name=data.name,
                color=data.color,
                field_defs=dump_field_defs(data.field_defs),
                blocks=data.blocks.value,
                default_amount=data.default_amount,
                on_conflict=data.on_conflict.value,
                description=data.description,
                meta=data.metadata,
                external_id=data.external_id,
            )
            s.add(booking_type)
            s.flush()
            return booking_type_out(booking_type)

    def update(self, id: uuid.UUID, patch: BookingTypePatch) -> BookingTypeOut:
        with self._ctx.write() as s:
            booking_type = get_or_404(s, BookingType, id)
            workspace = get_or_404(s, Workspace, booking_type.workspace_id)
            self._ctx.authorize("workspace.admin", workspace_out(workspace))
            changes = patch.changes()
            if "field_defs" in changes and patch.field_defs is not None:
                raise_issues(validate_field_defs(patch.field_defs))
                changes["field_defs"] = dump_field_defs(patch.field_defs)
            if "external_id" in changes:
                ensure_external_id_free(s, BookingType, changes["external_id"], booking_type.id)
            for name, value in changes.items():
                if name in ("blocks", "on_conflict"):
                    value = value.value
                setattr(booking_type, "meta" if name == "metadata" else name, value)
            s.flush()
            return booking_type_out(booking_type)

    def delete(self, id: uuid.UUID) -> None:
        with self._ctx.write() as s:
            booking_type = get_or_404(s, BookingType, id)
            workspace = get_or_404(s, Workspace, booking_type.workspace_id)
            self._ctx.authorize("workspace.admin", workspace_out(workspace))
            if s.scalar(select(Booking.id).where(Booking.booking_type_id == id).limit(1)) is not None:
                raise InUse("bookings still use this booking type", code="booking_type.in_use")
            s.delete(booking_type)
