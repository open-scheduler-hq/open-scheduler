"""The demo's sample data (spec §7, M2 spec §11), made with `Scheduler` directly, without HTTP.

    demo-seed --db demo.db [--fresh] [--today 2026-12-16]

Four workspaces share three people, an open role and three devices. Every workspace keeps Berlin time, and the
bookings lie in this week and the next, at Berlin times. They show every case of the capacity rules (spec §3.4) and the
booking rules (M2 spec §4):

- Calendars: Germany (Bavaria) for the people, with its public holidays and half days on Christmas Eve and New Year's
  Eve; Lab hours for the devices; a part-time week for Chris.
- Lab equipment: two microscopes; a microscope kit (Microscope 1 with 2 laptops) as one booking; Microscope 2 in
  maintenance, which blocks it in every workspace; a day when all 10 laptops are out. Bookings go in 30-minute steps,
  last 30 minutes to 8 hours and lie within the lab's hours. A microscopy training repeats on Thursday afternoons for
  10 weeks, a series (M2 spec §7): the weeks when the lab is closed then are skipped.
- Projects: Alice on two projects at 60 % each (120 %: saved, with a warning); Bob at the type's default of 50 %. Its
  tree groups people by department, as Vacation's does, with an open role, "Designer (open)": no department, no user.
  Allocations are whole days, each with its project's ticket, a field of the demo plugin's type `demo.ticket`; they
  may be tentative (the website redesign is), under the category "Client work".
- Vacation: Alice's week of vacation over her project allocation (a warning; the Projects timeline shows it to those who
  may view Vacation, and her load to others); Bob's Thursday and Friday off in the same week, also over his
  allocation; Chris's, which ends at noon. Vacations are half days, one person's never
  overlap, and the year-end closing warns about them. They need approval, which only Alice may give; the sample's own
  are confirmed. Bob asks for a week off three weeks on, a request that waits for her. "Annual leave" allows 25 days a
  year per person (M2 spec §11, M8 spec §4): Chris, part-time since joining on 1 January, gets 15; Bob joined on
  1 July, so this year he gets 13; and the 3 days Alice didn't take last year carry over into this one, to take by
  the end of March. "Sick leave" is
  private (M3 spec §4), labelled "Absent", with a private note: Bob is off sick on Thursday, which Chris sees only as
  an "Absent" block, and Projects as Bob's load.
- On-call: shifts only on Saturdays and Sundays, the demo plugin's rule kind `demo.weekdays`: Bob's weekend, and
  Alice's, in the middle of her vacation (a warning).
- Permissions (M3 spec §9): the preset roles. Alice is `owner`, tenant-wide. The group `staff` (Bob and Chris) is
  `member` in Vacation; Bob is `member` in Lab equipment and On-call; Chris and Dana are `viewer` in Lab equipment and
  Projects; everyone is `viewer` in On-call. Alice's, Bob's and Chris's rows are linked to their users, so a booking on
  Bob's row is his own.
- Webhooks (M3 spec §9): with `--inbox-url`, a webhook to the demo host's inbox, made just before Bob's request, so
  the inbox starts with it.
- The demo's plugin (M4 spec §1.4) runs from the start, so the member, planner, approver and admin presets let their
  holders comment on the bookings they may see.
- Loans (M8 spec §5): a pool of 5 loaner laptops and 3 tablets that staff hand out and take back ("Loan" has
  `handover: "staff"`; Bob is `approver` there, so he may). Its strip says how many units are left (`views`). Two
  laptop loans overlap on the sample's Tuesday afternoon, so 3 of 5 are left. By the clock, not the sample's week:
  a tablet loan that ended yesterday and was never returned (overdue), and one from this hour on, not yet out.
- Meeting rooms (M4 spec §13): the demo plugin's template `demo.meeting_rooms`, applied with 8 seats a room. Its two
  sample meetings lie in the week after `--today`'s, on its Tuesday and Wednesday (`en` weeks start on Sunday): it's
  applied as if at noon that day in Berlin. One that doesn't land on a working day is left out, and the seed says so.

The lab's sample bookings need it open on their days. While a public holiday or a half day would close it on one of
them, the whole sample moves on a week.
"""

import argparse
import shutil
import sys
import uuid
from collections.abc import Sequence
from dataclasses import dataclass, field, replace
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from typing import Any, TypeAlias
from zoneinfo import ZoneInfo

from open_scheduler.engine.fields import FieldDef, FieldOption, FieldType
from open_scheduler.engine.types import Blocks, OnConflict
from open_scheduler.errors import ValidationFailed
from open_scheduler.hooks import User
from open_scheduler.schemas import (
    AllocationIn,
    Approval,
    BlockedPeriodIn,
    BookingIn,
    BookingOut,
    BookingTypeIn,
    BookingTypeOut,
    BookingWrite,
    CalendarExceptionIn,
    CalendarIn,
    CarryOverIn,
    CarryOverRunIn,
    DayName,
    DurationRuleIn,
    Granularity,
    Handover,
    HolidayRegionIn,
    HoursIn,
    NodeIn,
    OverlapRuleIn,
    PluginRuleIn,
    Principal,
    PrincipalKind,
    Privacy,
    ProRateIn,
    QuotaAllowanceIn,
    QuotaIn,
    QuotaOut,
    ResourceIn,
    ResourceTypeIn,
    ResourceTypeOut,
    RoleAssignmentIn,
    RuleIn,
    SeriesIn,
    SeriesWrite,
    TemplateAppliedOut,
    TemplateApplyIn,
    WebhookIn,
    WeekPatternIn,
    WorkingTimeRuleIn,
    WorkspaceIn,
    WorkspaceOut,
    WorkspaceViews,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.service.webhook_rules import url_issues
from open_scheduler.storage import migrate
from pydantic import ValidationError

from .hooks import TENANT_ID, USERS
from .pictures import files_for, microscope_png
from .plugin import MEETING_ROOMS, plugin

__all__ = ["AlreadySeeded", "SeedReport", "main", "seed"]

SEED_USER = User(id="demo-seed", display_name="Sample data")
TIME_ZONE = "Europe/Berlin"
WEEKDAYS: tuple[DayName, ...] = ("mon", "tue", "wed", "thu", "fri")
# The days after the sample's Monday when the lab's sample bookings need it open from 9:00 to 17:00.
LAB_DAYS = (1, 2, 8)
# How many weeks on the sample may move to find them open; real holidays never take more than a few.
MAX_WEEKS_ON = 8
# The repeating microscopy training: on this resource, for this many weeks.
TRAINING_RESOURCE = "Microscope 1"
TRAINING_WEEKS = 10
DAY_NAMES = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")

# A workspace tree: a resource by its name, a group as (label, children).
Tree: TypeAlias = list["str | tuple[str, Tree]"]
# A resource in a booking: its name (the booking type's default amount), or its name and an amount.
Share: TypeAlias = "str | tuple[str, int]"


class AlreadySeeded(Exception):
    """The database already has workspaces; the seed only fills an empty one."""


@dataclass(frozen=True)
class SeedReport:
    monday: date  # the Monday of the sample's first week
    workspaces: dict[str, WorkspaceOut]
    bookings: dict[str, BookingWrite]  # the sample's own, all confirmed, in its two weeks
    quota: QuotaOut | None = None  # Annual leave
    requests: dict[str, BookingWrite] = field(default_factory=dict[str, BookingWrite])  # waiting for approval
    series: dict[str, SeriesWrite] = field(default_factory=dict[str, SeriesWrite])  # repeating bookings
    meeting_rooms: TemplateAppliedOut | None = None  # the demo plugin's template, applied
    loans: dict[str, BookingOut] = field(default_factory=dict[str, BookingOut])  # by the clock, not the sample week


def first_monday(day: date) -> date:
    """The first Monday on or after `day`."""
    return day + timedelta(days=(7 - day.weekday()) % 7)


def berlin(day: date, hour: int = 0) -> datetime:
    """`hour` o'clock on `day` in the sample's zone, as UTC."""
    return datetime(day.year, day.month, day.day, hour, tzinfo=ZoneInfo(TIME_ZONE)).astimezone(UTC)


def seed(scheduler: Scheduler, *, today: date, inbox_url: str | None = None) -> SeedReport:
    """Loads the sample data into the `default` tenant, with the bookings in `today`'s week and the next, or a few
    weeks later when holidays would close the lab on its sample days. With `inbox_url`, a webhook delivers every event
    from Bob's request on to the demo host's inbox there."""
    with scheduler.session(tenant_id=TENANT_ID, user=SEED_USER) as s:
        if s.workspaces.list(limit=1).items:
            raise AlreadySeeded("the database already has workspaces")
        demo = "demo" in {active.name for active in s.plugins()}
        monday = today - timedelta(days=today.weekday())
        sample = _Seed(s, monday=monday, plugin=demo, pictures=scheduler.files is not None)
        report = sample.run()
    if demo:
        rooms = meeting_rooms(scheduler, today)
        report = replace(
            report, workspaces={**report.workspaces, "Meeting rooms": rooms.workspace}, meeting_rooms=rooms
        )
    with scheduler.session(tenant_id=TENANT_ID, user=SEED_USER) as s:
        report = replace(report, loans=sample.loans(s, scheduler.clock()))
    if inbox_url is not None:
        with scheduler.session(tenant_id=TENANT_ID, user=SEED_USER) as s:
            s.webhooks.create(WebhookIn(url=inbox_url, description="The demo host's inbox"))
    # Made in Bob's own session, so it's his request: Monday to Friday, three weeks on. It waits for Alice.
    with scheduler.session(tenant_id=TENANT_ID, user=USERS["bob"]) as s:
        request = s.bookings.create(
            BookingIn(
                booking_type_id=sample.types["Vacation"].id,
                start=berlin(report.monday + timedelta(weeks=3)),
                end=berlin(report.monday + timedelta(weeks=3, days=5)),
                resources=[AllocationIn(resource_id=sample.resources["Bob"])],
                description="Skiing",
            )
        )
    return replace(report, requests={"bob_vacation": request})


def meeting_rooms(scheduler: Scheduler, today: date) -> TemplateAppliedOut:
    """The demo plugin's template applied with 8 seats a room, by a scheduler on the same database whose clock shows
    noon on `today` in Berlin: the template's sample meetings are relative to the day it's applied."""
    noon = berlin(today, 12)
    at_noon = Scheduler(scheduler.db, scheduler.hooks, plugins=[plugin], load_entry_points=False, clock=lambda: noon)
    with at_noon.session(tenant_id=TENANT_ID, user=SEED_USER) as s:
        return s.templates.apply(TemplateApplyIn(template=MEETING_ROOMS, parameters={"seats": 8}))


# The demo plugin's (M4 spec part B). A tenant seeded without it, as before it was installed, has no tickets and no
# weekdays rule.
TICKET_FIELD = FieldDef(key="ticket", label="Ticket", type="demo.ticket")
WEEKENDS = PluginRuleIn(kind="plugin", name="demo.weekdays", params={"days": ["sat", "sun"]})


@dataclass
class _Seed:
    s: SchedulerSession
    monday: date
    plugin: bool = True  # the demo plugin is active
    pictures: bool = False  # the scheduler keeps files: devices get a picture field, Microscope 1 a picture
    calendars: dict[str, uuid.UUID] = field(default_factory=dict[str, uuid.UUID])
    resources: dict[str, uuid.UUID] = field(default_factory=dict[str, uuid.UUID])
    workspaces: dict[str, WorkspaceOut] = field(default_factory=dict[str, WorkspaceOut])
    types: dict[str, BookingTypeOut] = field(default_factory=dict[str, BookingTypeOut])
    bookings: dict[str, BookingWrite] = field(default_factory=dict[str, BookingWrite])
    series: dict[str, SeriesWrite] = field(default_factory=dict[str, SeriesWrite])
    quota: QuotaOut | None = None

    def run(self) -> SeedReport:
        self.make_calendars()
        self.monday = self.open_week()
        self.people_and_devices()
        self.workspace(
            "Lab equipment",
            [("Erlangen", [("Lab A", ["Microscope 1", "Microscope 2"]), "Laptops"])],
            [
                BookingTypeDef(
                    "Booking",
                    "#2563eb",
                    Blocks.SHARED,
                    OnConflict.REJECT,
                    Decimal(1),
                    granularity="minute",
                    minute_step=30,
                    rules=(
                        DurationRuleIn(kind="duration", min="PT30M", max="PT8H"),
                        WorkingTimeRuleIn(kind="working_time"),  # all of it, on every resource
                    ),
                ),
                BookingTypeDef("Maintenance", "#dc2626", Blocks.EVERYWHERE, OnConflict.REJECT),
            ],
        )
        self.workspace(
            "Vacation",
            [("Engineering", ["Alice", "Bob"]), ("Design", ["Chris"])],
            [
                BookingTypeDef(
                    "Vacation",
                    "#16a34a",
                    Blocks.EVERYWHERE,
                    OnConflict.WARN,
                    granularity="half_day",
                    rules=(OverlapRuleIn(kind="overlap"),),  # with no types named: another vacation
                    approval="required",
                ),
                BookingTypeDef(
                    "Sick leave",
                    "#64748b",
                    Blocks.EVERYWHERE,
                    OnConflict.WARN,
                    granularity="day",
                    privacy="private",
                    private_label="Absent",
                    field_defs=(FieldDef(key="note", label="Note", type=FieldType.TEXT, private=True),),
                ),
            ],
        )
        self.workspace(
            "Projects",
            [("Engineering", ["Alice", "Bob"]), ("Design", ["Chris", "Designer (open)"])],
            [
                BookingTypeDef(
                    "Allocation",
                    "#7c3aed",
                    Blocks.SHARED,
                    OnConflict.WARN,
                    Decimal(50),
                    granularity="day",
                    field_defs=(TICKET_FIELD,) if self.plugin else (),
                    tentative=True,
                    category="Client work",
                )
            ],
        )
        self.workspace(
            "On-call",
            ["Alice", "Bob"],
            [
                BookingTypeDef(
                    "On-call",
                    "#ea580c",
                    Blocks.WORKSPACE,
                    OnConflict.WARN,
                    rules=(WEEKENDS,) if self.plugin else (),
                )
            ],
        )
        self.workspace(
            "Loans",
            ["Loaner laptops", "Tablets"],
            [
                BookingTypeDef(
                    "Loan",
                    "#0891b2",
                    Blocks.SHARED,
                    OnConflict.REJECT,
                    Decimal(1),
                    granularity="minute",
                    minute_step=30,
                    handover="staff",
                )
            ],
            views=WorkspaceViews(utilization="left"),
        )
        self.permissions()
        self.year_end_closing()
        self.quota = self.annual_leave()
        self.sample_bookings()
        self.microscopy_training()
        return SeedReport(
            monday=self.monday,
            workspaces=self.workspaces,
            bookings=self.bookings,
            quota=self.quota,
            series=self.series,
        )

    def make_calendars(self) -> None:
        """Germany (Bavaria) with its public holidays, and two calendars that inherit them (M2 spec §11)."""

        def week(days: Sequence[DayName], start: str, end: str) -> list[WeekPatternIn]:
            return [WeekPatternIn(days={name: [HoursIn(start=start, end=end)] for name in days})]

        half_days = [
            CalendarExceptionIn(
                start_date=on,
                end_date=on,
                hours=[HoursIn(start="09:00", end="12:00")],
                name=name,
                day_value=Decimal("0.5"),
            )
            for year in (self.monday.year, self.monday.year + 1)
            for name, on in (("Christmas Eve", date(year, 12, 24)), ("New Year's Eve", date(year, 12, 31)))
        ]
        germany = self.s.calendars.create(
            CalendarIn(
                name="Germany (Bavaria)",
                time_zone=TIME_ZONE,
                weeks=week(WEEKDAYS, "09:00", "17:00"),
                holidays=[HolidayRegionIn(country="DE", subdivision="BY")],
                exceptions=half_days,
            )
        )
        lab = CalendarIn(name="Lab hours", parent_id=germany.id, weeks=week(WEEKDAYS, "08:00", "18:00"))
        part_time = CalendarIn(
            name="Part-time (Mon–Wed)", parent_id=germany.id, weeks=week(("mon", "tue", "wed"), "09:00", "17:00")
        )
        self.calendars[germany.name] = germany.id
        for calendar in (lab, part_time):
            self.calendars[calendar.name] = self.s.calendars.create(calendar).id

    def open_week(self) -> date:
        """The first Monday, from this week's on, when the lab is open from 9:00 to 17:00 on each of `LAB_DAYS`."""
        monday = self.monday
        for _ in range(MAX_WEEKS_ON):
            if all(self.lab_open(monday + timedelta(days=day)) for day in LAB_DAYS):
                return monday
            monday += timedelta(weeks=1)
        raise RuntimeError(f"the lab is closed on a sample day in each of the {MAX_WEEKS_ON} weeks from {self.monday}")

    def lab_open(self, day: date) -> bool:
        start, end = berlin(day, 9), berlin(day, 17)
        working = self.s.calendars.working_time(self.calendars["Lab hours"], start=start, end=end).working
        return [(interval.start, interval.end) for interval in working] == [(start, end)]

    def people_and_devices(self) -> None:
        person = self.s.resource_types.create(
            ResourceTypeIn(
                name="Person",
                capacity_unit="%",
                default_capacity=Decimal(100),
                calendar_id=self.calendars["Germany (Bavaria)"],
                field_defs=[
                    FieldDef(
                        key="department",
                        label="Department",
                        type=FieldType.SELECT,
                        options=[
                            FieldOption(value="engineering", label="Engineering"),
                            FieldOption(value="design", label="Design"),
                        ],
                    ),
                    FieldDef(key="role", label="Role", type=FieldType.TEXT),
                    # The first day employed: "Annual leave" pro-rates the allowance of the year someone joins.
                    FieldDef(key="start_date", label="Start date", type=FieldType.DATE),
                ],
            )
        )
        device = self.s.resource_types.create(
            ResourceTypeIn(
                name="Device",
                capacity_unit="units",
                default_capacity=Decimal(1),
                calendar_id=self.calendars["Lab hours"],
                field_defs=[
                    FieldDef(key="serial_number", label="Serial number", type=FieldType.TEXT),
                    *([FieldDef(key="photo", label="Photo", type=FieldType.IMAGE)] if self.pictures else []),
                ],
            )
        )
        self.resource(
            person, "Alice", fields={"department": "engineering", "role": "Backend developer"}, user_id="alice"
        )
        bob = {"department": "engineering", "role": "Frontend developer", "start_date": f"{self.monday.year}-07-01"}
        self.resource(person, "Bob", fields=bob, user_id="bob")
        self.resource(
            person,
            "Chris",
            fields={"department": "design", "role": "Product designer", "start_date": f"{self.monday.year}-01-01"},
            calendar_id=self.calendars["Part-time (Mon–Wed)"],
            user_id="chris",
        )
        # An open role, for grouping and filtering by department (M5 spec §8, §9): no department, no user.
        self.resource(person, "Designer (open)", fields={"role": "Designer"})
        scope = {"serial_number": "MS-1001"}
        if self.pictures:
            scope["photo"] = str(self.s.files.create(microscope_png()).id)
        self.resource(device, "Microscope 1", fields=scope)
        self.resource(device, "Microscope 2", fields={"serial_number": "MS-1002"})
        self.resource(device, "Laptops", capacity=Decimal(10), description="A pool of 10 identical laptops.")
        self.resource(device, "Loaner laptops", capacity=Decimal(5), description="5 laptops to borrow.")
        self.resource(device, "Tablets", capacity=Decimal(3), description="3 tablets to borrow.")

    def resource(
        self,
        resource_type: ResourceTypeOut,
        name: str,
        *,
        capacity: Decimal | None = None,
        fields: dict[str, str] | None = None,
        description: str | None = None,
        calendar_id: uuid.UUID | None = None,
        user_id: str | None = None,
    ) -> None:
        data = ResourceIn(
            resource_type_id=resource_type.id,
            name=name,
            fields=fields or {},
            description=description,
            calendar_id=calendar_id,
            user_id=user_id,
        )
        if capacity is not None:
            data.capacity = capacity  # left out (not null): the type's default capacity
        self.resources[name] = self.s.resources.create(data).id

    def workspace(
        self, name: str, tree: Tree, types: Sequence["BookingTypeDef"], views: WorkspaceViews | None = None
    ) -> None:
        workspace = self.s.workspaces.create(
            WorkspaceIn(name=name, time_zone=TIME_ZONE, views=views or WorkspaceViews())
        )
        self.workspaces[name] = workspace
        self.tree(workspace.id, tree)
        for definition in types:
            self.types[definition.name] = self.s.booking_types.create(definition.input(workspace.id))

    def permissions(self) -> None:
        """The preset roles, and who has which where (M3 spec §9)."""
        presets = {str(r.preset): r for r in self.s.roles.presets()}

        def give(preset: str, kind: PrincipalKind, id: str | None, *workspaces: str) -> None:
            for workspace in workspaces or (None,):
                self.s.role_assignments.create(
                    RoleAssignmentIn(
                        role_id=presets[preset].id,
                        principal=Principal(kind=kind, id=id),
                        workspace_id=self.workspaces[workspace].id if workspace else None,
                    )
                )

        give("owner", "user", "alice")  # tenant-wide
        give("member", "group", "staff", "Vacation")
        give("member", "user", "bob", "Lab equipment", "On-call")
        for user in ("chris", "dana"):
            give("viewer", "user", user, "Lab equipment", "Projects")
        give("viewer", "everyone", None, "On-call")
        give("approver", "user", "bob", "Loans")  # approver hands over (M8 spec §5.1)

    def tree(self, workspace_id: uuid.UUID, items: Tree, parent_id: uuid.UUID | None = None) -> None:
        for item in items:
            if isinstance(item, str):
                self.s.nodes.create(workspace_id, NodeIn(parent_id=parent_id, resource_id=self.resources[item]))
            else:
                label, children = item
                group = self.s.nodes.create(workspace_id, NodeIn(parent_id=parent_id, label=label))
                self.tree(workspace_id, children, group.id)

    def year_end_closing(self) -> None:
        """No vacations in the year's last days, the year-end closing; it warns rather than refuses."""
        year = self.monday.year
        self.s.blocked_periods.create(
            BlockedPeriodIn(
                workspace_id=self.workspaces["Vacation"].id,
                name="Year-end closing",
                start=berlin(date(year, 12, 28)),
                end=berlin(date(year + 1, 1, 1)),
                booking_type_ids=[self.types["Vacation"].id],
                on_violation="warn",
                description="The books close for the year: please plan vacations around it.",
            )
        )

    def annual_leave(self) -> QuotaOut:
        """25 days of vacation a year per person, counted in working days (M2 spec §11, M8 spec §4). Chris works
        part-time and gets 15; Bob joined on 1 July, so his first year's allowance is pro-rated (13 of 25). Alice took
        22 days last year: the 3 left carry over into this year, to take by the end of March, as German law has it
        (§ 7 BUrlG); the carry-over runs for last year with `force`, as the quota and the people are newer than it."""
        year = self.monday.year
        quota = self.s.quotas.create(
            QuotaIn(
                workspace_id=self.workspaces["Vacation"].id,
                name="Annual leave",
                booking_type_ids=[self.types["Vacation"].id],
                unit="days",
                per="resource",
                period="year",
                allowance=Decimal(25),
                carry_over=CarryOverIn(max=Decimal(5), expires_after="P3M"),
                pro_rate=ProRateIn(start_field="start_date"),
                description="Working days of vacation a year; public holidays and days off don't count.",
            )
        )
        chris = str(self.resources["Chris"])
        self.s.quota_allowances.create(
            quota.id, QuotaAllowanceIn(subject=chris, amount=Decimal(15), valid_from=date(year, 1, 1))
        )
        # Last year's vacations: four weeks from July's first Monday (20 working days, no holiday in Bavaria) and the
        # Monday and Tuesday a week after October's first Monday (after German Unity Day).
        last = year - 1
        july = first_monday(date(last, 7, 1))
        october = first_monday(date(last, 10, 1)) + timedelta(days=7)
        for first, end in ((july, july + timedelta(days=26)), (october, october + timedelta(days=2))):
            self.s.bookings.create(  # not in the report, whose bookings lie in this week and the next
                BookingIn(
                    booking_type_id=self.types["Vacation"].id,
                    start=berlin(first),
                    end=berlin(end),
                    resources=[AllocationIn(resource_id=self.resources["Alice"])],
                    description="Vacation",
                    status="confirmed",
                )
            )
        try:
            self.s.quotas.carry_over(quota.id, CarryOverRunIn(period=date(last, 1, 1), force=True))
        except ValidationFailed as error:
            # A sample dated ahead of the clock: last year hasn't ended yet, and the hourly schedule carries it later.
            if [issue.params.get("reason") for issue in error.issues] != ["period_not_ended"]:
                raise
        return quota

    def at(self, day: int, hour: int = 0) -> datetime:
        """`hour` o'clock in Berlin on the `day`-th day after the sample's Monday, as UTC."""
        return berlin(self.monday + timedelta(days=day), hour)

    def book(
        self,
        key: str,
        type_name: str,
        shares: Sequence[Share],
        start: datetime,
        end: datetime,
        description: str | None = None,
        fields: dict[str, Any] | None = None,
        *,
        tentative: bool = False,
    ) -> None:
        resources = [
            AllocationIn(resource_id=self.resources[share])
            if isinstance(share, str)
            else AllocationIn(resource_id=self.resources[share[0]], amount=Decimal(share[1]))
            for share in shares
        ]
        self.bookings[key] = self.s.bookings.create(
            BookingIn(
                booking_type_id=self.types[type_name].id,
                start=start,
                end=end,
                resources=resources,
                description=description,
                fields=fields or {},
                status="confirmed",  # the sample's own: vacations need approval, which the seed gives itself
                tentative=tentative,
            )
        )

    def sample_bookings(self) -> None:
        at, book = self.at, self.book
        # Lab equipment: day 0 is this week's Monday.
        book("microscope_1_imaging", "Booking", ["Microscope 1"], at(1, 9), at(1, 12), "Cell imaging")
        book("microscope_2_time_lapse", "Booking", ["Microscope 2"], at(1, 13), at(1, 17), "Live-cell time lapse")
        book(
            "microscope_kit",
            "Booking",
            ["Microscope 1", ("Laptops", 2)],
            at(2, 9),
            at(2, 17),
            "Microscope kit: Microscope 1 with 2 laptops",
        )
        book("microscope_2_service", "Maintenance", ["Microscope 2"], at(3, 8), at(3, 18), "Annual service")
        # Next Tuesday afternoon all 10 laptops are out.
        book("laptop_workshop", "Booking", [("Laptops", 8)], at(8, 9), at(8, 17), "Training workshop")
        book("laptop_loan_1", "Booking", ["Laptops"], at(8, 9), at(8, 17), "Laptop loan")
        book("laptop_loan_2", "Booking", ["Laptops"], at(8, 13), at(8, 17), "Laptop loan")
        # Loans: two loaner laptops out at once on Tuesday afternoon, so 3 of 5 are left.
        book("loaner_a", "Loan", ["Loaner laptops"], at(1, 9), at(1, 17), "Field trip")
        book("loaner_b", "Loan", ["Loaner laptops"], at(1, 13), at(1, 17), "Workshop")
        # Projects first, so the vacation below meets Alice's allocation.
        apollo, zephyr, redesign = (self.ticket(code) for code in ("APO-7", "ZEP-3", "WEB-42"))
        book("alice_apollo", "Allocation", [("Alice", 60)], at(0), at(12), "Project Apollo", apollo)
        book("alice_zephyr", "Allocation", [("Alice", 60)], at(2), at(5), "Project Zephyr", zephyr)  # Alice at 120 %
        book("bob_apollo", "Allocation", ["Bob"], at(0), at(12), "Project Apollo", apollo)  # the type's default, 50 %
        # Only pencilled in (M8 spec §7.1): drawn hatched, and a lighter share of Chris's utilization.
        book(
            "chris_redesign", "Allocation", [("Chris", 80)], at(0), at(3), "Website redesign", redesign, tentative=True
        )
        # Vacation: Chris's fits, and ends at noon; Alice's lies over her Project Apollo allocation.
        book("chris_vacation", "Vacation", ["Chris"], at(7), at(9, 12), "Moving house")
        book("alice_vacation", "Vacation", ["Alice"], at(7), at(14), "Family visit")  # Monday to Sunday
        # Bob's Thursday and Friday off lie inside his Project Apollo allocation: Projects' utilization counts his
        # week 2 over the days he's there (M5 spec §13).
        book("bob_days_off", "Vacation", ["Bob"], at(10), at(12), "Two days off")
        book("bob_sick", "Sick leave", ["Bob"], at(3), at(4), "Flu", {"note": "Doctor's note on file"})  # private
        # On-call counts only in its own workspace, but vacations count everywhere. Shifts lie on weekends (the
        # type's rule), from Saturday to Monday midnight.
        book("bob_on_call", "On-call", ["Bob"], at(5), at(7))
        book("alice_on_call", "On-call", ["Alice"], at(12), at(14))

    def loans(self, s: SchedulerSession, now: datetime) -> dict[str, BookingOut]:
        """The tablet loans by the clock (M8 spec §5): one that ended yesterday, checked out and never returned, so
        it's overdue; and one from this hour for two days, to check out."""
        hour = now.astimezone(UTC).replace(minute=0, second=0, microsecond=0)
        tablet = [AllocationIn(resource_id=self.resources["Tablets"])]
        loan = self.types["Loan"].id

        def create(start: datetime, end: datetime, description: str) -> uuid.UUID:
            made = BookingIn(
                booking_type_id=loan,
                start=start,
                end=end,
                resources=tablet,
                description=description,
                status="confirmed",
            )
            return s.bookings.create(made).id

        late = create(hour - timedelta(days=3), hour - timedelta(days=1), "Conference talk")
        overdue = s.handover.check_out(late, at=hour - timedelta(days=3))
        ready = create(hour, hour + timedelta(days=2), "Site visit")
        return {"tablet_overdue": overdue, "tablet_ready": s.bookings.get(ready)}

    def ticket(self, code: str) -> dict[str, Any]:
        return {"ticket": code} if self.plugin else {}

    def microscopy_training(self) -> None:
        """Every Thursday from 14:00 to 16:00 for 10 weeks, from the sample's first. A week when the lab closes early
        (Christmas Eve, New Year's Eve) or not at all is skipped rather than failing the series (M2 spec §7.3)."""
        self.series["microscopy_training"] = self.s.series.create(
            SeriesIn(
                booking_type_id=self.types["Booking"].id,
                start=self.at(3, 14),
                end=self.at(3, 16),
                resources=[AllocationIn(resource_id=self.resources[TRAINING_RESOURCE])],
                description="Microscopy training",
                rule=f"FREQ=WEEKLY;COUNT={TRAINING_WEEKS}",
                time_zone=TIME_ZONE,
                on_conflict="skip",
            )
        )


@dataclass(frozen=True)
class BookingTypeDef:
    name: str
    color: str
    blocks: Blocks
    on_conflict: OnConflict
    default_amount: Decimal | None = None
    granularity: Granularity = "any"
    minute_step: int = 1
    rules: tuple[RuleIn, ...] = ()
    approval: Approval = "none"
    privacy: Privacy = "public"
    private_label: str = ""
    field_defs: tuple[FieldDef, ...] = ()
    handover: Handover = "none"
    tentative: bool = False  # M8 spec §7.1
    category: str | None = None  # M8 spec §7.2

    def input(self, workspace_id: uuid.UUID) -> BookingTypeIn:
        return BookingTypeIn(
            workspace_id=workspace_id,
            name=self.name,
            color=self.color,
            blocks=self.blocks,
            on_conflict=self.on_conflict,
            default_amount=self.default_amount,
            granularity=self.granularity,
            minute_step=self.minute_step,
            rules=list(self.rules),
            approval=self.approval,
            privacy=self.privacy,
            private_label=self.private_label,
            field_defs=list(self.field_defs),
            handover=self.handover,
            tentative=self.tentative,
            category=self.category,
        )


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="demo-seed", description="Load the demo's sample data into a SQLite file.")
    parser.add_argument("--db", default="demo.db", help="SQLite file (default: demo.db)")
    parser.add_argument("--fresh", action="store_true", help="delete the file first")
    parser.add_argument(
        "--today",
        type=date.fromisoformat,
        default=None,
        help="place the bookings around this day, YYYY-MM-DD (default: today)",
    )
    parser.add_argument(
        "--inbox-url",
        type=_webhook_url,
        default=None,
        metavar="URL",
        help="deliver the events from Bob's request on to the demo host's inbox there, such as "
        "http://127.0.0.1:8000/demo/inbox (default: no webhook)",
    )
    args = parser.parse_args(argv)
    path = Path(args.db)
    files = files_for(path)
    if args.fresh:
        path.unlink(missing_ok=True)
        shutil.rmtree(files.directory, ignore_errors=True)
        files = files_for(path)  # the folder again, empty
    scheduler = Scheduler(f"sqlite:///{path.resolve()}", plugins=[plugin], files=files)
    try:
        migrate(scheduler.db.engine, plugins=[plugin])
        report = seed(scheduler, today=args.today or date.today(), inbox_url=args.inbox_url)
    except AlreadySeeded:
        print(f"{path} already has data. Use --fresh to start over.", file=sys.stderr)
        return 1
    finally:
        scheduler.db.engine.dispose()
    warned = sum(1 for booking in report.bookings.values() if booking.warnings)
    print(
        f"Sample data in {path}: {', '.join(report.workspaces)}; {len(report.bookings)} bookings in the two weeks "
        f"from Monday {report.monday.isoformat()}, {warned} of them with a warning on purpose."
    )
    if report.quota and report.quota.allowance is not None:
        carried_until = date(report.monday.year + 1, 3, 31)
        print(
            f"{report.quota.name}: {int(report.quota.allowance)} days a year per person; Chris works part-time and "
            f"gets 15, and Alice carries 3 days over until {carried_until.isoformat()}."
        )
    zone = ZoneInfo(TIME_ZONE)
    for series in report.series.values():
        start, end = series.start.astimezone(zone), series.end.astimezone(zone)
        skipped = ", ".join(o.recurrence_id.astimezone(zone).date().isoformat() for o in series.skipped)
        print(
            f"Every {DAY_NAMES[start.weekday()]}: {series.description} on {TRAINING_RESOURCE}, {start:%H:%M} to "
            f"{end:%H:%M}, in {len(series.bookings)} of {TRAINING_WEEKS} weeks from {start.date().isoformat()}"
            + (f"; skipped while the lab is closed: {skipped}." if skipped else ".")
        )
    for request in report.requests.values():
        first = request.start.astimezone(zone).date()
        last = (request.end.astimezone(zone) - timedelta(days=1)).date()  # it ends at the midnight after
        who = USERS[request.created_by].display_name if request.created_by in USERS else request.created_by
        print(
            f"Waiting for approval: {who}'s vacation, {first.isoformat()} to {last.isoformat()}. "
            "Sign in as Alice to approve or decline it."
        )
    if report.meeting_rooms is not None:
        left_out = sum(1 for warning in report.meeting_rooms.warnings if warning.left_out)
        print(
            f"Meeting rooms: from the demo plugin's template {MEETING_ROOMS}, Room A and Room B with 8 seats each"
            + (f"; {left_out} of its sample meetings left out, not on a working day." if left_out else ".")
        )
    if args.inbox_url is not None:
        print(f"Webhook deliveries go to {args.inbox_url}, where the demo host shows them.")
    return 0


def _webhook_url(value: str) -> str:
    """`value`, checked as the library checks a webhook's URL, so that a URL it refuses stops the seed before it loads
    anything."""
    try:
        valid = not url_issues(WebhookIn(url=value).url)
    except ValidationError:
        valid = False
    if not valid:
        raise argparse.ArgumentTypeError(
            f"{value!r} isn't a webhook URL: http:// or https://, without a user name or password"
        )
    return value


if __name__ == "__main__":
    sys.exit(main())
