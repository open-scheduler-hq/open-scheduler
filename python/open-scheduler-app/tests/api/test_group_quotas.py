"""A quota per group in the app: whose groups they are, the app's own tables say, which share the library's database.
The test database fails a test whose thread opens a connection while it holds a write (`WriterWatch`), as a lookup
inside the library's write would."""

from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import select, update

from open_scheduler.errors import RuleRejected
from open_scheduler.schemas import (
    AllocationIn,
    BookingIn,
    BookingPatch,
    BookingTypeIn,
    NodeIn,
    QuotaGrantIn,
    QuotaIn,
    QuotaOut,
    QuotaPatch,
    QuotaRecomputeIn,
    ResourceIn,
    ResourceTypeIn,
    SeriesIn,
    SeriesPatch,
    WorkspaceIn,
)
from open_scheduler.service import SchedulerSession
from open_scheduler.storage.models import QuotaGrant, QuotaUsage
from open_scheduler_app.storage import UserRow, writing

from .conftest import World
from .test_organization_admin import Acme, make_acme

DAY = date(2026, 12, 14)  # a Monday
Book = Callable[[int, int, UserRow], BookingIn]


@pytest.fixture
def acme(world: World) -> Acme:
    return make_acme(world)


def at(hour: int) -> datetime:
    return datetime(2026, 12, 14, tzinfo=UTC) + timedelta(hours=hour)


def lab(ss: SchedulerSession, *groups: object) -> tuple[QuotaOut, Book]:
    """An instrument whose bookings count, in hours a week, for each of these groups: four each."""
    ws = ss.workspaces.create(WorkspaceIn(name="Lab"))
    kind = ss.resource_types.create(ResourceTypeIn(name="Device", default_capacity=Decimal(5), field_defs=[]))
    scope = ss.resources.create(ResourceIn(resource_type_id=kind.id, name="Scope", capacity=Decimal(5), fields={}))
    ss.nodes.create(ws.id, NodeIn(resource_id=scope.id))
    use = ss.booking_types.create(BookingTypeIn(workspace_id=ws.id, name="Use"))
    quota = ss.quotas.create(
        QuotaIn(
            workspace_id=ws.id,
            name="Lab hours",
            booking_type_ids=[use.id],
            unit="hours",
            per="group",
            group_ids=[str(group) for group in groups],
            period="week",
            allowance=Decimal(4),
        )
    )

    def booking(start: int, end: int, who: UserRow) -> BookingIn:
        rows = [AllocationIn(resource_id=scope.id, amount=Decimal(1))]
        return BookingIn(booking_type_id=use.id, start=at(start), end=at(end), resources=rows, booked_for=str(who.id))

    return quota, booking


def used(ss: SchedulerSession, quota: QuotaOut) -> dict[str | None, float]:
    return {b.subject_name: float(b.used) for b in ss.quotas.balances(quota.id, day=DAY).items}


def test_a_booking_for_someone_else_counts_in_their_group(acme: Acme) -> None:
    ours, theirs = acme.group("Imaging", acme.carol), acme.group("Optics", acme.bob)
    with acme.library(acme.alice) as ss:
        quota, booking = lab(ss, ours)
        made = ss.bookings.create(booking(8, 10, acme.carol))
        assert used(ss, quota) == {"Imaging": 2}
        with pytest.raises(RuleRejected) as refused:
            ss.bookings.create(booking(11, 14, acme.carol))
        assert refused.value.issues[0].params["group_name"] == "Imaging"
        ss.bookings.update(made.id, BookingPatch(end=at(11)))
        assert used(ss, quota) == {"Imaging": 3}
        ss.bookings.create(booking(8, 10, acme.bob))
        ss.quotas.update(quota.id, QuotaPatch(group_ids=[str(ours), str(theirs)]))
        assert used(ss, quota) == {"Imaging": 3, "Optics": 2}
        ss.bookings.update(made.id, BookingPatch(booked_for=str(acme.bob.id), end=at(9)))
        assert ss.quotas.recompute(quota.id, QuotaRecomputeIn()).bookings == 2
        assert used(ss, quota) == {"Imaging": 0, "Optics": 3}


def test_a_series_for_someone_else_counts_in_their_group(acme: Acme) -> None:
    ours, theirs = acme.group("Imaging", acme.carol), acme.group("Optics", acme.bob)
    with acme.library(acme.alice) as ss:
        quota, booking = lab(ss, ours, theirs)
        data = booking(8, 9, acme.carol).model_dump(include={"booking_type_id", "start", "end", "booked_for"})
        rows = booking(8, 9, acme.carol).resources
        made = ss.series.create(SeriesIn(**data, resources=rows, rule="FREQ=DAILY;COUNT=2", time_zone="UTC"))
        assert used(ss, quota) == {"Imaging": 2, "Optics": 0}
        ss.series.update(made.id, SeriesPatch(booked_for=str(acme.bob.id)))
        assert used(ss, quota) == {"Imaging": 0, "Optics": 2}


def test_a_disabled_member_keeps_counting_where_they_did(acme: Acme) -> None:
    """The app's hooks know a disabled account as nobody."""
    ours = acme.group("Imaging", acme.carol)
    with acme.library(acme.alice) as ss:
        quota, booking = lab(ss, ours)
        made = ss.bookings.create(booking(8, 12, acme.carol))
        with writing(acme.world.database) as s:
            s.execute(update(UserRow).where(UserRow.id == acme.carol.id).values(disabled_at=at(0)))
        ss.bookings.update(made.id, BookingPatch(end=at(11)))
        assert ss.quotas.recompute(quota.id, QuotaRecomputeIn()).bookings == 1
        assert used(ss, quota) == {"Imaging": 3}


def test_a_group_deleted_in_the_app_leaves_the_quota_with_its_usage_and_its_grants(acme: Acme) -> None:
    ours = acme.group("Imaging", acme.carol)
    with acme.library(acme.alice) as ss:
        quota, booking = lab(ss, ours)
        ss.quota_grants.create(quota.id, QuotaGrantIn(subject=str(ours), amount=Decimal(1), valid_from=DAY))
        ss.bookings.create(booking(8, 13, acme.carol))
    assert acme.call(acme.alice, "DELETE", f"/organization/groups/{ours}").status_code == 204
    with acme.library(acme.alice) as ss:
        assert ss.quotas.get(quota.id).group_ids == []
        assert ss.quotas.balances(quota.id, day=DAY).items == []
        ss.bookings.create(booking(14, 20, acme.carol))  # it limits nobody now
    with acme.world.state.scheduler.db.session(str(acme.id)) as raw:
        assert list(raw.scalars(select(QuotaUsage.subject))) == []
        assert list(raw.scalars(select(QuotaGrant.subject))) == []
