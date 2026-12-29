"""Visitors at the same moment (M10 spec §6.5): the last free piece goes to one of two, a link's limits hold for asks
that arrive together, and one visit confirmed twice at once is one booking. On both databases: SQLite makes the second
writer wait, PostgreSQL holds rows."""

import threading
from collections.abc import Callable, Iterator
from typing import Any

import pytest
from sqlalchemy import func, select

from open_scheduler.errors import SchedulerError
from open_scheduler.storage import Database
from open_scheduler_products.equipment.visitors import visits
from open_scheduler_products.equipment.visitors.codes import opened_link, opened_visit
from open_scheduler_products.models import VisitRow

from .visitor_helpers import ELEVEN, TEN, Front, code_of, front_at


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
