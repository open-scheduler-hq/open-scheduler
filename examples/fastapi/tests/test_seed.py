import uuid
from contextlib import AbstractContextManager
from datetime import date, timedelta
from decimal import Decimal
from pathlib import Path
from typing import TypeAlias

import pytest
from open_scheduler.engine.utilization import UtilizationStep
from open_scheduler.errors import Conflict, Forbidden, ValidationFailed
from open_scheduler.files import LocalFiles
from open_scheduler.permissions import PRESETS
from open_scheduler.schemas import (
    AllocationIn,
    BookingIn,
    BookingWrite,
    CalendarOut,
    CarryOverIn,
    NodeOut,
    ProRateIn,
    QuotaOut,
    TemplateApplyIn,
    UtilizationOut,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage.models import Event, Job
from sqlalchemy import select

from demo_host.hooks import TENANT_ID, USERS, DemoHooks
from demo_host.pictures import files_for
from demo_host.plugin import plugin
from demo_host.seed import AlreadySeeded, SeedReport, main, seed

from .conftest import READER, berlin

TODAY = date(2026, 12, 16)  # a Wednesday
MONDAY = date(2026, 12, 14)
WEEKDAYS = ["mon", "tue", "wed", "thu", "fri"]
INBOX = "http://127.0.0.1:8000/demo/inbox"


def day(n: int) -> date:
    return MONDAY + timedelta(days=n)


Tree: TypeAlias = list["str | tuple[str, Tree]"]


def tree(nodes: list[NodeOut], names: dict[uuid.UUID, str], parent: uuid.UUID | None = None) -> Tree:
    """A workspace tree as data: a resource by its name, a group as (label, children)."""
    result: Tree = []
    for node in sorted((n for n in nodes if n.parent_id == parent), key=lambda n: n.position):
        if node.resource_id is None:
            result.append((node.label or "", tree(nodes, names, node.id)))
        else:
            result.append(names[node.resource_id])
    return result


def every(days: list[str], start: str, end: str) -> dict[str, list[tuple[str, str]]]:
    return {name: [(start, end)] for name in days}


def hours(calendar: CalendarOut) -> dict[str, list[tuple[str, str]]]:
    """A calendar's only week pattern, as day → [(start, end)]."""
    [week] = calendar.weeks
    assert week.valid_from is None
    return {name: [(h.start, h.end) for h in day_hours] for name, day_hours in week.days.items()}


@pytest.fixture
def report(scheduler: Scheduler) -> SeedReport:
    return seed(scheduler, today=TODAY)


def open_session(scheduler: Scheduler) -> AbstractContextManager[SchedulerSession]:
    return scheduler.session(tenant_id=TENANT_ID, user=READER)


def resource_ids(s: SchedulerSession) -> dict[str, uuid.UUID]:
    return {r.name: r.id for r in s.resources.list().items}


def calendars(s: SchedulerSession) -> dict[str, CalendarOut]:
    return {c.name: c for c in s.calendars.list().items}


def test_six_workspaces_with_the_trees_of_the_spec(scheduler: Scheduler, report: SeedReport) -> None:
    with open_session(scheduler) as s:
        names = {id: name for name, id in resource_ids(s).items()}
        trees = {w.name: tree(s.nodes.list(w.id), names) for w in s.workspaces.list().items}
    assert trees == {
        "Lab equipment": [("Erlangen", [("Lab A", ["Microscope 1", "Microscope 2"]), "Laptops"])],
        "Vacation": [("Engineering", ["Alice", "Bob"]), ("Design", ["Chris"])],
        "Projects": [("Engineering", ["Alice", "Bob"]), ("Design", ["Chris", "Designer (open)"])],
        "On-call": ["Alice", "Bob"],
        "Loans": ["Loaner laptops", "Tablets"],
        "Meeting rooms": [("Building A", ["Room A", "Room B"])],  # from the demo plugin's template
    }
    assert set(report.workspaces) == set(trees)


def test_projects_has_an_open_role_without_a_department_or_a_user(scheduler: Scheduler, report: SeedReport) -> None:
    """For grouping and filtering by department (M5 spec §8, §9): the open role is the "No Department" group's."""
    with open_session(scheduler) as s:
        people = {r.name: r for r in s.resources.list().items}
    role = people["Designer (open)"]
    assert (role.fields, role.user_id) == ({"role": "Designer"}, None)
    assert {name: people[name].fields["department"] for name in ("Alice", "Bob", "Chris")} == {
        "Alice": "engineering",
        "Bob": "engineering",
        "Chris": "design",
    }


def test_every_workspace_keeps_berlin_time(scheduler: Scheduler, report: SeedReport) -> None:
    with open_session(scheduler) as s:
        zones = {w.name: w.time_zone for w in s.workspaces.list().items}
    assert zones == dict.fromkeys(
        ["Lab equipment", "Vacation", "Projects", "On-call", "Loans", "Meeting rooms"], "Europe/Berlin"
    )


def test_booking_types_and_their_rules(scheduler: Scheduler, report: SeedReport) -> None:
    with open_session(scheduler) as s:
        types = {
            w.name: [
                (
                    t.name,
                    t.blocks,
                    t.on_conflict,
                    t.default_amount,
                    t.granularity,
                    t.minute_step,
                    [rule.model_dump(mode="json") for rule in t.rules],
                )
                for t in s.booking_types.list(w.id).items
            ]
            for w in s.workspaces.list().items
        }
    duration: dict[str, object] = {
        "kind": "duration",
        "min": "PT30M",
        "max": "PT8H",
        "on_violation": "reject",
        "resource_ids": [],
    }
    working_time: dict[str, object] = {
        "kind": "working_time",
        "scope": "entire",
        "on_violation": "reject",
        "resource_ids": [],
    }
    overlap: dict[str, object] = {
        "kind": "overlap",
        "booking_type_ids": [],
        "on_violation": "reject",
        "resource_ids": [],
    }
    weekends: dict[str, object] = {
        "kind": "plugin",
        "name": "demo.weekdays",
        "on_violation": "reject",
        "params": {"days": ["sat", "sun"]},
        "resource_ids": [],
    }
    at_most_4_hours: dict[str, object] = {
        "kind": "duration",
        "min": None,
        "max": "PT4H",
        "on_violation": "reject",
        "resource_ids": [],
    }
    assert types == {
        "Lab equipment": [
            ("Booking", "shared", "reject", Decimal(1), "minute", 30, [duration, working_time]),
            ("Maintenance", "everywhere", "reject", None, "any", 1, []),
        ],
        "Vacation": [
            ("Vacation", "everywhere", "warn", None, "half_day", 1, [overlap]),
            ("Sick leave", "everywhere", "warn", None, "day", 1, []),
        ],
        "Projects": [("Allocation", "shared", "warn", Decimal(50), "day", 1, [])],
        "On-call": [("On-call", "workspace", "warn", None, "any", 1, [weekends])],
        "Loans": [("Loan", "shared", "reject", Decimal(1), "minute", 30, [])],
        "Meeting rooms": [("Meeting", "shared", "reject", None, "minute", 30, [at_most_4_hours, working_time])],
    }


def test_calendars_of_the_spec(scheduler: Scheduler, report: SeedReport) -> None:
    with open_session(scheduler) as s:
        found = calendars(s)
        types = {t.name: t.calendar_id for t in s.resource_types.list().items}
        own = {r.name: r.calendar_id for r in s.resources.list().items}
    assert set(found) == {"Germany (Bavaria)", "Lab hours", "Part-time (Mon–Wed)", "Office hours"}
    germany, lab, part_time = found["Germany (Bavaria)"], found["Lab hours"], found["Part-time (Mon–Wed)"]
    assert (germany.parent_id, germany.time_zone) == (None, "Europe/Berlin")
    assert hours(germany) == every(WEEKDAYS, "09:00", "17:00")
    assert [(h.country, h.subdivision) for h in germany.holidays] == [("DE", "BY")]
    exceptions = [
        (e.name, e.start_date, e.end_date, [(h.start, h.end) for h in e.hours], e.day_value) for e in germany.exceptions
    ]
    assert exceptions == [
        (name, on, on, [("09:00", "12:00")], Decimal("0.5"))
        for year in (2026, 2027)
        for name, on in (("Christmas Eve", date(year, 12, 24)), ("New Year's Eve", date(year, 12, 31)))
    ]
    assert (lab.parent_id, lab.time_zone, lab.holidays, lab.exceptions) == (germany.id, None, [], [])
    assert hours(lab) == every(WEEKDAYS, "08:00", "18:00")
    assert (part_time.parent_id, part_time.time_zone, part_time.holidays, part_time.exceptions) == (
        germany.id,
        None,
        [],
        [],
    )
    assert hours(part_time) == every(["mon", "tue", "wed"], "09:00", "17:00")
    office = found["Office hours"]  # the template's: Monday to Friday, 8 to 6, no holidays
    assert (office.parent_id, office.time_zone, office.external_id) == (None, "Europe/Berlin", "demo.office_hours")
    assert hours(office) == every(WEEKDAYS, "08:00", "18:00")
    assert types == {"Person": germany.id, "Device": lab.id, "Room": office.id}
    assert own == {
        "Alice": None,
        "Bob": None,
        "Chris": part_time.id,
        "Designer (open)": None,
        "Microscope 1": None,
        "Microscope 2": None,
        "Laptops": None,
        "Loaner laptops": None,
        "Tablets": None,
        "Room A": None,
        "Room B": None,
    }


def test_the_lab_works_8_to_18_and_only_the_morning_of_christmas_eve(scheduler: Scheduler, report: SeedReport) -> None:
    with open_session(scheduler) as s:
        lab = calendars(s)["Lab hours"].id
        start, end = berlin(date(2026, 12, 23)), berlin(date(2026, 12, 26))
        time = s.calendars.working_time(lab, start=start, end=end, locale="en")
        german = s.calendars.working_time(lab, start=start, end=end)  # without a locale: the country's language
    assert [(i.start, i.end) for i in time.working] == [
        (berlin(date(2026, 12, 23), 8), berlin(date(2026, 12, 23), 18)),
        (berlin(date(2026, 12, 24), 9), berlin(date(2026, 12, 24), 12)),
    ]
    named = {(n.kind, n.name) for n in time.non_working if n.name}
    assert named == {("exception", "Christmas Eve"), ("holiday", "Christmas Day")}
    assert ("holiday", "Erster Weihnachtstag") in {(n.kind, n.name) for n in german.non_working}


def test_chris_works_monday_to_wednesday(scheduler: Scheduler, report: SeedReport) -> None:
    with open_session(scheduler) as s:
        part_time = calendars(s)["Part-time (Mon–Wed)"].id
        time = s.calendars.working_time(part_time, start=berlin(MONDAY), end=berlin(day(7)))
    assert [(i.start, i.end) for i in time.working] == [(berlin(day(n), 9), berlin(day(n), 17)) for n in range(3)]


def test_the_companys_short_days_leave_chriss_thursdays_off(scheduler: Scheduler, report: SeedReport) -> None:
    # Christmas Eve and New Year's Eve 2026 are Thursdays: Germany (Bavaria) works 9:00-12:00, Chris doesn't work.
    with open_session(scheduler) as s:
        part_time = calendars(s)["Part-time (Mon–Wed)"].id
        time = s.calendars.working_time(part_time, start=berlin(date(2026, 12, 21)), end=berlin(date(2027, 1, 1)))
    days = (21, 22, 23, 28, 29, 30)
    assert [(i.start, i.end) for i in time.working] == [
        (berlin(date(2026, 12, n), 9), berlin(date(2026, 12, n), 17)) for n in days
    ]


def test_a_year_end_closing_stops_vacations_with_a_warning(scheduler: Scheduler, report: SeedReport) -> None:
    vacation = report.workspaces["Vacation"]
    with open_session(scheduler) as s:
        [closing] = s.blocked_periods.list(vacation.id).items
        [vacation_type] = [t for t in s.booking_types.list(vacation.id).items if t.name == "Vacation"]
        saved = s.bookings.create(
            BookingIn(
                booking_type_id=vacation_type.id,
                start=berlin(date(2026, 12, 29)),
                end=berlin(date(2026, 12, 31)),
                resources=[AllocationIn(resource_id=resource_ids(s)["Bob"])],
            )
        )
    assert (closing.name, closing.start, closing.end) == (
        "Year-end closing",
        berlin(date(2026, 12, 28)),
        berlin(date(2027, 1, 1)),
    )
    assert (closing.booking_type_ids, closing.node_ids, closing.on_violation) == ([vacation_type.id], [], "warn")
    assert [w.code for w in saved.warnings] == ["booking.blocked"]


def test_the_microscope_kit_is_one_booking_of_a_microscope_and_two_laptops(
    scheduler: Scheduler, report: SeedReport
) -> None:
    with open_session(scheduler) as s:
        names = {id: name for name, id in resource_ids(s).items()}
    kit = report.bookings["microscope_kit"]
    assert {names[a.resource_id]: a.amount for a in kit.resources} == {"Microscope 1": 1, "Laptops": 2}


def test_bookings_lie_in_this_week_and_the_next_at_berlin_times(report: SeedReport) -> None:
    def times(booking: BookingWrite) -> tuple[object, object]:
        return booking.start, booking.end

    starts = sorted(b.start for b in report.bookings.values())
    assert report.monday == MONDAY
    assert starts[0] == berlin(MONDAY)
    assert starts[-1] < berlin(day(14))
    assert times(report.bookings["microscope_1_imaging"]) == (berlin(day(1), 9), berlin(day(1), 12))
    assert times(report.bookings["chris_vacation"]) == (berlin(day(7)), berlin(day(9), 12))  # a half day at the end


def test_each_warning_case_shows_once(report: SeedReport) -> None:
    warned = {key: [w.code for w in b.warnings] for key, b in report.bookings.items() if b.warnings}
    assert warned == {
        "alice_zephyr": ["booking.over_capacity"],  # staffing: Alice at 120 %
        "alice_vacation": ["booking.over_capacity"],  # a vacation over her project allocation
        "bob_days_off": ["booking.over_capacity"],  # his two days off, over his allocation
        "alice_on_call": ["booking.over_capacity"],  # on call in the middle of her vacation
        "bob_sick": ["booking.over_capacity"],  # a private sick day over his allocation
    }
    assert report.bookings["alice_zephyr"].warnings[0].params["load"] == 120


def test_bob_takes_two_days_off_inside_his_apollo_allocation(scheduler: Scheduler, report: SeedReport) -> None:
    """Thursday and Friday of week 2, confirmed, over his allocation. Projects' utilization (M5 spec §13) shows Alice
    at 120 % from Wednesday to Friday of week 1, and Bob at 50 % in week 2, counted over the days he's there."""
    days_off = report.bookings["bob_days_off"]
    assert (days_off.start, days_off.end, days_off.status) == (berlin(day(10)), berlin(day(12)), "confirmed")
    projects = report.workspaces["Projects"].id
    with open_session(scheduler) as s:
        ids = resource_ids(s)
        by_day = s.utilization(projects, start=berlin(day(0)), end=berlin(day(7)))
        by_week = s.utilization(projects, start=berlin(day(7)), end=berlin(day(14)), step=UtilizationStep.WEEK)

    def ratios(answer: UtilizationOut, name: str) -> list[Decimal | None]:
        [entry] = [entry for entry in answer.resources if entry.resource_id == ids[name]]
        return [None if value.ratio is None else Decimal(value.ratio) for value in entry.values]

    assert ratios(by_day, "Alice")[:5] == [
        Decimal("0.6"),
        Decimal("0.6"),
        Decimal("1.2"),
        Decimal("1.2"),
        Decimal("1.2"),
    ]
    assert ratios(by_week, "Bob") == [Decimal("0.5")]


def test_projects_shows_alices_vacation_in_detail_or_as_busy(scheduler: Scheduler, report: SeedReport) -> None:
    """Who may view it sees it in detail; Dana, who looks at Projects but not at Vacation, sees only the load (M3 spec
    §4.7)."""
    with open_session(scheduler) as s:
        alice = resource_ids(s)["Alice"]
    hooked = Scheduler(scheduler.db, DemoHooks(), load_entry_points=False)
    projects, start, end = report.workspaces["Projects"].id, berlin(day(7)), berlin(day(14))
    with hooked.session(TENANT_ID, USERS["dana"]) as s:
        dana = s.timeline(projects, start=start, end=end)
    assert [(b.start, b.end, b.load) for b in dana.busy if b.resource_id == alice] == [
        (berlin(day(7)), berlin(day(14)), 100)
    ]
    assert dana.others == []
    with hooked.session(TENANT_ID, USERS["alice"]) as s:
        own = s.timeline(projects, start=start, end=end)
    assert [b.resource_id for b in own.busy] == []
    assert [w.name for w in own.other_workspaces] == ["Vacation"]
    assert {t.name for t in own.other_booking_types} == {"Vacation"}


def test_bobs_sick_day_shows_only_as_absent_to_whom_may_not_see_it(scheduler: Scheduler, report: SeedReport) -> None:
    """A private type with a private note (M3 spec §4): Alice, the owner, sees it all; Chris, a member of Vacation,
    sees an "Absent" block on Bob's row and may not read the booking."""
    sick = report.bookings["bob_sick"]
    assert (sick.start, sick.end, sick.description) == (berlin(day(3)), berlin(day(4)), "Flu")
    hooked = Scheduler(scheduler.db, DemoHooks(), load_entry_points=False)
    vacation = report.workspaces["Vacation"].id
    with hooked.session(TENANT_ID, USERS["alice"]) as s:
        kind = s.booking_types.get(sick.booking_type_id)
        assert (kind.name, kind.privacy, kind.private_label) == ("Sick leave", "private", "Absent")
        assert [(d.key, d.private) for d in kind.field_defs] == [("note", True)]
        assert s.bookings.get(sick.id).fields == {"note": "Doctor's note on file"}
    with hooked.session(TENANT_ID, USERS["chris"]) as s:
        timeline = s.timeline(vacation, start=berlin(day(0)), end=berlin(day(7)))
        assert [(b.label, b.start) for b in timeline.private_bookings] == [("Absent", berlin(day(3)))]
        assert sick.id not in {b.id for b in timeline.bookings}
        with pytest.raises(Forbidden):
            s.bookings.get(sick.id)


def test_a_microscopy_training_repeats_on_thursday_afternoons(scheduler: Scheduler, report: SeedReport) -> None:
    training = report.series["microscopy_training"]
    with open_session(scheduler) as s:
        microscope = resource_ids(s)["Microscope 1"]
        occurrences = s.bookings.list(report.workspaces["Lab equipment"].id, series_id=training.id).items
    assert (training.rule, training.time_zone, training.description) == (
        "FREQ=WEEKLY;COUNT=10",
        "Europe/Berlin",
        "Microscopy training",
    )
    assert [(a.resource_id, a.amount) for a in training.resources] == [(microscope, 1)]
    # Ten Thursdays from the sample's first, 14:00 to 16:00. The lab closes at noon on Christmas Eve and on New Year's
    # Eve, so those two weeks are skipped, and the series keeps them as excluded.
    thursdays = [day(3 + 7 * week) for week in range(10)]
    closed = [date(2026, 12, 24), date(2026, 12, 31)]
    assert [(b.start, b.end, b.status) for b in occurrences] == [
        (berlin(on, 14), berlin(on, 16), "confirmed") for on in thursdays if on not in closed
    ]
    assert [b.id for b in occurrences] == [b.id for b in training.bookings]
    assert training.excluded == [o.recurrence_id for o in training.skipped] == [berlin(on, 14) for on in closed]
    assert {i.code for o in training.skipped for i in o.problem.errors or []} == {"booking.outside_working_time"}


def test_the_rules_refuse_what_the_sample_leaves_no_room_for(scheduler: Scheduler, report: SeedReport) -> None:
    lab_booking = report.bookings["laptop_workshop"].booking_type_id
    vacation = report.bookings["alice_vacation"].booking_type_id

    def book(booking_type: uuid.UUID, resource: str, on: date, start_hour: int, end_hour: int) -> None:
        with open_session(scheduler) as s:
            s.bookings.create(
                BookingIn(
                    booking_type_id=booking_type,
                    start=berlin(on, start_hour),
                    end=berlin(on, end_hour),
                    resources=[AllocationIn(resource_id=resource_ids(s)[resource])],
                )
            )

    with pytest.raises(Conflict):
        book(lab_booking, "Laptops", day(8), 14, 15)  # the 11th laptop
    with pytest.raises(Conflict):
        book(lab_booking, "Microscope 1", day(1), 10, 11)  # already booked
    with pytest.raises(Conflict):
        book(lab_booking, "Microscope 2", day(3), 10, 11)  # in maintenance
    with pytest.raises(ValidationFailed) as night:
        book(lab_booking, "Microscope 1", day(4), 19, 21)  # the lab is closed at night
    assert [issue.code for issue in night.value.issues] == ["booking.outside_working_time"]
    with pytest.raises(ValidationFailed) as again:
        book(vacation, "Alice", day(8), 0, 12)  # Alice is on vacation already
    assert [issue.code for issue in again.value.issues] == ["booking.overlap"]
    book(lab_booking, "Laptops", day(9), 10, 11)  # a day with laptops to spare


@pytest.mark.parametrize(
    ("today", "monday"),
    [
        (date(2026, 12, 23), date(2026, 12, 21)),  # Christmas Eve is a Thursday: the lab's days are open
        (date(2027, 1, 5), date(2027, 1, 11)),  # Epiphany is a public holiday in Bavaria, on that Wednesday
        (date(2025, 12, 31), date(2026, 1, 12)),  # New Year's Eve is a half day, then Epiphany is a Tuesday
    ],
)
def test_the_sample_moves_on_by_weeks_while_a_holiday_would_close_the_lab_on_its_days(
    scheduler: Scheduler, today: date, monday: date
) -> None:
    report = seed(scheduler, today=today)
    assert report.monday == monday
    assert min(b.start for b in report.bookings.values()) == berlin(monday)
    assert report.series["microscopy_training"].start == berlin(monday + timedelta(days=3), 14)  # its first Thursday


def vacation_quota(s: SchedulerSession, report: SeedReport) -> QuotaOut:
    [quota] = s.quotas.list(report.workspaces["Vacation"].id).items
    return quota


def test_vacations_need_approval_and_the_sample_ones_are_confirmed(scheduler: Scheduler, report: SeedReport) -> None:
    with open_session(scheduler) as s:
        approvals = {t.name: t.approval for w in s.workspaces.list().items for t in s.booking_types.list(w.id).items}
    assert approvals == {
        "Booking": "none",
        "Maintenance": "none",
        "Vacation": "required",
        "Sick leave": "none",
        "Allocation": "none",
        "On-call": "none",
        "Loan": "none",
        "Meeting": "none",
    }
    assert {b.status for b in report.bookings.values()} == {"confirmed"}


def test_annual_leave_is_25_days_a_year_per_person(scheduler: Scheduler, report: SeedReport) -> None:
    with open_session(scheduler) as s:
        quota = vacation_quota(s, report)
        [vacation] = [t for t in s.booking_types.list(report.workspaces["Vacation"].id).items if t.name == "Vacation"]
        ids = {name: str(id) for name, id in resource_ids(s).items()}
        allowances = s.quota_allowances.list(quota.id).items
        grants = s.quota_grants.list(quota.id).items
    assert (quota.name, quota.unit, quota.per, quota.period, quota.allowance, quota.on_exceed) == (
        "Annual leave",
        "days",
        "resource",
        "year",
        Decimal(25),
        "reject",
    )
    assert quota.booking_type_ids == [vacation.id]
    # Chris works part-time; Alice carried the 3 days she didn't take in 2025 over, to use by the end of March.
    assert [(a.subject, a.amount, a.valid_from) for a in allowances] == [(ids["Chris"], Decimal(15), date(2026, 1, 1))]
    assert [(g.subject, g.amount, g.valid_from, g.valid_until, g.note, g.carried_from) for g in grants] == [
        (ids["Alice"], Decimal(3), date(2026, 1, 1), date(2026, 3, 31), "Carried over from 2025", date(2025, 1, 1))
    ]
    assert (quota.carry_over, quota.pro_rate) == (
        CarryOverIn(max=Decimal(5), expires_after="P3M"),
        ProRateIn(start_field="start_date"),
    )


def test_bobs_first_year_is_pro_rated(scheduler: Scheduler, report: SeedReport) -> None:
    """He joined on 1 July: half of 25 days, rounded up (M8 spec §4.3)."""
    with open_session(scheduler) as s:
        quota = vacation_quota(s, report)
        bob = str(resource_ids(s)["Bob"])
        [balance] = s.quotas.balances(quota.id, day=date(2026, 2, 1), subjects=[bob]).items
    assert (balance.allowance, balance.allowance_full) == (Decimal(13), Decimal(25))


def test_bob_asks_for_a_week_off_three_weeks_on(scheduler: Scheduler, report: SeedReport) -> None:
    request = report.requests["bob_vacation"]
    with open_session(scheduler) as s:
        history = s.bookings.history(request.id).items
        bob = resource_ids(s)["Bob"]
        quota = vacation_quota(s, report)
        [balance] = s.quotas.balances(quota.id, day=date(2027, 1, 15), subjects=[str(bob)]).items
    assert (request.status, request.created_by, request.description) == ("requested", "bob", "Skiing")
    assert (request.start, request.end) == (berlin(day(21)), berlin(day(26)))  # Monday to Friday
    assert [allocation.resource_id for allocation in request.resources] == [bob]
    assert [(h.status, h.user_id) for h in history] == [("requested", "bob")]
    # Four days: Wednesday is Epiphany, a public holiday in Bavaria. A request counts while it waits.
    assert (balance.used, balance.requested, balance.remaining) == (Decimal(4), Decimal(4), Decimal(21))


def test_who_may_do_what_as_the_spec_says(scheduler: Scheduler, report: SeedReport) -> None:
    """M3 spec §9: the preset roles and their assignments, and the people's rows linked to their users."""
    names = {w.id: name for name, w in report.workspaces.items()}
    with open_session(scheduler) as s:
        presets = sorted(str(r.preset) for r in s.roles.list().items)
        given = {
            (a.role.preset, a.principal.kind, a.principal.id, names[a.workspace_id] if a.workspace_id else None)
            for a in s.role_assignments.list().items
        }
        users = {r.name: r.user_id for r in s.resources.list().items}
    assert presets == sorted(PRESETS)
    assert given == {
        ("owner", "user", "alice", None),
        ("member", "group", "staff", "Vacation"),
        ("member", "user", "bob", "Lab equipment"),
        ("member", "user", "bob", "On-call"),
        ("viewer", "user", "chris", "Lab equipment"),
        ("viewer", "user", "chris", "Projects"),
        ("viewer", "user", "dana", "Lab equipment"),
        ("viewer", "user", "dana", "Projects"),
        ("viewer", "everyone", None, "On-call"),
        ("approver", "user", "bob", "Loans"),
        ("member", "everyone", None, "Meeting rooms"),  # the template's
    }
    people = {"Alice": "alice", "Bob": "bob", "Chris": "chris", "Designer (open)": None}  # an open role: no one's
    rooms = {"Room A": None, "Room B": None}
    loans = {"Loaner laptops": None, "Tablets": None}
    assert users == {**people, "Microscope 1": None, "Microscope 2": None, "Laptops": None, **loans, **rooms}
    assert report.bookings["chris_vacation"].booked_for == "chris"  # on his row, so his, though the sample made it
    assert report.bookings["microscope_1_imaging"].booked_for == "demo-seed"
    assert report.requests["bob_vacation"].booked_for == "bob"

    hooked = Scheduler(scheduler.db, DemoHooks(), load_entry_points=False)
    seen: dict[str, list[str]] = {}
    for user in USERS:
        with hooked.session(TENANT_ID, USERS[user]) as s:
            seen[user] = [w.name for w in s.workspaces.list().items]
    everything = ["Lab equipment", "Vacation", "Projects", "On-call", "Meeting rooms"]
    assert seen == {
        "alice": ["Lab equipment", "Vacation", "Projects", "On-call", "Loans", "Meeting rooms"],
        "bob": ["Lab equipment", "Vacation", "On-call", "Loans", "Meeting rooms"],
        "chris": everything,
        "dana": ["Lab equipment", "Projects", "On-call", "Meeting rooms"],
    }


def test_alice_has_her_carried_over_days_until_march(scheduler: Scheduler, report: SeedReport) -> None:
    with open_session(scheduler) as s:
        quota = vacation_quota(s, report)
        alice = str(resource_ids(s)["Alice"])
        [balance] = s.quotas.balances(quota.id, day=date(2026, 2, 1), subjects=[alice]).items
    # 25 days, 3 carried over from 2025; her sample vacation (in December) is used by then too.
    assert (balance.allowance, balance.granted) == (Decimal(25), Decimal(3))
    assert balance.remaining == Decimal(28) - balance.used - balance.requested
    assert [(e.amount, e.on) for e in balance.expiring] == [(Decimal(3), date(2026, 3, 31))]


def test_seeding_twice_is_refused(scheduler: Scheduler, report: SeedReport) -> None:
    with pytest.raises(AlreadySeeded):
        seed(scheduler, today=TODAY)


def test_a_webhook_to_the_inbox_gets_bobs_request_and_what_follows(scheduler: Scheduler) -> None:
    """The webhook comes just before Bob's request, so the inbox starts with it (and the webhook's own creation)."""
    report = seed(scheduler, today=TODAY, inbox_url=INBOX)
    with open_session(scheduler) as s:
        [webhook] = s.webhooks.list().items
    assert (webhook.url, webhook.events, webhook.workspace_ids) == (INBOX, ["*"], [])
    assert (webhook.include_private, webhook.active) == (False, True)
    with scheduler.db.session("any") as session:
        queued = [job.payload for job in session.scalars(select(Job).order_by(Job.created_at, Job.id))]
    with scheduler.db.session(TENANT_ID) as session:
        events = {str(e.id): (e.type, e.subject_id) for e in session.scalars(select(Event))}
    assert all(payload["webhook_id"] == str(webhook.id) for payload in queued)
    assert [events[payload["event_id"]] for payload in queued] == [
        ("webhook.created", webhook.id),
        ("booking.created", report.requests["bob_vacation"].id),
    ]


def test_without_an_inbox_the_sample_has_no_webhook(scheduler: Scheduler, report: SeedReport) -> None:
    with open_session(scheduler) as s:
        assert s.webhooks.list().items == []


def test_main_seeds_a_file_once_unless_told_to_start_fresh(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    db = tmp_path / "demo.db"
    assert main(["--db", str(db), "--today", "2026-12-16"]) == 0
    out = capsys.readouterr().out
    assert "Lab equipment" in out
    assert "Monday 2026-12-14" in out
    assert "Annual leave: 25 days a year per person" in out
    assert (
        "Meeting rooms: from the demo plugin's template demo.meeting_rooms, Room A and Room B with 8 seats each." in out
    )
    assert "Waiting for approval: Bob's vacation, 2027-01-04 to 2027-01-08" in out
    assert (
        "Every Thursday: Microscopy training on Microscope 1, 14:00 to 16:00, in 8 of 10 weeks from 2026-12-17; "
        "skipped while the lab is closed: 2026-12-24, 2026-12-31."
    ) in out
    assert main(["--db", str(db), "--today", "2026-12-16"]) == 1
    assert "--fresh" in capsys.readouterr().err
    assert main(["--db", str(db), "--today", "2026-12-16", "--fresh", "--inbox-url", INBOX]) == 0
    assert f"Webhook deliveries go to {INBOX}, where the demo host shows them." in capsys.readouterr().out
    scheduler = Scheduler(f"sqlite:///{db}", load_entry_points=False)
    with open_session(scheduler) as s:
        assert len(s.workspaces.list().items) == 6
        assert [webhook.url for webhook in s.webhooks.list().items] == [INBOX]
    scheduler.db.engine.dispose()


def test_main_refuses_an_inbox_url_a_webhook_cant_have(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    db = tmp_path / "demo.db"
    with pytest.raises(SystemExit):
        main(["--db", str(db), "--inbox-url", "ftp://127.0.0.1/demo/inbox"])
    assert "isn't a webhook URL" in capsys.readouterr().err
    assert not db.exists()


# --- part E: the template pack (M4 spec §13) ---------------------------------------------------------------------


def test_meeting_rooms_comes_from_the_template_with_its_samples_next_week(
    scheduler: Scheduler, report: SeedReport
) -> None:
    rooms = report.workspaces["Meeting rooms"]
    with open_session(scheduler) as s:
        names = {r.id: r.name for r in s.resources.list().items}
        assert tree(s.nodes.list(rooms.id), names) == [("Building A", ["Room A", "Room B"])]
        seats = {r.name: (r.capacity, r.external_id) for r in s.resources.list().items if r.name.startswith("Room")}
        assert seats == {"Room A": (Decimal(8), "demo.room_a"), "Room B": (Decimal(8), "demo.room_b")}
        made = s.bookings.list(rooms.id, start=berlin(MONDAY), end=berlin(day(14))).items
    assert sorted((b.start, b.end, names[b.resources[0].resource_id]) for b in made) == [
        # 9 and 10 days after the week's first day, a Sunday in `en`: next week's Tuesday and Wednesday
        (berlin(day(8), 10), berlin(day(8), 11), "Room A"),
        (berlin(day(9), 14), berlin(day(9), 15) + timedelta(minutes=30), "Room B"),
    ]


@pytest.mark.parametrize("today", [date(2026, 12, 18), date(2026, 12, 19)])  # a Friday, a Saturday
def test_meeting_rooms_makes_both_samples_whatever_the_weekday(scheduler: Scheduler, today: date) -> None:
    """The samples lie in the next week, so seeding on a Friday or a Saturday still makes
    both, none left out for not being on a working day."""
    rooms = seed(scheduler, today=today).meeting_rooms
    assert rooms is not None
    assert [w for w in rooms.warnings if w.left_out] == []
    with open_session(scheduler) as s:
        made = s.bookings.list(rooms.workspace.id, start=berlin(today), end=berlin(today + timedelta(days=14))).items
    assert len(made) == 2


def test_done_when_12_alice_exports_vacation_and_applies_it(scheduler: Scheduler, report: SeedReport) -> None:
    """The copy has the same booking types, quotas and tree, with the same people; nothing shared is made again."""
    vacation = report.workspaces["Vacation"]
    alice = Scheduler(scheduler.db, DemoHooks(), plugins=[plugin], load_entry_points=False)
    with alice.session(tenant_id=TENANT_ID, user=USERS["alice"]) as s:
        before = (len(s.resource_types.list().items), len(s.resources.list().items), len(s.calendars.list().items))
        exported = s.templates.export(vacation.id, resources=True)
        copy = s.templates.apply(TemplateApplyIn(template=exported)).workspace

        def types(workspace_id: uuid.UUID) -> list[tuple[object, ...]]:
            listed = s.booking_types.list(workspace_id).items
            return [(t.name, t.rules, t.privacy, t.private_label, t.approval, t.field_defs) for t in listed]

        def quotas(workspace_id: uuid.UUID) -> list[tuple[object, ...]]:
            return [(q.name, q.unit, q.per, q.period, q.allowance) for q in s.quotas.list(workspace_id).items]

        names = {r.id: r.name for r in s.resources.list().items}
        assert types(copy.id) == types(vacation.id)
        assert quotas(copy.id) == quotas(vacation.id)
        assert tree(s.nodes.list(copy.id), names) == tree(s.nodes.list(vacation.id), names)
        placed = {n.resource_id for n in s.nodes.list(copy.id) if n.resource_id}
        assert placed == {n.resource_id for n in s.nodes.list(vacation.id) if n.resource_id}
        after = (len(s.resource_types.list().items), len(s.resources.list().items), len(s.calendars.list().items))
        assert after == before
        assert [t.name for t in s.resource_types.list().items].count("Person") == 1


def test_loans_hand_over_and_one_is_overdue_by_the_clock(scheduler: Scheduler, report: SeedReport) -> None:
    """Part D's demo (M8 spec §5): the strip says units left; two loaner laptops overlap on the sample's Tuesday;
    by the clock, a tablet loan that ended yesterday is out and overdue, and one from this hour waits to go out."""
    loans = report.workspaces["Loans"]
    assert loans.views.utilization == "left"
    with open_session(scheduler) as s:
        [loan] = s.booking_types.list(loans.id).items
        assert loan.handover == "staff"
        lent = {
            b.description: b
            for b in s.bookings.list(
                loans.id, start=berlin(report.monday), end=berlin(report.monday + timedelta(days=2))
            ).items
        }
    assert {lent["Field trip"].start, lent["Workshop"].start} == {
        berlin(report.monday + timedelta(days=1), 9),
        berlin(report.monday + timedelta(days=1), 13),
    }
    overdue, ready = report.loans["tablet_overdue"], report.loans["tablet_ready"]
    now = scheduler.clock()
    assert overdue.checked_out_at is not None and overdue.returned_at is None and overdue.end < now
    assert (ready.checked_out_at, ready.start <= now < ready.end) == (None, True)


def test_with_a_store_microscope_1_has_a_picture(database_url: str, tmp_path: Path) -> None:
    """M8 part E: the device type has a `photo` field, and Microscope 1 a PNG the seed draws."""
    store = LocalFiles(tmp_path / "files")
    scheduler = Scheduler(database_url, plugins=[plugin], load_entry_points=False, files=store)
    seed(scheduler, today=TODAY)
    with open_session(scheduler) as s:
        device = next(t for t in s.resource_types.list().items if t.name == "Device")
        assert [(d.key, d.type) for d in device.field_defs] == [("serial_number", "text"), ("photo", "image")]
        scopes = {r.name: r for r in s.resources.list(limit=100).items if r.resource_type_id == device.id}
        made = s.files.get(uuid.UUID(scopes["Microscope 1"].fields["photo"]))
        assert made.content_type == "image/png" and made.width > 1
        assert "photo" not in scopes["Microscope 2"].fields
    scheduler.db.engine.dispose()


def test_without_a_store_the_devices_have_no_picture_field(report: SeedReport, scheduler: Scheduler) -> None:
    with open_session(scheduler) as s:
        device = next(t for t in s.resource_types.list().items if t.name == "Device")
        assert [d.key for d in device.field_defs] == ["serial_number"]


def test_main_keeps_the_pictures_next_to_the_database(tmp_path: Path) -> None:
    db = tmp_path / "demo.db"
    assert main(["--db", str(db), "--today", "2026-12-16"]) == 0
    assert files_for(db).directory == tmp_path / "demo.db.files"
    assert len(list((tmp_path / "demo.db.files").rglob("*"))) > 0
    assert main(["--db", str(db), "--today", "2026-12-16", "--fresh"]) == 0  # starts over, the pictures too


def test_projects_shows_a_tentative_allocation(scheduler: Scheduler, report: SeedReport) -> None:
    """Projects' Allocation may be tentative and is filed under a category; the website
    redesign is only pencilled in. Nothing else changes, so the counts and the utilization stay."""
    projects = report.workspaces["Projects"].id
    with open_session(scheduler) as s:
        [allocation] = s.booking_types.list(workspace_id=projects).items
    assert (allocation.tentative, allocation.category, allocation.archived) == (True, "Client work", False)
    tentative = {key for key, booking in report.bookings.items() if booking.tentative}
    assert tentative == {"chris_redesign"}
