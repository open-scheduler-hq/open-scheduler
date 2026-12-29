"""Visitors at the same moment (M10 spec §6.5): the last free piece goes to one of two, a link's limits hold for asks
that arrive together, one visit confirmed twice at once is one booking, and nothing of a person is left by a request
confirmed while they delete their data. On both databases: SQLite makes the second writer wait, PostgreSQL holds rows,
always in one order: the links, the visits, then the engine's."""

import threading
import time
import uuid
from collections.abc import Callable, Iterator
from typing import Any

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.exc import OperationalError

from open_scheduler.errors import SchedulerError
from open_scheduler.service import SchedulerSession
from open_scheduler.storage import Database
from open_scheduler_products.equipment.categories import delete_category, lock_catalogue
from open_scheduler_products.equipment.visitors import visits
from open_scheduler_products.equipment.visitors.cleaning import clean
from open_scheduler_products.equipment.visitors.codes import opened_link, opened_visit
from open_scheduler_products.models import BookingLinkRow, EquipmentCategoryRow, VisitRow

from .equipment_helpers import API, EQUIPMENT
from .test_planning_capacity_concurrency import holds_up
from .visitor_helpers import ELEVEN, NOON, TEN, Front, code_of, front_at


@pytest.fixture
def front(db: Database) -> Iterator[Front]:
    with front_at(db) as made:
        yield made


def at_once(*work: Callable[[], Any]) -> list[Any]:
    barrier = threading.Barrier(len(work))
    outcomes: list[Any] = []

    def run(job: Callable[[], Any]) -> None:
        barrier.wait()
        try:
            outcomes.append(job())
        except Exception as error:
            outcomes.append(error)

    threads = [threading.Thread(target=run, args=(job,)) for job in work]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    return outcomes


def refusals(outcomes: list[Any]) -> list[str]:
    for outcome in outcomes:
        assert not isinstance(outcome, Exception) or isinstance(outcome, SchedulerError), repr(outcome)
    return [outcome.code for outcome in outcomes if isinstance(outcome, SchedulerError)]


def confirming(front: Front, visit: str) -> Callable[[], Any]:
    scheduler = front.shop.place.scheduler
    return lambda: visits.confirm(scheduler, opened_visit(scheduler, visit))


def test_two_visitors_after_the_last_piece(front: Front) -> None:
    room = front.shop.item("Blue room", "room")
    link = front.code(room)
    front.ask(link, room, email="one@visitor.example")
    front.ask(link, room, email="two@visitor.example")
    asked = [code_of(email.url) for email in front.mail()]
    outcomes = at_once(*(confirming(front, visit) for visit in asked))
    assert refusals(outcomes) == ["products.visit_taken"]
    assert len(front.bookings()) == 1


def test_one_visit_confirmed_twice_at_once_is_one_booking(front: Front) -> None:
    room = front.shop.item("Blue room", "room")
    front.ask(front.code(room), room)
    [email] = front.mail()
    again = confirming(front, code_of(email.url))
    outcomes = at_once(again, again)
    assert refusals(outcomes) == [] and outcomes[0] == outcomes[1]
    assert len(front.bookings()) == 1


def test_asks_that_arrive_together_pass_no_limit(front: Front, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(visits, "CLIENT_ASKS", 2)
    room = front.shop.item("Blue room", "room")
    link, scheduler = front.code(room), front.shop.place.scheduler
    data = visits.AskIn.model_validate(
        {"link": link, "item_id": room, "start": TEN, "end": ELEVEN, "name": "Vera", "email": "v@visitor.example"}
    )

    def ask() -> Any:
        return visits.ask(scheduler, opened_link(scheduler, link), data, client="phone", by_email=True)

    outcomes = at_once(ask, ask, ask, ask)
    assert refusals(outcomes) == ["products.visit_too_many"] * 2
    with front.shop.place.session() as session, session.read() as s:
        assert s.scalar(select(func.count()).select_from(VisitRow)) == 2


def forgetting(front: Front, visit: str) -> Callable[[], Any]:
    scheduler = front.shop.place.scheduler
    return lambda: visits.forget(scheduler, opened_visit(scheduler, visit))


def kept(front: Front) -> int:
    with front.shop.place.session() as session, session.read() as s:
        return s.scalar(select(func.count()).select_from(VisitRow).where(VisitRow.name.is_not(None))) or 0


def test_two_pages_of_one_person_deleted_at_once(front: Front) -> None:
    room = front.shop.item("Blue room", "room")
    link = front.code(room)
    pages = [front.confirmed(link, room), front.confirmed(link, room, ELEVEN, NOON)]
    outcomes = at_once(*(forgetting(front, visit) for visit in pages))
    assert refusals(outcomes) in ([], ["products.visit_gone"])  # the second had nothing left to do, or wasn't there
    assert kept(front) == 0 and [b["status"] for b in front.bookings()] == ["cancelled"] * 2


def test_a_request_confirmed_while_its_person_deletes_their_data_leaves_nothing(front: Front) -> None:
    room = front.shop.item("Blue room", "room")
    link = front.code(room)
    first = front.confirmed(link, room)
    front.ask(link, room, ELEVEN, NOON)
    [email] = front.mail()
    outcomes = at_once(forgetting(front, first), confirming(front, code_of(email.url)))
    assert set(refusals(outcomes)) <= {"products.visit_gone"}
    assert kept(front) == 0 and {b["status"] for b in front.bookings()} == {"cancelled"}


def staff(front: Front, booking: str, action: str) -> tuple[int, Any]:
    answer = front.shop.place.client.post(
        f"/v1/bookings/{booking}/{action}", json={}, headers={"X-User": "ada", "X-Tenant": "acme"}
    )
    return answer.status_code, answer.json()


def two_loans(front: Front, limited: bool) -> tuple[str, list[str]]:
    """A visitor's page, and the ids of the two bookings they made, the first one first; with `limited`, a limit that
    counts both."""
    if limited:
        limit = {"workspace_id": front.shop.workspace, "unit": "hours", "per": "workspace", "period": "week"}
        counted = {"booking_type_ids": [front.shop.booking_types["loan"]], "name": "Loans", "allowance": 100}
        front.shop.call("POST", "/quotas", {**limit, **counted}, status=201)
    camera = front.shop.item("Camera", "loan")
    link = front.code(camera, needs_approval=False)
    visit = front.confirmed(link, camera)
    front.confirmed(link, camera, ELEVEN, NOON)
    return visit, [b["id"] for b in sorted(front.bookings(), key=lambda b: str(b["start"]))]


@pytest.mark.parametrize("limited", [True, False], ids=["a limit counts them", "no limit"])
def test_a_booking_cancelled_by_staff_while_its_visitor_deletes_their_data(
    front: Front, db: Database, monkeypatch: pytest.MonkeyPatch, limited: bool
) -> None:
    """The deletion has called off the first of two when staff cancels the second: staff waits, then hears that it's
    cancelled. When the deletion came to its bookings one by one, staff held the second and waited for the limit,
    and the visitor got an error."""
    if db.dialect_name != "postgresql":
        pytest.skip("PostgreSQL only: SQLite runs one write at a time")
    visit, [_, second] = two_loans(front, limited)
    there, done, waited = threading.Event(), threading.Event(), list[bool]()
    real = visits._call_off  # pyright: ignore[reportPrivateUsage]

    def gated(session: SchedulerSession, booking_id: uuid.UUID) -> None:
        real(session, booking_id)
        if not waited:
            with session.write() as s:
                waited.append(holds_up(db, s, there, done))

    def cancelling() -> Any:
        there.wait(10)
        try:
            return staff(front, second, "cancel")
        finally:
            done.set()

    monkeypatch.setattr(visits, "_call_off", gated)
    outcomes = at_once(forgetting(front, visit), cancelling)
    assert refusals(outcomes) == []
    [(status, answer)] = [outcome for outcome in outcomes if isinstance(outcome, tuple)]
    assert (waited, status, answer["code"]) == ([True], 409, "booking.invalid_transition")
    assert kept(front) == 0 and [b["status"] for b in front.bookings()] == ["cancelled"] * 2


@pytest.mark.parametrize("action", ["cancel", "check-out"])
def test_deleting_ones_data_waits_for_what_staff_does_with_a_booking(front: Front, db: Database, action: str) -> None:
    """It goes by what it finds then: a booking staff has cancelled is nothing in its way, and one they have handed out
    keeps its person until it's back. It answered "nothing to cancel" instead, and deleted nothing."""
    if db.dialect_name != "postgresql":
        pytest.skip("PostgreSQL only: SQLite runs one write at a time")
    visit, [first, _] = two_loans(front, True)
    front.clock.at = front.clock.at.replace(day=15, hour=8)  # an hour before the first
    there, outcomes = threading.Event(), list[Any]()

    def work() -> None:
        outcomes.extend(at_once(forgetting(front, visit)))

    deleting = threading.Thread(target=work)
    with front.shop.place.session() as session, session.write() as s:
        acts = {"cancel": session.bookings.cancel, "check-out": session.handover.check_out}
        acts[action](uuid.UUID(first))
        deleting.start()
        assert holds_up(db, s, there)
    deleting.join(20)
    out = action == "check-out"
    assert outcomes == [visits.Forgotten(stays=out, later=int(out))]
    assert kept(front) == int(out)
    assert sorted(b["status"] for b in front.bookings()) == ["cancelled", "confirmed" if out else "cancelled"]


def links_are_held(front: Front) -> bool:
    """Whether some transaction holds the links' rows now."""
    held = select(BookingLinkRow.id).with_for_update(nowait=True)
    with front.shop.place.scheduler.db.engine.connect() as connection:
        try:
            connection.execute(held).all()
        except OperationalError:
            return True
    return False


def test_deleting_a_category_takes_its_links_before_the_engines_rows(
    front: Front, db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Confirming holds the links, then waits for the engine's rows: whoever took them the other way round could each
    wait for the other."""
    if db.engine.dialect.name == "sqlite":
        pytest.skip("SQLite has one writer")
    front.code(front.shop.types["loan"], "category")
    assert not links_are_held(front)
    seen: list[bool] = []

    def removing(session: SchedulerSession, row: EquipmentCategoryRow) -> None:
        seen.append(links_are_held(front))
        delete_category(session, row)

    monkeypatch.setattr("open_scheduler_products.equipment.routes.delete_category", removing)
    front.shop.call("DELETE", f"{API}/categories/{front.shop.types['loan']}", status=204, user="ada")
    assert seen == [True]


def test_deleting_a_category_waits_for_an_import_before_it_takes_its_links(front: Front, db: Database) -> None:
    """An import takes a minute or two, and whoever asks for a booking through any link would wait for it too."""
    if db.engine.dialect.name == "sqlite":
        pytest.skip("SQLite has one writer")
    category = front.shop.types["loan"]
    front.code(category, "category")

    def work() -> None:
        front.shop.call("DELETE", f"{API}/categories/{category}", status=204, user="ada")

    deleting, there = threading.Thread(target=work), threading.Event()
    with front.shop.place.session() as session, session.write() as s:
        lock_catalogue(s, uuid.UUID(front.shop.workspace))  # as an import does
        deleting.start()
        assert holds_up(db, s, there)
        assert not links_are_held(front)
    deleting.join(10)
    kept = front.shop.call("GET", API, status=200)["categories"]
    assert category not in {found["resource_type_id"] for found in kept}


@pytest.mark.parametrize("writer", ["the clean-up", "removing Equipment"])
def test_a_writer_of_links_and_visits_waits_for_the_links_first(front: Front, db: Database, writer: str) -> None:
    """While somebody confirms, holding the links, it holds no visit yet: else the one who confirms waits for it."""
    if db.engine.dialect.name == "sqlite":
        pytest.skip("SQLite has one writer")
    room = front.shop.item("Blue room", "room")
    front.confirmed(front.code(room), room)
    place = front.shop.place
    gone = front.shop.item("Red room", "room")
    front.code(gone)
    place.call("DELETE", f"/resources/{gone}", status=204)
    front.clock.on(days=2)

    def work() -> None:
        with place.session() as session:
            if writer == "the clean-up":
                clean(session)
            else:
                session.products.remove(EQUIPMENT)

    other = threading.Thread(target=work)
    with place.scheduler.db.engine.connect() as confirming:
        confirming.execute(select(BookingLinkRow.__table__.c.id).with_for_update()).all()
        other.start()
        waiting = text(
            "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'"
        )
        for _ in range(100):
            with place.scheduler.db.engine.connect() as watching:
                if watching.execute(waiting).scalar():
                    break
            time.sleep(0.05)
        else:
            raise AssertionError("nobody waited for the links")
        confirming.execute(select(VisitRow.__table__.c.id).with_for_update(nowait=True)).all()
    other.join()
    with place.session() as session, session.read() as s:
        assert s.scalar(select(func.count()).select_from(BookingLinkRow)) == (1 if writer == "the clean-up" else 0)
