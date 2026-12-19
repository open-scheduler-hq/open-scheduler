"""Pro-rated allowances through the service (M8 spec §4.3): a person's allowance follows their
employment dates and part-time week; their own row may say it's final; grants never are pro-rated."""

from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Any

import pytest

from open_scheduler.engine.fields import FieldDef, FieldType
from open_scheduler.errors import ValidationFailed
from open_scheduler.schemas import (
    QuotaAllowanceIn,
    QuotaAllowancePatch,
    QuotaGrantIn,
    QuotaOut,
    QuotaPatch,
    ResourceOut,
)
from open_scheduler.service import SchedulerSession

from .build import calendar, place, problems, resource, resource_type
from .quota_build import MON_TO_WED, Office, annual_leave, balance_of, days_off, make_office

AUGUST = date(2027, 8, 2)
BURLG = {"start_field": "joined", "end_field": "left", "part_time_days": 5}


@dataclass
class Staff:
    office: Office
    carol: ResourceOut  # joins on 1 July, works Monday to Wednesday
    dave: ResourceOut  # joins on 2 July, full time
    erin: ResourceOut  # a type without the fields: the whole year, full time
    quota: QuotaOut


@pytest.fixture
def staff(s: SchedulerSession) -> Staff:
    office = make_office(s)
    person = resource_type(
        s,
        "Person",
        field_defs=[
            FieldDef(key="joined", label="Joined", type=FieldType.DATE),
            FieldDef(key="left", label="Left", type=FieldType.DATE),
        ],
    )
    three_days = calendar(s, "Three days", parent=office.germany, weeks=[MON_TO_WED])
    carol = resource(s, "Carol", type_=person, fields={"joined": "2027-07-01"}, calendar_id=three_days.id)
    dave = resource(s, "Dave", type_=person, fields={"joined": "2027-07-02"}, calendar_id=office.germany.id)
    for row in (carol, dave):
        place(s, office.ws, row)
    quota = annual_leave(s, office, allowance=Decimal(30), pro_rate=BURLG)
    return Staff(office, carol, dave, office.alice, quota)


def test_done_when_4_through_the_service(s: SchedulerSession, staff: Staff) -> None:
    carol = balance_of(s, staff.quota, staff.carol, AUGUST)
    assert (carol.allowance, carol.allowance_full, carol.remaining) == (9, 30, 9)
    dave = balance_of(s, staff.quota, staff.dave, AUGUST)
    assert (dave.allowance, dave.allowance_full) == (13, 30)
    erin = balance_of(s, staff.quota, staff.erin, AUGUST)
    assert (erin.allowance, erin.allowance_full) == (30, 30)


def test_the_check_counts_the_pro_rated_allowance(s: SchedulerSession, staff: Staff) -> None:
    mondays = [date(2027, 8, 2), date(2027, 8, 9), date(2027, 8, 16)]
    for monday in mondays:
        days_off(s, staff.office, staff.carol, monday, monday.replace(day=monday.day + 2))  # Mon–Wed: 3 days
    assert balance_of(s, staff.quota, staff.carol, AUGUST).remaining == 0
    with pytest.raises(ValidationFailed) as refused:
        days_off(s, staff.office, staff.carol, date(2027, 8, 23))
    [(code, _, params)] = problems(refused.value)
    assert (code, params["available"], params["used"]) == ("quota.exceeded", 9, 10)


def test_an_own_row_that_says_so_isnt_pro_rated(s: SchedulerSession, staff: Staff) -> None:
    row = s.quota_allowances.create(
        staff.quota.id,
        QuotaAllowanceIn(subject=str(staff.carol.id), amount=Decimal(20), valid_from=date(2027, 1, 1), pro_rate=False),
    )
    assert row.pro_rate is False
    assert balance_of(s, staff.quota, staff.carol, AUGUST).allowance == 20
    s.quota_allowances.update(row.id, QuotaAllowancePatch(pro_rate=True))
    assert balance_of(s, staff.quota, staff.carol, AUGUST).allowance == 6  # 20 × 6/12 × 3/5
    assert balance_of(s, staff.quota, staff.carol, AUGUST).allowance_full == 20


def test_grants_are_never_pro_rated(s: SchedulerSession, staff: Staff) -> None:
    s.quota_grants.create(
        staff.quota.id, QuotaGrantIn(subject=str(staff.carol.id), amount=Decimal(4), valid_from=date(2027, 1, 1))
    )
    found = balance_of(s, staff.quota, staff.carol, AUGUST)
    assert (found.allowance, found.granted, found.remaining) == (9, 4, 13)


def test_a_start_after_the_period_employs_no_day_of_it(s: SchedulerSession, staff: Staff) -> None:
    s.resources.update(staff.dave.id, _fields({"joined": "2028-01-01"}))
    assert balance_of(s, staff.quota, staff.dave, AUGUST).allowance == 0


def test_a_value_that_isnt_a_date_is_no_bound(s: SchedulerSession, staff: Staff) -> None:
    """A type whose `joined` is a text field (types change after a quota is set up)."""
    contractor = resource_type(
        s, "Contractor", field_defs=[FieldDef(key="joined", label="Joined", type=FieldType.TEXT)]
    )
    frank = resource(s, "Frank", type_=contractor, fields={"joined": "soon"}, calendar_id=staff.office.germany.id)
    place(s, staff.office.ws, frank)
    assert balance_of(s, staff.quota, frank, AUGUST).allowance == 30


def test_a_leaver_before_the_joining_date_is_employed_for_no_day(s: SchedulerSession, staff: Staff) -> None:
    s.resources.update(staff.dave.id, _fields({"joined": "2027-07-02", "left": "2027-03-01"}))
    assert balance_of(s, staff.quota, staff.dave, AUGUST).allowance == 0


def test_switching_pro_rating_off_gives_everyone_the_full_allowance(s: SchedulerSession, staff: Staff) -> None:
    s.quotas.update(staff.quota.id, QuotaPatch(pro_rate=None))
    found = balance_of(s, staff.quota, staff.carol, AUGUST)
    assert (found.allowance, found.allowance_full) == (30, 30)


def _fields(values: dict[str, Any]) -> Any:
    from open_scheduler.schemas import ResourcePatch

    return ResourcePatch(fields=values)


def _refusal(s: SchedulerSession, office: Office, **kw: Any) -> list[tuple[tuple[str | int, ...], object]]:
    with pytest.raises(ValidationFailed) as refused:
        annual_leave(s, office, **kw)
    return [(path, params.get("reason")) for _, path, params in problems(refused.value)]


@pytest.fixture
def office(s: SchedulerSession) -> Office:
    return make_office(s)


def test_pro_rating_needs_per_resource(s: SchedulerSession, office: Office) -> None:
    assert _refusal(s, office, per="user", pro_rate=BURLG) == [(("pro_rate",), "pro_rate_per")]


@pytest.mark.parametrize(
    ("period", "by", "refused"),
    [
        ("none", "days", True),
        ("week", "full_months", True),
        ("day", "months_15", True),
        ("week", "days", False),
        ("quarter", "full_months", False),
        ("month", "months_15", False),
    ],
)
def test_pro_rating_and_the_period(s: SchedulerSession, office: Office, period: str, by: str, refused: bool) -> None:
    rule = BURLG | {"by": by}
    if refused:
        assert _refusal(s, office, period=period, pro_rate=rule) == [(("pro_rate",), "pro_rate_period")]
    else:
        assert annual_leave(s, office, period=period, pro_rate=rule).pro_rate is not None


@pytest.mark.parametrize(
    ("rule", "path"),
    [
        ({"start_field": "joined", "end_field": "joined"}, ("pro_rate", "end_field")),
        ({}, ("pro_rate",)),
    ],
)
def test_the_fields_of_a_pro_rating(
    s: SchedulerSession, office: Office, rule: dict[str, Any], path: tuple[str]
) -> None:
    [(found, _)] = _refusal(s, office, pro_rate=rule)
    assert found == path


@pytest.mark.parametrize("rule", [{"part_time_days": 0}, {"part_time_days": 8}, {"by": "weeks"}, {"round": "down"}])
def test_the_options_of_a_pro_rating(s: SchedulerSession, office: Office, rule: dict[str, Any]) -> None:
    with pytest.raises((ValidationFailed, ValueError)):
        annual_leave(s, office, pro_rate=BURLG | rule)


def test_pro_rating_is_returned_with_its_defaults(s: SchedulerSession, office: Office) -> None:
    quota = annual_leave(s, office, pro_rate={"start_field": "joined"})
    assert quota.pro_rate is not None
    assert quota.pro_rate.model_dump() == {
        "start_field": "joined",
        "end_field": None,
        "by": "full_months",
        "part_time_days": None,
        "round": "half_or_more_up",
    }


def test_anonymizing_keeps_a_pro_rated_allowance(s: SchedulerSession, staff: Staff) -> None:
    """The dates and the week a pro-rating reads stay when a resource is anonymized (M10 spec §3.11)."""
    before = balance_of(s, staff.quota, staff.carol, AUGUST)
    s.resources.anonymize(staff.carol.id)
    after = balance_of(s, staff.quota, staff.carol, AUGUST)
    assert (after.allowance, after.remaining) == (before.allowance, before.remaining) == (9, 9)
    assert s.resources.get(staff.carol.id).fields == {"joined": "2027-07-01"}
