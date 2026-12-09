"""A quota counted by share (M8 spec §4.4; plan decision 21): an hours quota with `weight: "share"` counts each
resource's working time times the share of its capacity the booking takes."""

from dataclasses import dataclass
from typing import Any

import pytest

from open_scheduler.errors import ValidationFailed
from open_scheduler.schemas import BookingTypeOut, QuotaIn, QuotaOut, QuotaPatch
from open_scheduler.service import SchedulerSession

from .build import alloc, book, booking_type, problems
from .quota_build import Office, balance_of, local, make_office

MONDAY, SATURDAY = local(2027, 3, 1), local(2027, 3, 6)  # 40 working hours: Monday to Friday 09:00–17:00


@dataclass
class Project:
    office: Office
    staffing: BookingTypeOut


@pytest.fixture
def project(s: SchedulerSession) -> Project:
    office = make_office(s)
    return Project(office, booking_type(s, office.ws, "Project"))


def hours_quota(s: SchedulerSession, project: Project, **kw: Any) -> QuotaOut:
    data: dict[str, Any] = {
        "workspace_id": project.office.ws.id,
        "name": "Project hours",
        "booking_type_ids": [project.staffing.id],
        "unit": "working_hours",
        "per": "resource",
        "period": "none",
        "allowance": 1000,
    }
    return s.quotas.create(QuotaIn.model_validate(data | kw))


def test_half_of_a_40_hour_week_is_20_hours(s: SchedulerSession, project: Project) -> None:
    share = hours_quota(s, project, weight="share")
    time = hours_quota(s, project, name="Time")
    assert (share.weight, time.weight) == ("share", "time")
    book(s, project.staffing, MONDAY, SATURDAY, alloc(project.office.alice, 0.5))
    assert balance_of(s, share, project.office.alice).used == 20
    assert balance_of(s, time, project.office.alice).used == 40


def test_a_project_budget_sums_each_persons_share(s: SchedulerSession, project: Project) -> None:
    budget = hours_quota(s, project, per="workspace", weight="share")
    book(s, project.staffing, MONDAY, SATURDAY, alloc(project.office.alice, 0.5), alloc(project.office.bob, 0.5))
    assert balance_of(s, budget, "").used == 40


def test_a_part_timers_share_follows_their_own_calendar(s: SchedulerSession, project: Project) -> None:
    share = hours_quota(s, project, weight="share")
    book(s, project.staffing, MONDAY, SATURDAY, alloc(project.office.chris, 0.5))  # Mon–Wed: 24 hours
    assert balance_of(s, share, project.office.chris).used == 12


@pytest.mark.parametrize("unit", ["days", "bookings"])
def test_share_needs_an_hours_unit(s: SchedulerSession, project: Project, unit: str) -> None:
    with pytest.raises(ValidationFailed) as refused:
        hours_quota(s, project, unit=unit, weight="share")
    assert [(path, params["reason"]) for _, path, params in problems(refused.value)] == [(("weight",), "weight_unit")]


def test_the_weight_is_fixed(s: SchedulerSession, project: Project) -> None:
    quota = hours_quota(s, project, weight="share")
    with pytest.raises(ValidationFailed) as refused:
        s.quotas.update(quota.id, QuotaPatch(weight="time"))
    assert [(path, params["reason"]) for _, path, params in problems(refused.value)] == [(("weight",), "fixed")]
    assert s.quotas.update(quota.id, QuotaPatch(weight="share")).weight == "share"  # the same value is fine
