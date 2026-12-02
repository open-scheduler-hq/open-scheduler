import uuid
from contextlib import AbstractContextManager
from datetime import date, timedelta
from decimal import Decimal
from pathlib import Path
from typing import TypeAlias

import pytest
from open_scheduler.errors import Conflict
from open_scheduler.schemas import AllocationIn, BookingIn, NodeOut
from open_scheduler.service import Scheduler, SchedulerSession

from demo_host.hooks import TENANT_ID
from demo_host.seed import AlreadySeeded, SeedReport, main, seed

from .conftest import READER, local

TODAY = date(2026, 12, 16)  # a Wednesday
MONDAY = date(2026, 12, 14)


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


@pytest.fixture
def report(scheduler: Scheduler) -> SeedReport:
    return seed(scheduler, today=TODAY)


def open_session(scheduler: Scheduler) -> AbstractContextManager[SchedulerSession]:
    return scheduler.session(tenant_id=TENANT_ID, user=READER)


def resource_ids(s: SchedulerSession) -> dict[str, uuid.UUID]:
    return {r.name: r.id for r in s.resources.list().items}


def test_four_workspaces_with_the_trees_of_the_spec(scheduler: Scheduler, report: SeedReport) -> None:
    with open_session(scheduler) as s:
        names = {id: name for name, id in resource_ids(s).items()}
        trees = {w.name: tree(s.nodes.list(w.id), names) for w in s.workspaces.list().items}
    assert trees == {
        "Lab equipment": [("Erlangen", [("Lab A", ["Microscope 1", "Microscope 2"]), "Laptops"])],
        "Vacation": [("Engineering", ["Alice", "Bob"]), ("Design", ["Chris"])],
        "Projects": ["Alice", "Bob", "Chris"],
        "On-call": ["Alice", "Bob"],
    }
    assert set(report.workspaces) == set(trees)


def test_booking_types_of_the_spec(scheduler: Scheduler, report: SeedReport) -> None:
    with open_session(scheduler) as s:
        types = {
            w.name: [(t.name, t.blocks, t.on_conflict, t.default_amount) for t in s.booking_types.list(w.id).items]
            for w in s.workspaces.list().items
        }
    assert types == {
        "Lab equipment": [("Booking", "shared", "reject", Decimal(1)), ("Maintenance", "everywhere", "reject", None)],
        "Vacation": [("Vacation", "everywhere", "warn", None)],
        "Projects": [("Allocation", "shared", "warn", Decimal(50))],
        "On-call": [("On-call", "workspace", "warn", None)],
    }


def test_people_and_devices(scheduler: Scheduler, report: SeedReport) -> None:
    with open_session(scheduler) as s:
        types = {t.name: t for t in s.resource_types.list().items}
        resources = {r.name: r for r in s.resources.list().items}
    person, device = types["Person"], types["Device"]
    assert (person.capacity_unit, person.default_capacity) == ("%", Decimal(100))
    assert [f.key for f in person.field_defs] == ["department", "role"]
    assert (device.capacity_unit, device.default_capacity) == ("units", Decimal(1))
    assert [f.key for f in device.field_defs] == ["serial_number"]
    assert {name: r.capacity for name, r in resources.items()} == {
        "Microscope 1": 1,
        "Microscope 2": 1,
        "Laptops": 10,
        "Alice": 100,
        "Bob": 100,
        "Chris": 100,
    }
    assert {name: resources[name].fields["department"] for name in ("Alice", "Bob", "Chris")} == {
        "Alice": "engineering",
        "Bob": "engineering",
        "Chris": "design",
    }


def test_the_microscope_kit_is_one_booking_of_a_microscope_and_two_laptops(
    scheduler: Scheduler, report: SeedReport
) -> None:
    with open_session(scheduler) as s:
        names = {id: name for name, id in resource_ids(s).items()}
    kit = report.bookings["microscope_kit"]
    assert {names[a.resource_id]: a.amount for a in kit.resources} == {"Microscope 1": 1, "Laptops": 2}


def test_bookings_lie_in_this_week_and_the_next(report: SeedReport) -> None:
    starts = sorted(b.start for b in report.bookings.values())
    assert starts[0] == local(MONDAY)
    assert starts[-1] < local(day(14))


def test_each_warning_case_shows_once(report: SeedReport) -> None:
    warned = {key: [w.code for w in b.warnings] for key, b in report.bookings.items() if b.warnings}
    assert warned == {
        "alice_zephyr": ["booking.over_capacity"],  # staffing: Alice at 120 %
        "alice_vacation": ["booking.over_capacity"],  # a vacation over her project allocation
        "alice_on_call": ["booking.over_capacity"],  # on call while still on vacation
    }
    assert report.bookings["alice_zephyr"].warnings[0].params["load"] == 120


def test_projects_shows_alices_vacation_as_busy(scheduler: Scheduler, report: SeedReport) -> None:
    with open_session(scheduler) as s:
        alice = resource_ids(s)["Alice"]
        timeline = s.timeline(report.workspaces["Projects"].id, start=local(day(7)), end=local(day(14)))
    assert [(b.start, b.end, b.load) for b in timeline.busy if b.resource_id == alice] == [
        (local(day(7)), local(day(12)), 100)
    ]


def test_the_rules_refuse_what_the_sample_leaves_no_room_for(scheduler: Scheduler, report: SeedReport) -> None:
    booking_type = report.bookings["laptop_workshop"].booking_type_id

    def book(resource: str, start_hour: int, on: date) -> None:
        with open_session(scheduler) as s:
            s.bookings.create(
                BookingIn(
                    booking_type_id=booking_type,
                    start=local(on, start_hour),
                    end=local(on, start_hour + 1),
                    resources=[AllocationIn(resource_id=resource_ids(s)[resource])],
                )
            )

    with pytest.raises(Conflict):
        book("Laptops", 14, day(8))  # the 11th laptop
    with pytest.raises(Conflict):
        book("Microscope 1", 10, day(1))  # already booked
    with pytest.raises(Conflict):
        book("Microscope 2", 10, day(3))  # in maintenance
    book("Laptops", 10, day(9))  # a day with laptops to spare


def test_seeding_twice_is_refused(scheduler: Scheduler, report: SeedReport) -> None:
    with pytest.raises(AlreadySeeded):
        seed(scheduler, today=TODAY)


def test_main_seeds_a_file_once_unless_told_to_start_fresh(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    db = tmp_path / "demo.db"
    assert main(["--db", str(db), "--today", "2026-12-16"]) == 0
    assert "Lab equipment" in capsys.readouterr().out
    assert main(["--db", str(db), "--today", "2026-12-16"]) == 1
    assert "--fresh" in capsys.readouterr().err
    assert main(["--db", str(db), "--today", "2026-12-16", "--fresh"]) == 0
    scheduler = Scheduler(f"sqlite:///{db}", load_entry_points=False)
    with open_session(scheduler) as s:
        assert len(s.workspaces.list().items) == 4
    scheduler.db.engine.dispose()
