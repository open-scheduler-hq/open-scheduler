"""Bridge days for a person (M8 spec §4.6; plan decisions 24–26): their own calendar's holidays and days off by
exception, a window that defaults to the workspace's year, names in the asked language."""

from collections.abc import Iterator
from datetime import UTC, date, datetime

import pytest

from open_scheduler.errors import NotFound, ValidationFailed
from open_scheduler.schemas import HolidayRegionIn
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database

from .build import OFFICE, calendar, exception, issue_codes, place, resource, workspace
from .conftest import ALICE
from .series_build import Clock

GERMANY = HolidayRegionIn(country="DE")


@pytest.fixture
def clock() -> Clock:
    return Clock(datetime(2027, 3, 1, 9, tzinfo=UTC))


@pytest.fixture
def s(db: Database, clock: Clock) -> Iterator[SchedulerSession]:
    with Scheduler(db, load_entry_points=False, clock=clock).session("acme", ALICE) as session:
        yield session


def test_ascension_thursday_suggests_the_friday(s: SchedulerSession) -> None:
    ws = workspace(s, "Team", time_zone="Europe/Berlin")
    office = calendar(s, "Germany", weeks=[OFFICE], holidays=[GERMANY])
    alice = resource(s, "Alice", calendar_id=office.id)
    place(s, ws, alice)
    found = s.bridges.suggest(ws.id, resource_id=alice.id, start=date(2027, 5, 1), end=date(2027, 5, 31))
    [may] = found.items
    assert (may.take, may.off.from_, may.off.to, may.off.days) == (
        [date(2027, 5, 7)],
        date(2027, 5, 6),
        date(2027, 5, 9),
        4,
    )
    assert may.holidays == ["Ascension Day"]
    german = s.bridges.suggest(ws.id, resource_id=alice.id, start=date(2027, 5, 1), end=date(2027, 5, 31), locale="de")
    assert german.items[0].holidays == ["Christi Himmelfahrt"]


def test_a_day_off_by_exception_counts_and_the_window_is_the_year(s: SchedulerSession) -> None:
    ws = workspace(s, "Team", time_zone="Europe/Berlin")
    office = calendar(s, "Plain", weeks=[OFFICE], exceptions=[exception("2027-09-16", name="Company day")])
    bob = resource(s, "Bob", calendar_id=office.id)
    place(s, ws, bob)
    found = s.bridges.suggest(ws.id, resource_id=bob.id)  # 2027, the workspace's year on the clock
    assert [(b.take, b.holidays) for b in found.items] == [([date(2027, 9, 17)], ["Company day"])]


def test_the_window_and_the_resource_are_checked(s: SchedulerSession) -> None:
    ws = workspace(s, "Team", time_zone="Europe/Berlin")
    office = calendar(s, "Plain", weeks=[OFFICE])
    inside, outside = resource(s, "In", calendar_id=office.id), resource(s, "Out", calendar_id=office.id)
    place(s, ws, inside)
    for start, end in ((date(2027, 6, 1), date(2027, 5, 1)), (date(2027, 1, 1), date(2028, 1, 3))):
        with pytest.raises(ValidationFailed) as refused:
            s.bridges.suggest(ws.id, resource_id=inside.id, start=start, end=end)
        assert issue_codes(refused.value) == [("bridge.window", ("to",))]
    for max_days in (0, 4):
        with pytest.raises(ValidationFailed) as refused:
            s.bridges.suggest(ws.id, resource_id=inside.id, max_days=max_days)
        assert issue_codes(refused.value) == [("value.invalid", ("max_days",))]
    with pytest.raises(NotFound):
        s.bridges.suggest(ws.id, resource_id=outside.id)
    assert s.bridges.suggest(ws.id, resource_id=inside.id).items == []  # no holidays, no exceptions
