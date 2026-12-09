"""The quota's settings over time (M8 spec §4; plan decisions 8–13, 22): `carry_over` and `balances`, as stored and
refused. What they do is tested with carry-over (test_carry_over.py) and balances' privacy."""

from decimal import Decimal
from typing import Any

import pytest

from open_scheduler.errors import ValidationFailed
from open_scheduler.schemas import CarryOverIn, QuotaPatch
from open_scheduler.service import SchedulerSession

from .build import problems
from .quota_build import Office, annual_leave, make_office


@pytest.fixture
def office(s: SchedulerSession) -> Office:
    return make_office(s)


def reasons(s: SchedulerSession, office: Office, **kw: Any) -> list[tuple[tuple[str | int, ...], object]]:
    with pytest.raises(ValidationFailed) as refused:
        annual_leave(s, office, **kw)
    return [(path, params.get("reason")) for _, path, params in problems(refused.value)]


def test_the_defaults(s: SchedulerSession, office: Office) -> None:
    quota = annual_leave(s, office)
    assert (quota.carry_over, quota.pro_rate, quota.weight, quota.balances) == (None, None, "time", "everyone")


def test_carry_over_is_stored_and_changed(s: SchedulerSession, office: Office) -> None:
    quota = annual_leave(s, office, carry_over={"max": 5, "expires_after": "P3M"})
    assert quota.carry_over is not None
    assert (quota.carry_over.max, quota.carry_over.expires_after) == (Decimal(5), "P3M")
    unlimited = s.quotas.update(quota.id, QuotaPatch(carry_over=CarryOverIn()))
    assert unlimited.carry_over is not None and unlimited.carry_over.max is None
    assert s.quotas.update(quota.id, QuotaPatch(carry_over=None)).carry_over is None


def test_carry_over_needs_a_period(s: SchedulerSession, office: Office) -> None:
    assert reasons(s, office, period="none", carry_over={}) == [(("carry_over",), "carry_over_period")]


@pytest.mark.parametrize("expiry", ["P0D", "PT5H", "P1DT1H", "3 months", "P11Y"])
def test_an_expiry_must_be_whole_days_or_more(s: SchedulerSession, office: Office, expiry: str) -> None:
    assert reasons(s, office, carry_over={"expires_after": expiry}) == [(("carry_over", "expires_after"), "expiry")]


def test_a_negative_cap_is_refused(s: SchedulerSession, office: Office) -> None:
    with pytest.raises((ValidationFailed, ValueError)):
        annual_leave(s, office, carry_over={"max": -1})


def test_balances_own_is_stored_and_changed(s: SchedulerSession, office: Office) -> None:
    quota = annual_leave(s, office, balances="own")
    assert quota.balances == "own"
    assert s.quotas.update(quota.id, QuotaPatch(balances="everyone")).balances == "everyone"
