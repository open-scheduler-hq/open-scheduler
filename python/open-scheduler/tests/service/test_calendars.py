"""Calendars: validation, inheritance, working time, cycles and depth, deletion, the clock (M2 spec §3)."""

from datetime import UTC, datetime, timedelta, timezone
from decimal import Decimal

import pytest
from sqlalchemy import select

from open_scheduler.errors import Forbidden, InUse, NotFound, ValidationFailed
from open_scheduler.hooks import AuthCheck
from open_scheduler.ids import uuid7
from open_scheduler.plugins import Plugins
from open_scheduler.schemas import (
    CalendarIn,
    CalendarPatch,
    HolidayRegionIn,
    ResourceIn,
    ResourcePatch,
    ResourceTypeIn,
    ResourceTypePatch,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.service.calendars import calendar_levels, resolved_calendars, resource_calendar_id
from open_scheduler.service.context import Context
from open_scheduler.storage import Database
from open_scheduler.storage.models import Resource

from .build import OFFICE, calendar, exception, issue_codes, resource, utc, week
from .conftest import ALICE

BAVARIA = HolidayRegionIn(country="DE", subdivision="BY")


def problems(error: ValidationFailed) -> list[tuple[str, tuple[str | int, ...], dict[str, object]]]:
    return [(issue.code, tuple(issue.path), dict(issue.params)) for issue in error.issues]


def test_create_read_update_delete(s: SchedulerSession) -> None:
    office = calendar(
        s,
        weeks=[OFFICE],
        holidays=[BAVARIA],
        exceptions=[exception("2026-12-24", hours_text="09:00-12:00", name="Christmas Eve", day_value=Decimal("0.5"))],
        description="Munich",
        metadata={"site": "M"},
        external_id="cal-1",
    )
    assert s.calendars.get(office.id) == office
    assert (office.name, office.parent_id, office.time_zone, office.weeks) == (
        "Office",
        None,
        "Europe/Berlin",
        [OFFICE],
    )
    assert (office.holidays[0].country, office.holidays[0].subdivision) == ("DE", "BY")
    assert (office.exceptions[0].name, office.exceptions[0].day_value) == ("Christmas Eve", Decimal("0.5"))
    assert [c.id for c in s.calendars.list().items] == [office.id]
    assert [c.id for c in s.calendars.list(external_id="cal-1").items] == [office.id]
    renamed = s.calendars.update(office.id, CalendarPatch(name="Munich office", exceptions=[]))
    assert (renamed.name, renamed.exceptions, renamed.weeks, renamed.description) == (
        "Munich office",
        [],
        [OFFICE],
        "Munich",
    )
    s.calendars.delete(office.id)
    with pytest.raises(NotFound):
        s.calendars.get(office.id)
    with pytest.raises(NotFound):
        s.calendars.update(office.id, CalendarPatch(name="x"))
    with pytest.raises(NotFound):
        s.calendars.delete(office.id)


def test_week_patterns_need_one_base_and_distinct_dates(s: SchedulerSession) -> None:
    with pytest.raises(ValidationFailed) as error:
        calendar(s, weeks=[OFFICE, week(mon="09:00-12:00")])
    assert problems(error.value) == [("calendar.duplicate_week", ("weeks", 1, "from"), {"from": None})]
    with pytest.raises(ValidationFailed) as error:
        calendar(s, weeks=[OFFICE, week("2027-01-01", mon="09:00-12:00"), week("2027-01-01", tue="09:00-12:00")])
    assert problems(error.value) == [("calendar.duplicate_week", ("weeks", 2, "from"), {"from": "2027-01-01"})]
    with pytest.raises(ValidationFailed) as error:
        calendar(s, weeks=[week("2027-01-01", mon="09:00-12:00")])
    assert problems(error.value) == [("value.invalid", ("weeks",), {"reason": "missing_base_week"})]


def test_hours_of_a_day_are_sorted_and_dont_overlap(s: SchedulerSession) -> None:
    with pytest.raises(ValidationFailed) as error:
        calendar(
            s,
            weeks=[week(mon="09:00-12:00,11:00-13:00", tue="13:00-17:00,09:00-12:00", wed="09:00-12:00,12:00-13:00")],
            exceptions=[exception("2026-12-24", hours_text="08:00-10:00,09:00-11:00")],
        )
    assert issue_codes(error.value) == [
        ("calendar.hours_overlap", ("weeks", 0, "days", "mon", 1)),
        ("calendar.hours_overlap", ("weeks", 0, "days", "tue", 1)),
        ("calendar.hours_overlap", ("exceptions", 0, "hours", 1)),
    ]


def test_exceptions_dont_overlap(s: SchedulerSession) -> None:
    with pytest.raises(ValidationFailed) as error:
        calendar(
            s,
            exceptions=[
                exception("2026-12-24", "2026-12-26"),
                exception("2026-12-31"),
                exception("2026-12-26", "2026-12-27"),
            ],
        )
    assert issue_codes(error.value) == [("calendar.exceptions_overlap", ("exceptions", 2))]
    with pytest.raises(ValidationFailed):
        s.calendars.update(calendar(s).id, CalendarPatch(exceptions=[exception("2027-01-01"), exception("2027-01-01")]))


@pytest.mark.parametrize(
    ("region", "path", "params"),
    [
        ({"country": "XX"}, ("holidays", 0, "country"), {"part": "country", "value": "XX"}),
        ({"country": "de"}, ("holidays", 0, "country"), {"part": "country", "value": "de"}),
        ({"country": "DEU"}, ("holidays", 0, "country"), {"part": "country", "value": "DEU"}),
        (
            {"country": "DE", "subdivision": "ZZ"},
            ("holidays", 0, "subdivision"),
            {"part": "subdivision", "value": "ZZ"},
        ),
        (
            {"country": "DE", "categories": ["public", "lunar"]},
            ("holidays", 0, "categories", 1),
            {"part": "category", "value": "lunar"},
        ),
    ],
)
def test_holiday_regions_must_be_known(
    s: SchedulerSession, region: dict[str, object], path: tuple[str | int, ...], params: dict[str, object]
) -> None:
    with pytest.raises(ValidationFailed) as error:
        calendar(s, holidays=[HolidayRegionIn.model_validate(region)])
    assert problems(error.value) == [("calendar.unknown_region", path, params)]
    catholic = calendar(
        s, holidays=[HolidayRegionIn(country="DE", subdivision="BY", categories=["public", "catholic"])]
    )
    assert catholic.holidays[0].categories == ["public", "catholic"]


def test_a_calendar_without_a_parent_needs_a_zone(s: SchedulerSession) -> None:
    with pytest.raises(ValidationFailed) as error:
        s.calendars.create(CalendarIn(name="Office"))
    assert problems(error.value) == [("value.invalid", ("time_zone",), {"reason": "required_without_parent"})]
    parent = calendar(s)
    child = calendar(s, "Part-time", parent=parent)
    assert child.time_zone is None
    for target, patch in ((child, CalendarPatch(parent_id=None)), (parent, CalendarPatch(time_zone=None))):
        with pytest.raises(ValidationFailed) as error:
            s.calendars.update(target.id, patch)
        assert issue_codes(error.value) == [("value.invalid", ("time_zone",))]
    moved = s.calendars.update(child.id, CalendarPatch(parent_id=None, time_zone="Europe/Vienna"))
    assert (moved.parent_id, moved.time_zone) == (None, "Europe/Vienna")


def test_a_parent_must_be_a_calendar_of_the_tenant(s: SchedulerSession, scheduler: Scheduler) -> None:
    with scheduler.session("other", ALICE) as other:
        foreign = calendar(other)
    office = calendar(s)
    for missing in (uuid7(), foreign.id):
        with pytest.raises(ValidationFailed) as error:
            s.calendars.create(CalendarIn(name="x", parent_id=missing))
        assert issue_codes(error.value) == [("reference.not_found", ("parent_id",))]
        with pytest.raises(ValidationFailed) as error:
            s.calendars.update(office.id, CalendarPatch(parent_id=missing))
        assert issue_codes(error.value) == [("reference.not_found", ("parent_id",))]


def test_working_time_inherits_the_zone_the_holidays_and_the_exceptions(s: SchedulerSession) -> None:
    company = calendar(
        s,
        "Company",
        weeks=[OFFICE],
        holidays=[BAVARIA],
        exceptions=[exception("2026-12-24", hours_text="09:00-12:00", name="Christmas Eve")],
    )
    part_time = calendar(
        s, "Part-time", parent=company, weeks=[week(**dict.fromkeys(("mon", "tue", "wed", "thu"), "09:00-13:00"))]
    )
    result = s.calendars.working_time(part_time.id, start=utc(2026, 12, 20, 23), end=utc(2026, 12, 27, 23))
    assert (result.calendar_id, result.time_zone) == (part_time.id, "Europe/Berlin")
    assert [(i.start, i.end) for i in result.working] == [
        (utc(2026, 12, 21, 8), utc(2026, 12, 21, 12)),  # Monday to Wednesday: its own hours, 09:00-13:00 in Berlin
        (utc(2026, 12, 22, 8), utc(2026, 12, 22, 12)),
        (utc(2026, 12, 23, 8), utc(2026, 12, 23, 12)),
        (utc(2026, 12, 24, 8), utc(2026, 12, 24, 11)),  # Thursday: the company's Christmas Eve, 09:00-12:00
    ]  # Friday and Saturday are Bavarian holidays, Sunday is off
    assert [(n.start, n.end, n.kind, n.name) for n in result.non_working] == [
        (utc(2026, 12, 20, 23), utc(2026, 12, 21, 8), "off", ""),
        (utc(2026, 12, 21, 12), utc(2026, 12, 22, 8), "off", ""),
        (utc(2026, 12, 22, 12), utc(2026, 12, 23, 8), "off", ""),
        (utc(2026, 12, 23, 12), utc(2026, 12, 23, 23), "off", ""),
        (utc(2026, 12, 23, 23), utc(2026, 12, 24, 8), "exception", "Christmas Eve"),
        (utc(2026, 12, 24, 11), utc(2026, 12, 24, 23), "exception", "Christmas Eve"),
        (utc(2026, 12, 24, 23), utc(2026, 12, 25, 23), "holiday", "Erster Weihnachtstag"),
        (utc(2026, 12, 25, 23), utc(2026, 12, 26, 23), "holiday", "Zweiter Weihnachtstag"),
        (utc(2026, 12, 26, 23), utc(2026, 12, 27, 23), "off", ""),
    ]


def test_a_nearer_exception_wins_on_its_dates(s: SchedulerSession) -> None:
    company = calendar(s, "Company", weeks=[OFFICE], exceptions=[exception("2026-12-24", hours_text="09:00-12:00")])
    team = calendar(s, "Team", parent=company, exceptions=[exception("2026-12-24", name="Team day off")])
    result = s.calendars.working_time(team.id, start=utc(2026, 12, 23, 23), end=utc(2026, 12, 24, 23))
    assert (result.working, [(n.kind, n.name) for n in result.non_working]) == ([], [("exception", "Team day off")])


def test_holiday_names_follow_the_locale(s: SchedulerSession) -> None:
    bavaria = calendar(s, weeks=[OFFICE], holidays=[BAVARIA])

    def names(locale: str | None) -> list[str]:
        window = s.calendars.working_time(
            bavaria.id, start=utc(2026, 12, 24, 23), end=utc(2026, 12, 25, 23), locale=locale
        )
        return [n.name for n in window.non_working]

    assert names(None) == ["Erster Weihnachtstag"]  # the country's own language
    assert names("de") == ["Erster Weihnachtstag"]
    assert names("en") == ["Christmas Day"]
    assert names("en-GB") == ["Christmas Day"]


def test_working_time_windows_are_checked(s: SchedulerSession) -> None:
    office = calendar(s, weeks=[OFFICE])
    with pytest.raises(NotFound):
        s.calendars.working_time(uuid7(), start=utc(2027, 1, 1), end=utc(2027, 1, 2))
    with pytest.raises(ValidationFailed) as error:
        s.calendars.working_time(office.id, start=utc(2027, 1, 1), end=utc(2028, 3, 1))
    assert issue_codes(error.value) == [("time.window_too_large", ("to",))]
    with pytest.raises(ValidationFailed) as error:
        s.calendars.working_time(office.id, start=utc(2027, 1, 2), end=utc(2027, 1, 1))
    assert issue_codes(error.value) == [("value.invalid", ("to",))]
    for start, end, field in (
        (datetime(9998, 12, 30, tzinfo=UTC), datetime(9999, 1, 2, tzinfo=UTC), "to"),
        (datetime(1, 12, 30, tzinfo=UTC), datetime(2, 1, 2, tzinfo=UTC), "from"),
    ):
        with pytest.raises(ValidationFailed) as error:
            s.calendars.working_time(office.id, start=start, end=end)
        assert problems(error.value) == [("value.invalid", (field,), {"reason": "out_of_range"})]
    berlin = timezone(timedelta(hours=1))
    local = s.calendars.working_time(
        office.id, start=datetime(2027, 1, 4, 0, tzinfo=berlin), end=datetime(2027, 1, 5, tzinfo=berlin)
    )
    assert [(i.start, i.end) for i in local.working] == [(utc(2027, 1, 4, 8), utc(2027, 1, 4, 16))]


def test_a_calendar_cant_become_its_own_ancestor(s: SchedulerSession) -> None:
    a, b = calendar(s, "A"), calendar(s, "B")
    assert s.calendars.update(a.id, CalendarPatch(parent_id=b.id)).parent_id == b.id
    for target, parent in ((b, a), (a, a)):
        with pytest.raises(ValidationFailed) as error:
            s.calendars.update(target.id, CalendarPatch(parent_id=parent.id))
        assert issue_codes(error.value) == [("calendar.cycle", ("parent_id",))]


def test_a_chain_is_at_most_five_calendars_long(s: SchedulerSession) -> None:
    chain = [calendar(s, "c1")]
    for number in range(2, 6):
        chain.append(calendar(s, f"c{number}", parent=chain[-1]))
    with pytest.raises(ValidationFailed) as error:
        calendar(s, "c6", parent=chain[-1])
    assert problems(error.value) == [("calendar.too_deep", ("parent_id",), {"max": 5})]


def test_moving_a_calendar_counts_the_calendars_below_it(s: SchedulerSession) -> None:
    x = calendar(s, "x")
    y = calendar(s, "y", parent=x)
    calendar(s, "z", parent=y)  # x has two levels below it
    d1 = calendar(s, "d1")
    d2 = calendar(s, "d2", parent=d1)
    d3 = calendar(s, "d3", parent=d2)
    with pytest.raises(ValidationFailed) as error:
        s.calendars.update(x.id, CalendarPatch(parent_id=d3.id))  # 3 + 3 = 6
    assert issue_codes(error.value) == [("calendar.too_deep", ("parent_id",))]
    assert s.calendars.update(x.id, CalendarPatch(parent_id=d2.id)).parent_id == d2.id  # 2 + 3 = 5
    assert s.calendars.update(x.id, CalendarPatch(name="x2")).name == "x2"  # unchanged parent: not checked again


def test_a_calendar_in_use_cant_be_deleted(s: SchedulerSession) -> None:
    office = calendar(s)
    person = s.resource_types.create(ResourceTypeIn(name="Person", calendar_id=office.id))
    room = resource(s, "Room 1")
    s.resources.update(room.id, ResourcePatch(calendar_id=office.id))
    child = calendar(s, "Part-time", parent=office)
    for used_by, release in (
        ("resource", lambda: s.resources.update(room.id, ResourcePatch(calendar_id=None))),
        ("resource_type", lambda: s.resource_types.update(person.id, ResourceTypePatch(calendar_id=None))),
        ("calendar", lambda: s.calendars.delete(child.id)),
    ):
        with pytest.raises(InUse) as error:
            s.calendars.delete(office.id)
        assert (error.value.code, error.value.status, error.value.params) == (
            "calendar.in_use",
            409,
            {"used_by": used_by},
        )
        release()
    s.calendars.delete(office.id)


def test_a_resource_uses_its_own_calendar_else_its_types(s: SchedulerSession, db: Database) -> None:
    office, lab = calendar(s, "Office", weeks=[OFFICE]), calendar(s, "Lab", time_zone="UTC")
    part_time = calendar(s, "Part-time", parent=office)
    person = s.resource_types.create(ResourceTypeIn(name="Person", calendar_id=office.id))
    s.resources.create(ResourceIn(resource_type_id=person.id, name="Alice"))
    s.resources.create(ResourceIn(resource_type_id=person.id, name="Bob", calendar_id=lab.id))
    resource(s, "Scope")
    with db.session("acme") as session:
        rows = {row.name: row for row in session.scalars(select(Resource))}
        assert [resource_calendar_id(rows[name]) for name in ("Alice", "Bob", "Scope")] == [office.id, lab.id, None]
        resolved = resolved_calendars(session, [part_time.id, lab.id, uuid7()])
        assert set(resolved) == {part_time.id, lab.id}
        assert (resolved[part_time.id].time_zone, resolved[part_time.id].weeks) == (
            "Europe/Berlin",
            resolved_calendars(session, [office.id])[office.id].weeks,
        )
        assert [level.id for level in calendar_levels(session, part_time.id)] == [str(part_time.id), str(office.id)]


def test_reading_a_chain_stops_after_five_calendars(s: SchedulerSession, db: Database) -> None:
    chain = [calendar(s, "c1")]
    for number in range(2, 6):
        chain.append(calendar(s, f"c{number}", parent=chain[-1]))
    with db.session("acme") as session:
        assert len(calendar_levels(session, chain[-1].id)) == 5
        assert calendar_levels(session, uuid7()) == []


def test_writes_need_tenant_admin_and_reads_a_user(db: Database) -> None:
    checks: list[AuthCheck] = []

    class Hooks:
        def get_tenant_id(self, request: object) -> str:
            return "acme"

        def get_current_user(self, request: object) -> None:
            return None

        def authorize(self, check: AuthCheck) -> bool:
            checks.append(check)
            return check.action != "tenant.admin" or not denied

    denied = False
    with Scheduler(db, Hooks(), load_entry_points=False).session("acme", ALICE) as s:  # pyright: ignore[reportArgumentType]
        office = calendar(s)
        denied = True
        for attempt in (
            lambda: calendar(s, "x"),
            lambda: s.calendars.update(office.id, CalendarPatch(name="x")),
            lambda: s.calendars.delete(office.id),
        ):
            with pytest.raises(Forbidden):
                attempt()
        checks.clear()
        assert s.calendars.get(office.id).name == "Office"
        assert len(s.calendars.list().items) == 1
        s.calendars.working_time(office.id, start=utc(2027, 1, 1), end=utc(2027, 1, 2))
        assert checks == []


def test_the_clock_can_be_fixed(db: Database) -> None:
    fixed = utc(2027, 1, 4, 9)
    scheduler = Scheduler(db, load_entry_points=False, clock=lambda: fixed)
    assert scheduler.clock() == fixed
    plugins = Plugins(load_entry_points=False)
    berlin = datetime(2027, 1, 4, 10, tzinfo=timezone(timedelta(hours=1)))
    now = Context(db, "acme", ALICE, None, plugins, clock=lambda: berlin).now()
    assert (now, now.tzinfo) == (fixed, UTC)
    with pytest.raises(ValueError, match="aware"):
        Context(db, "acme", ALICE, None, plugins, clock=lambda: datetime(2027, 1, 4)).now()
    default = Context(db, "acme", ALICE, None, plugins).now()
    assert default.tzinfo is UTC and abs(default - datetime.now(UTC)) < timedelta(minutes=1)
