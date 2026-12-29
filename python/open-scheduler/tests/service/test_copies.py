"""Copies of a kind's prototype booking type and prototype quota (M10 spec §3.6), by workspace admins and by the
kind's managers, who hold `booking_type.manage:<kind>`."""

from collections.abc import Iterator
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Any

import pytest
from sqlalchemy import func, select

from open_scheduler.engine import Blocks
from open_scheduler.engine.fields import FieldType
from open_scheduler.errors import Forbidden, ValidationFailed
from open_scheduler.hooks import User
from open_scheduler.schemas import (
    BookingTypeCopyIn,
    BookingTypeIn,
    BookingTypeOut,
    BookingTypePatch,
    CarryOverRunIn,
    DurationRuleIn,
    FieldDef,
    Principal,
    QuotaAllowanceIn,
    QuotaAllowancePatch,
    QuotaCopyIn,
    QuotaGrantIn,
    QuotaGrantPatch,
    QuotaIn,
    QuotaOut,
    QuotaPatch,
    QuotaRecomputeIn,
    RoleAssignmentIn,
    RoleIn,
    WorkspaceOut,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database
from open_scheduler.storage.models import Event

from .build import booking_type, problems, workspace
from .test_decide_flows import DecideHooks

LEVEL = FieldDef(key="level", label="Level", type=FieldType.TEXT)
SAME = {"id", "name", "prototype", "external_id", "created_at", "updated_at"}


@dataclass
class Studio:
    ws: WorkspaceOut
    course: BookingTypeOut  # the course prototype
    course_quota: QuotaOut  # its prototype quota
    trip: BookingTypeOut  # the trip prototype
    trip_quota: QuotaOut
    plain: QuotaOut  # a quota that isn't a prototype


def a_quota(s: SchedulerSession, ws: WorkspaceOut, counted: BookingTypeOut, **kw: Any) -> QuotaOut:
    data: dict[str, Any] = {
        "workspace_id": ws.id,
        "name": f"{counted.name} days",
        "booking_type_ids": [counted.id],
        "unit": "days",
        "per": "user",
        "period": "year",
        "allowance": 20,
        "on_exceed": "warn",
        "carry_over": {"max": 5},
    }
    return s.quotas.create(QuotaIn.model_validate(data | kw))


@pytest.fixture
def setup(db: Database) -> Iterator[SchedulerSession]:
    with Scheduler(db, load_entry_points=False).session("acme", User(id="setup")) as session:
        yield session


@pytest.fixture
def studio(setup: SchedulerSession) -> Studio:
    """Mia manages the course kind in the workspace: `booking_type.manage:course` and `workspace.view`."""
    ws = workspace(setup, "Studio")
    course = booking_type(
        setup,
        ws,
        "Course pattern",
        blocks=Blocks.WORKSPACE,
        kind="course",
        prototype=True,
        privacy="private",
        approval="required",
        handover="staff",
        rules=[DurationRuleIn(kind="duration", min="PT30M", max="PT8H")],
        field_defs=[LEVEL],
        tentative=True,
        category="Teaching",
        external_id="bt-course",
    )
    trip = booking_type(setup, ws, "Trip pattern", kind="trip", prototype=True)
    plain_type = booking_type(setup, ws, "Plain", kind="course")
    studio = Studio(
        ws,
        course,
        a_quota(setup, ws, course, prototype=True),
        trip,
        a_quota(setup, ws, trip, prototype=True),
        a_quota(setup, ws, plain_type),
    )
    managers = setup.roles.create(
        RoleIn(name="Course managers", permissions=["workspace.view", "booking_type.manage:course"])
    )
    setup.role_assignments.create(
        RoleAssignmentIn(role_id=managers.id, principal=Principal(kind="user", id="mia"), workspace_id=ws.id)
    )
    return studio


@pytest.fixture
def mia(db: Database) -> Iterator[SchedulerSession]:
    with Scheduler(db, DecideHooks(), load_entry_points=False).session("acme", User(id="mia")) as session:
        yield session


def created_types(s: SchedulerSession) -> int:
    with s.read() as raw:
        return raw.scalar(select(func.count()).select_from(Event).where(Event.type == "booking_type.created")) or 0


def test_a_copy_has_every_property_of_the_prototype_but_its_own(setup: SchedulerSession, studio: Studio) -> None:
    before = created_types(setup)
    copy = setup.booking_types.copy(studio.course.id, BookingTypeCopyIn(name="Spanish"))
    assert created_types(setup) == before + 1
    assert (copy.name, copy.prototype, copy.external_id) == ("Spanish", False, None)
    assert copy.id != studio.course.id
    assert copy.model_dump(exclude=SAME) == studio.course.model_dump(exclude=SAME)
    assert setup.booking_types.get(studio.course.id) == studio.course


def test_a_quota_copy_counts_one_type_of_the_kind(setup: SchedulerSession, studio: Studio) -> None:
    spanish = setup.booking_types.copy(studio.course.id, BookingTypeCopyIn(name="Spanish"))
    copy = setup.quotas.copy(studio.course_quota.id, QuotaCopyIn(booking_type_id=spanish.id, allowance=Decimal(40)))
    assert (copy.name, copy.booking_type_ids, copy.allowance, copy.prototype) == ("Spanish", [spanish.id], 40, False)
    kept = ("per", "unit", "weight", "on_exceed", "period", "carry_over")
    assert copy.model_dump(include=set(kept)) == studio.course_quota.model_dump(include=set(kept))
    walk = setup.booking_types.copy(studio.trip.id, BookingTypeCopyIn(name="Walk"))
    for quota_id, type_id, reason in (
        (studio.course_quota.id, walk.id, "other_kind"),
        (studio.plain.id, spanish.id, "not_a_prototype"),
        (studio.course_quota.id, studio.course.id, "prototype_quota"),
    ):
        with pytest.raises(ValidationFailed) as refused:
            setup.quotas.copy(quota_id, QuotaCopyIn(booking_type_id=type_id))
        assert [params.get("reason") for _, _, params in problems(refused.value)] == [reason]


def test_a_quota_copy_counts_its_type_always(setup: SchedulerSession, studio: Studio) -> None:
    """The days another type counts on in the original say nothing of the copy's."""
    data = QuotaIn(
        workspace_id=studio.ws.id,
        name="From 2027 on",
        booking_type_ids=[booking_type(setup, studio.ws, "Tour pattern", kind="tour", prototype=True).id],
        unit="days",
        per="user",
        period="year",
        prototype=True,
    )
    prototype = setup.quotas.create(data, counts_from=date(2027, 1, 1))
    assert [days.counts_from for days in prototype.counted_days] == [date(2027, 1, 1)]
    tour = setup.booking_types.copy(prototype.booking_type_ids[0], BookingTypeCopyIn(name="Tour"))
    assert setup.quotas.copy(prototype.id, QuotaCopyIn(booking_type_id=tour.id)).counted_days == []


def test_a_kind_manager_copies_and_tunes_their_kind(
    setup: SchedulerSession, studio: Studio, mia: SchedulerSession
) -> None:
    spanish = mia.booking_types.copy(studio.course.id, BookingTypeCopyIn(name="Spanish"))
    mia.booking_types.update(spanish.id, BookingTypePatch(name="Español", color="#112233"))
    mia.booking_types.update(spanish.id, BookingTypePatch(blocks=Blocks.WORKSPACE))  # as stored
    for refused in (
        lambda: mia.booking_types.update(spanish.id, BookingTypePatch(blocks=Blocks.EVERYWHERE)),
        lambda: mia.booking_types.update(studio.course.id, BookingTypePatch(name="Mine")),
        lambda: mia.booking_types.delete(spanish.id),
        lambda: mia.booking_types.create(BookingTypeIn(workspace_id=studio.ws.id, name="New", kind="course")),
    ):
        with pytest.raises(Forbidden):
            refused()
    quota = mia.quotas.copy(studio.course_quota.id, QuotaCopyIn(booking_type_id=spanish.id))
    assert mia.quotas.update(quota.id, QuotaPatch(allowance=Decimal(30))).allowance == 30
    jan, feb = date(2026, 1, 1), date(2026, 2, 1)
    grant = setup.quota_grants.create(quota.id, QuotaGrantIn(subject="ann", amount=Decimal(2), valid_from=jan))
    row = setup.quota_allowances.create(quota.id, QuotaAllowanceIn(subject="ann", amount=Decimal(25), valid_from=jan))
    for refused in (
        lambda: mia.quotas.update(quota.id, QuotaPatch(per="resource")),
        lambda: mia.quotas.recompute(quota.id, QuotaRecomputeIn()),
        lambda: mia.quotas.delete(quota.id),
        lambda: mia.quota_grants.create(quota.id, QuotaGrantIn(subject="ann", amount=Decimal(1), valid_from=feb)),
        lambda: mia.quota_grants.update(grant.id, QuotaGrantPatch(amount=Decimal(3))),
        lambda: mia.quota_grants.delete(grant.id),
        lambda: mia.quota_allowances.create(
            quota.id, QuotaAllowanceIn(subject="bo", amount=Decimal(1), valid_from=jan)
        ),
        lambda: mia.quota_allowances.update(row.id, QuotaAllowancePatch(amount=Decimal(26))),
        lambda: mia.quota_allowances.delete(row.id),
        lambda: mia.quotas.carry_over(quota.id, CarryOverRunIn()),
        lambda: mia.quotas.copy(studio.trip_quota.id, QuotaCopyIn(booking_type_id=spanish.id)),
    ):
        with pytest.raises(Forbidden):
            refused()
    assert mia.booking_types.update(spanish.id, BookingTypePatch(archived=True)).archived
