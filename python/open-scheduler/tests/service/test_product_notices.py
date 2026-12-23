"""Notice texts per product (M10 spec §3.12): a booking in a product's workspace takes the product's texts for its
notice kind, for a recipient who sees the workspace; the generic texts otherwise, and when the product's plugin is
gone. A product that gives a title only keeps the generic lines."""

from datetime import UTC, datetime

import pytest
from sqlalchemy import delete, update

from open_scheduler.plugins import Delivery
from open_scheduler.service import Scheduler
from open_scheduler.storage import Database
from open_scheduler.storage.models import BookingType, RoleAssignment, Workspace

from ..plugins.product_plugin import MESSAGES, Shelf
from . import notice_build as nb
from .notice_build import Host, Office, Pings, as_user, book

NOW = datetime(2026, 12, 7, tzinfo=UTC)
GENERIC = "A booking awaits your approval"


@pytest.fixture
def office(db: Database) -> Office:
    """The office's workspace is the product `shelf.desk`'s."""
    made = nb.make_office(db)
    with db.session(nb.TENANT) as s:
        s.execute(update(Workspace).where(Workspace.id == made.ws.id).values(product="shelf.desk"))
        s.commit()
    return made


def requested(db: Database, office: Office, *plugins: object, before_delivery: object = None) -> dict[str, Delivery]:
    """Dana asks for a booking of the type that needs approval for Bob; the request's deliveries, by recipient."""
    pings = Pings(("people",))
    host = Scheduler(db, Host(), plugins=[pings, *plugins], load_entry_points=False, clock=lambda: NOW)
    with as_user(host, "dana") as dana:
        book(dana, office.leave, office.bob, booked_for="bob")
    nb.make_notices(host)
    if callable(before_delivery):
        before_delivery()
    nb.deliver(host)
    return {d.recipient.id: d for d in pings.delivered if d.kind == "booking.requested"}


def test_a_products_booking_uses_its_notice_texts(db: Database, office: Office) -> None:
    chris = requested(db, office, Shelf())["chris"]
    texts = chris.texts("en", "UTC")
    assert texts.title == "Desk request: Leave"
    assert texts.lines == ("Desk asked for by Dana",)


def test_a_missing_locale_falls_back_to_the_products_english(db: Database, office: Office) -> None:
    assert requested(db, office, Shelf())["chris"].texts("de", "UTC").title == "Desk request: Leave"


def test_a_title_alone_keeps_the_generic_lines(db: Database, office: Office, monkeypatch: pytest.MonkeyPatch) -> None:
    english = {k: v for k, v in MESSAGES["en"].items() if not k.startswith("shelf.notice.requested.line")}
    monkeypatch.setitem(MESSAGES, "en", english)
    texts = requested(db, office, Shelf())["chris"].texts("en", "UTC")
    assert texts.title == "Desk request: Leave"
    assert "What: Leave" in texts.lines


@pytest.mark.parametrize("lines", [True, False])
def test_a_products_title_says_its_own_word_for_a_value_it_lacks(
    db: Database, office: Office, monkeypatch: pytest.MonkeyPatch, lines: bool
) -> None:
    """Chris may approve the request but not see a private one: once its type is private, his title lacks the type's
    name, and says the product's word for it (`<key>.missing.<name>`), with its own lines or the generic ones."""
    english = {
        **{k: v for k, v in MESSAGES["en"].items() if lines or not k.startswith("shelf.notice.requested.line")},
        "shelf.notice.missing.type": "a desk",
    }
    monkeypatch.setitem(MESSAGES, "en", english)

    def private() -> None:
        with db.session(nb.TENANT) as s:
            s.execute(update(BookingType).where(BookingType.id == office.leave.id).values(privacy="private"))
            s.commit()

    texts = requested(db, office, Shelf(), before_delivery=private)["chris"].texts("en", "UTC")
    assert texts.title == "Desk request: a desk"


def test_a_plain_workspace_uses_the_generic_texts(db: Database, office: Office) -> None:
    with db.session(nb.TENANT) as s:
        s.execute(update(Workspace).values(product=None))
        s.commit()
    assert requested(db, office, Shelf())["chris"].texts("en", "UTC").title == GENERIC


def test_a_product_whose_plugin_is_gone_uses_the_generic_texts(db: Database, office: Office) -> None:
    """A guard: with no plugin declaring the product, nothing picks its texts."""
    assert requested(db, office)["chris"].texts("en", "UTC").title == GENERIC


def test_a_recipient_who_doesnt_see_the_workspace_gets_the_generic_texts(db: Database, office: Office) -> None:
    def chris_leaves() -> None:
        with db.session(nb.TENANT) as s:
            s.execute(delete(RoleAssignment).where(RoleAssignment.principal_id == "chris"))
            s.commit()

    chris = requested(db, office, Shelf(), before_delivery=chris_leaves)["chris"]
    assert chris.level == "ids"
    assert chris.texts("en", "UTC").title == GENERIC
