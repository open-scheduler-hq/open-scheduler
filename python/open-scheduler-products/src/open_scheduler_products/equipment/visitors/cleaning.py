"""What goes with time (M10 spec §6.5), every hour: asks nobody confirmed within a day; the client's hash a day after
the ask; a visitor's name, email and note 30 days after their booking ended, or was called off; and links whose item or
category is gone. A loan that is out keeps its person until it's back; one who had their data deleted meanwhile goes
then."""

import uuid
from datetime import timedelta
from typing import Final

from sqlalchemy import delete, or_, select, union, update
from sqlalchemy.engine import Engine

from open_scheduler.plugins import JobKind, Running, Schedule
from open_scheduler.service import SchedulerSession
from open_scheduler.storage.models import Resource

from ...models import BookingLinkRow, EquipmentCategoryRow, VisitRow
from .codes import drop_codes, wipe
from .links import drop_links, lock_visits
from .visits import booking_of, kept_until

__all__ = ["clean", "job_kinds", "schedules"]

CLEAN: Final = "products.visitors_clean"
DAY: Final = timedelta(days=1)
_CHUNK: Final = 200


def clean(session: SchedulerSession) -> None:
    now = session.now()
    with session.write() as s:
        known = select(EquipmentCategoryRow.resource_type_id)
        items = select(Resource.id).where(Resource.resource_type_id.in_(known))
        lost = BookingLinkRow.target_id.not_in(union(known, items))
        drop_links(session, lost)
    with session.write() as s:
        counted = VisitRow.client.is_not(None), VisitRow.created_at <= now - DAY
        lock_visits(s, *counted)
        s.execute(update(VisitRow).where(*counted).values(client=None).execution_options(synchronize_session=False))
    after = None
    while True:
        with session.read() as s:
            due = or_(VisitRow.created_at <= now - DAY, VisitRow.leaving.is_(True))
            old = select(VisitRow).where(due).order_by(VisitRow.id).limit(_CHUNK)
            rows = list(s.scalars(old if after is None else old.where(VisitRow.id > after)))
            gone: list[uuid.UUID] = []
            for row in rows:
                booking = booking_of(session, row)
                out = booking is not None and booking.checked_out_at is not None and booking.returned_at is None
                if row.name is None or (not out and kept_until(row, booking) <= now):
                    gone.append(row.id)
        if gone:
            with session.write() as s:
                lock_visits(s, VisitRow.id.in_(gone))
                left = list(s.scalars(select(VisitRow).where(VisitRow.id.in_(gone), VisitRow.created_at > now - DAY)))
                wipe(s, session.tenant_id, left)  # the row itself stays a day, for the limits
                old = VisitRow.id.in_(gone), VisitRow.created_at <= now - DAY
                s.execute(delete(VisitRow).where(*old).execution_options(synchronize_session=False))
                drop_codes(s, session.tenant_id, gone)
        if len(rows) < _CHUNK:
            return
        after = rows[-1].id


def _run(running: Running) -> None:
    clean(running.session)


def _tenants(engine: Engine) -> list[str]:
    with engine.connect() as connection:
        found = union(select(VisitRow.tenant_id), select(BookingLinkRow.tenant_id))
        return sorted(connection.scalars(found))


def job_kinds() -> list[JobKind]:
    return [JobKind(CLEAN, _run)]


def schedules() -> list[Schedule]:
    return [Schedule(CLEAN, CLEAN, "PT1H", tenants=_tenants)]
