"""The demo's sample data (spec §7), made with `Scheduler` directly, without HTTP.

    demo-seed --db demo.db [--fresh] [--today 2026-12-16]

Four workspaces share three people and three devices. The bookings lie in this week and the next, at local times of
this machine (the browser that shows them runs here too), and show every case of the capacity rules (spec §3.4):

- Lab equipment: two microscopes; a microscope kit (Microscope 1 with 2 laptops) as one booking; Microscope 2 in
  maintenance, which blocks it in every workspace; a day when all 10 laptops are out.
- Projects: Alice on two projects at 60 % each (120 %: saved, with a warning); Bob at the type's default of 50 %.
- Vacation: Alice's vacation over her project allocation (a warning; the Projects timeline shows her busy).
- On-call: Bob's weekend, and Alice's, which starts while she's still on vacation (a warning).
"""

import argparse
import sys
import uuid
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from typing import TypeAlias

from open_scheduler.engine.fields import FieldDef, FieldOption, FieldType
from open_scheduler.engine.types import Blocks, OnConflict
from open_scheduler.hooks import User
from open_scheduler.schemas import (
    AllocationIn,
    BookingIn,
    BookingTypeIn,
    BookingTypeOut,
    BookingWrite,
    NodeIn,
    ResourceIn,
    ResourceTypeIn,
    ResourceTypeOut,
    WorkspaceIn,
    WorkspaceOut,
)
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import migrate

from .hooks import TENANT_ID

__all__ = ["AlreadySeeded", "SeedReport", "main", "seed"]

SEED_USER = User(id="demo-seed", display_name="Sample data")

# A workspace tree: a resource by its name, a group as (label, children).
Tree: TypeAlias = list["str | tuple[str, Tree]"]
# A resource in a booking: its name (the booking type's default amount), or its name and an amount.
Share: TypeAlias = "str | tuple[str, int]"


class AlreadySeeded(Exception):
    """The database already has workspaces; the seed only fills an empty one."""


@dataclass(frozen=True)
class SeedReport:
    workspaces: dict[str, WorkspaceOut]
    bookings: dict[str, BookingWrite]


def seed(scheduler: Scheduler, *, today: date) -> SeedReport:
    """Loads the sample data into the `default` tenant, with the bookings around `today`."""
    with scheduler.session(tenant_id=TENANT_ID, user=SEED_USER) as s:
        if s.workspaces.list(limit=1).items:
            raise AlreadySeeded("the database already has workspaces")
        return _Seed(s, monday=today - timedelta(days=today.weekday())).run()


@dataclass
class _Seed:
    s: SchedulerSession
    monday: date
    resources: dict[str, uuid.UUID] = field(default_factory=dict[str, uuid.UUID])
    workspaces: dict[str, WorkspaceOut] = field(default_factory=dict[str, WorkspaceOut])
    types: dict[str, BookingTypeOut] = field(default_factory=dict[str, BookingTypeOut])
    bookings: dict[str, BookingWrite] = field(default_factory=dict[str, BookingWrite])

    def run(self) -> SeedReport:
        self.people_and_devices()
        self.workspace(
            "Lab equipment",
            [("Erlangen", [("Lab A", ["Microscope 1", "Microscope 2"]), "Laptops"])],
            [
                BookingTypeDef("Booking", "#2563eb", Blocks.SHARED, OnConflict.REJECT, Decimal(1)),
                BookingTypeDef("Maintenance", "#dc2626", Blocks.EVERYWHERE, OnConflict.REJECT),
            ],
        )
        self.workspace(
            "Vacation",
            [("Engineering", ["Alice", "Bob"]), ("Design", ["Chris"])],
            [BookingTypeDef("Vacation", "#16a34a", Blocks.EVERYWHERE, OnConflict.WARN)],
        )
        self.workspace(
            "Projects",
            ["Alice", "Bob", "Chris"],
            [BookingTypeDef("Allocation", "#7c3aed", Blocks.SHARED, OnConflict.WARN, Decimal(50))],
        )
        self.workspace(
            "On-call",
            ["Alice", "Bob"],
            [BookingTypeDef("On-call", "#ea580c", Blocks.WORKSPACE, OnConflict.WARN)],
        )
        self.sample_bookings()
        return SeedReport(workspaces=self.workspaces, bookings=self.bookings)

    def people_and_devices(self) -> None:
        person = self.s.resource_types.create(
            ResourceTypeIn(
                name="Person",
                capacity_unit="%",
                default_capacity=Decimal(100),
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
                ],
            )
        )
        device = self.s.resource_types.create(
            ResourceTypeIn(
                name="Device",
                capacity_unit="units",
                default_capacity=Decimal(1),
                field_defs=[FieldDef(key="serial_number", label="Serial number", type=FieldType.TEXT)],
            )
        )
        self.resource(person, "Alice", fields={"department": "engineering", "role": "Backend developer"})
        self.resource(person, "Bob", fields={"department": "engineering", "role": "Frontend developer"})
        self.resource(person, "Chris", fields={"department": "design", "role": "Product designer"})
        self.resource(device, "Microscope 1", fields={"serial_number": "MS-1001"})
        self.resource(device, "Microscope 2", fields={"serial_number": "MS-1002"})
        self.resource(device, "Laptops", capacity=Decimal(10), description="A pool of 10 identical laptops.")

    def resource(
        self,
        resource_type: ResourceTypeOut,
        name: str,
        *,
        capacity: Decimal | None = None,
        fields: dict[str, str] | None = None,
        description: str | None = None,
    ) -> None:
        data = ResourceIn(resource_type_id=resource_type.id, name=name, fields=fields or {}, description=description)
        if capacity is not None:
            data.capacity = capacity  # left out (not null): the type's default capacity
        self.resources[name] = self.s.resources.create(data).id

    def workspace(self, name: str, tree: Tree, types: Sequence["BookingTypeDef"]) -> None:
        workspace = self.s.workspaces.create(WorkspaceIn(name=name))
        self.workspaces[name] = workspace
        self.tree(workspace.id, tree)
        for definition in types:
            self.types[definition.name] = self.s.booking_types.create(definition.input(workspace.id))

    def tree(self, workspace_id: uuid.UUID, items: Tree, parent_id: uuid.UUID | None = None) -> None:
        for item in items:
            if isinstance(item, str):
                self.s.nodes.create(workspace_id, NodeIn(parent_id=parent_id, resource_id=self.resources[item]))
            else:
                label, children = item
                group = self.s.nodes.create(workspace_id, NodeIn(parent_id=parent_id, label=label))
                self.tree(workspace_id, children, group.id)

    def at(self, day: int, hour: int = 0) -> datetime:
        """`hour` o'clock on the `day`-th day after this week's Monday, in this machine's time zone, as UTC."""
        when = self.monday + timedelta(days=day)
        return datetime(when.year, when.month, when.day, hour).astimezone().astimezone(UTC)

    def book(
        self,
        key: str,
        type_name: str,
        shares: Sequence[Share],
        start: datetime,
        end: datetime,
        description: str | None = None,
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
        book("laptop_loan_2", "Booking", ["Laptops"], at(8, 13), at(9, 13), "Laptop loan")
        # Projects first, so the vacation below meets Alice's allocation.
        book("alice_apollo", "Allocation", [("Alice", 60)], at(0), at(12), "Project Apollo")
        book("alice_zephyr", "Allocation", [("Alice", 60)], at(2), at(5), "Project Zephyr")  # Alice at 120 %
        book("bob_apollo", "Allocation", ["Bob"], at(0), at(12), "Project Apollo")  # the type's default, 50 %
        book("chris_redesign", "Allocation", [("Chris", 80)], at(0), at(3), "Website redesign")
        # Vacation: Chris's fits; Alice's lies over her Project Apollo allocation.
        book("chris_vacation", "Vacation", ["Chris"], at(3), at(5))
        book("alice_vacation", "Vacation", ["Alice"], at(7), at(12))
        # On-call counts only in its own workspace, but vacations count everywhere.
        book("bob_on_call", "On-call", ["Bob"], at(4, 17), at(7, 9))
        book("alice_on_call", "On-call", ["Alice"], at(11, 17), at(14, 9))


@dataclass(frozen=True)
class BookingTypeDef:
    name: str
    color: str
    blocks: Blocks
    on_conflict: OnConflict
    default_amount: Decimal | None = None

    def input(self, workspace_id: uuid.UUID) -> BookingTypeIn:
        return BookingTypeIn(
            workspace_id=workspace_id,
            name=self.name,
            color=self.color,
            blocks=self.blocks,
            on_conflict=self.on_conflict,
            default_amount=self.default_amount,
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
    args = parser.parse_args(argv)
    path = Path(args.db)
    if args.fresh:
        path.unlink(missing_ok=True)
    scheduler = Scheduler(f"sqlite:///{path.resolve()}")
    try:
        migrate(scheduler.db.engine)
        report = seed(scheduler, today=args.today or date.today())
    except AlreadySeeded:
        print(f"{path} already has data. Use --fresh to start over.", file=sys.stderr)
        return 1
    finally:
        scheduler.db.engine.dispose()
    warned = sum(1 for booking in report.bookings.values() if booking.warnings)
    print(
        f"Sample data in {path}: {', '.join(report.workspaces)}; "
        f"{len(report.bookings)} bookings, {warned} of them over capacity on purpose."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
