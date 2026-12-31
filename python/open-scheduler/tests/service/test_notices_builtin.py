"""The built-in notice kinds (M7 spec §2.2), through the API: each row of the table, its recipients, and no floods (a
series acted on as a whole makes one notice; one occurrence acted on alone makes its own)."""

from datetime import UTC, datetime

import pytest

from open_scheduler.schemas import AllocationIn, BookingPatch, BookingTypeOut, ResourcePatch, SeriesPatch, SeriesWrite
from open_scheduler.service import Scheduler
from open_scheduler.service.notice_views import notice_ref
from open_scheduler.storage import Database

from . import notice_build as nb
from .build import alloc, at
from .notice_build import Host, Office, as_user, book
from .series_build import series_in

NOW = datetime(2026, 12, 7, tzinfo=UTC)
WEEKLY_4 = "FREQ=WEEKLY;COUNT=4"
APPROVERS = {"alice", "chris", "frank"}


@pytest.fixture
def office(db: Database) -> Office:
    return nb.make_office(db)


def scheduler(db: Database, *, at_: datetime = NOW, disabled: tuple[str, ...] = ()) -> Scheduler:
    return Scheduler(db, Host(), load_entry_points=False, clock=lambda: at_, disabled_plugins=disabled)


def told(db: Database, host: Scheduler) -> list[tuple[str, set[str]]]:
    """Make the due notices, then each notice's kind and recipients, in the log's order."""
    nb.make_notices(host)
    return [(notice.kind, set(nb.recipients(db, notice))) for notice in nb.notices(db)]


def clear(db: Database) -> None:
    from sqlalchemy import delete

    from open_scheduler.storage.models import Notice, NoticeRecipient

    with db.session(nb.TENANT) as s:
        s.execute(delete(NoticeRecipient))
        s.execute(delete(Notice))
        s.commit()


# --- bookings ---------------------------------------------------------------------------------------------------------


def test_a_booking_made_for_someone_tells_them(db: Database, office: Office) -> None:
    host = scheduler(db)
    with as_user(host, "dana") as dana:
        book(dana, office.meeting, office.bob, booked_for="bob")
    assert told(db, host) == [("booking.booked_for_you", {"bob"})]


def test_a_request_tells_the_approvers(db: Database, office: Office) -> None:
    host = scheduler(db)
    with as_user(host, "bob") as bob:
        book(bob, office.leave, office.bob, booked_for="bob")
    assert told(db, host) == [("booking.requested", APPROVERS)]


def test_approving_and_declining_tell_the_people_with_the_comment(db: Database, office: Office) -> None:
    host = scheduler(db)
    with as_user(host, "bob") as bob:
        first = book(bob, office.leave, office.bob, booked_for="bob")
        second = book(bob, office.leave, office.bob, booked_for="bob", day=1)
    nb.make_notices(host)
    clear(db)
    with as_user(host, "chris") as chris:
        chris.bookings.approve(first.id, "enjoy")
        chris.bookings.decline(second.id, "too busy")
    assert told(db, host) == [("booking.approved", {"bob"}), ("booking.declined", {"bob"})]
    assert [n.comment for n in nb.notices(db)] == ["enjoy", "too busy"]


def test_cancelling_a_request_tells_the_approvers_too(db: Database, office: Office) -> None:
    host = scheduler(db)
    with as_user(host, "bob") as bob:
        made = book(bob, office.leave, office.bob, booked_for="bob")
    with as_user(host, "dana") as dana:
        dana.bookings.cancel(made.id)
    nb.make_notices(host)
    (_, cancelled) = nb.notices(db)
    assert (cancelled.kind, set(nb.recipients(db, cancelled))) == ("booking.cancelled", {"bob", *APPROVERS})


def test_cancelling_a_confirmed_booking_tells_its_people(db: Database, office: Office) -> None:
    host = scheduler(db)
    with as_user(host, "bob") as bob:
        made = book(bob, office.meeting, office.bob, booked_for="bob")
    with as_user(host, "dana") as dana:
        dana.bookings.cancel(made.id)
    assert told(db, host) == [("booking.cancelled", {"bob"})]


def test_moving_a_booking_tells_its_people_but_a_new_description_doesnt(db: Database, office: Office) -> None:
    host = scheduler(db)
    with as_user(host, "bob") as bob:
        made = book(bob, office.meeting, office.bob, booked_for="bob")
    with as_user(host, "dana") as dana:
        dana.bookings.update(made.id, BookingPatch(description="Planning"))
        dana.bookings.update(made.id, BookingPatch(start=at(11), end=at(12)))
        dana.bookings.update(made.id, BookingPatch(resources=[alloc(office.bob), alloc(office.rooms[0])]))
    assert told(db, host) == [("booking.changed", {"bob"}), ("booking.changed", {"bob"})]


def test_deleting_a_booking_tells_its_people(db: Database, office: Office) -> None:
    host = scheduler(db)
    with as_user(host, "bob") as bob:
        made = book(bob, office.meeting, office.bob, booked_for="bob")
    with as_user(host, "dana") as dana:
        dana.bookings.delete(made.id)
    assert told(db, host) == [("booking.deleted", {"bob"})]


def test_your_own_changes_tell_no_one_but_approvers(db: Database, office: Office) -> None:
    host = scheduler(db)
    with as_user(host, "bob") as bob:
        made = book(bob, office.meeting, office.bob, booked_for="bob")
        bob.bookings.update(made.id, BookingPatch(start=at(11), end=at(12)))
        bob.bookings.delete(made.id)
    assert told(db, host) == []


# --- series -----------------------------------------------------------------------------------------------------------


def _series(host: Scheduler, office: Office, actor: str, type_: BookingTypeOut, **kw: object) -> SeriesWrite:
    with as_user(host, actor) as s:
        return s.series.create(series_in(type_, at(9), at(10), office.bob, rule=WEEKLY_4, booked_for="bob", **kw))


def test_a_series_made_for_someone_tells_them_once(db: Database, office: Office) -> None:
    host = scheduler(db)
    _series(host, office, "dana", office.meeting)
    assert told(db, host) == [("series.booked_for_you", {"bob"})]


def test_a_requested_series_tells_the_approvers_once(db: Database, office: Office) -> None:
    host = scheduler(db)
    _series(host, office, "bob", office.leave)
    assert told(db, host) == [("series.requested", APPROVERS)]


def test_a_series_approved_at_once_makes_one_notice(db: Database, office: Office) -> None:
    host = scheduler(db)
    made = _series(host, office, "bob", office.leave)
    nb.make_notices(host)
    clear(db)
    with as_user(host, "chris") as chris:
        chris.series.approve(made.id)
    assert told(db, host) == [("series.approved", {"bob"})]


@pytest.mark.parametrize("action", ["approve", "cancel", "delete"])
def test_one_occurrence_acted_on_alone_makes_its_own_notice(db: Database, office: Office, action: str) -> None:
    host = scheduler(db)
    made = _series(host, office, "bob", office.leave)
    nb.make_notices(host)
    clear(db)
    occurrence = made.bookings[1].id
    actor = "chris" if action == "approve" else "dana"
    with as_user(host, actor) as s:
        getattr(s.bookings, action)(occurrence)
    expected = {"approve": "booking.approved", "cancel": "booking.cancelled", "delete": "booking.deleted"}[action]
    (notice,) = [(kind, people) for kind, people in told(db, host)]
    assert notice[0] == expected
    assert "bob" in notice[1]


def test_a_template_change_to_a_series_makes_one_notice(db: Database, office: Office) -> None:
    host = scheduler(db)
    made = _series(host, office, "dana", office.meeting)
    nb.make_notices(host)
    clear(db)
    with as_user(host, "dana") as dana:
        dana.series.update(
            made.id, SeriesPatch(resources=[AllocationIn(resource_id=office.bob.id), alloc(office.rooms[1])])
        )
    assert told(db, host) == [("series.changed", {"bob"})]


@pytest.mark.parametrize("when", [NOW, at(12, day=7)], ids=["before it starts", "after its first occurrence"])
def test_a_schedule_change_to_a_series_makes_one_notice(db: Database, office: Office, when: datetime) -> None:
    made = _series(scheduler(db), office, "dana", office.meeting)
    host = scheduler(db, at_=when)
    nb.make_notices(host)
    clear(db)
    with as_user(host, "dana") as dana:
        dana.series.update(made.id, SeriesPatch(start=at(14, day=7), end=at(15, day=7)))
    assert told(db, host) == [("series.changed", {"bob"})]


@pytest.mark.parametrize("change", ["template", "schedule"])
def test_a_series_change_that_makes_it_a_request_again_tells_the_approvers(
    db: Database, office: Office, change: str
) -> None:
    """As a single booking that becomes a request again does (§2.2's `series.requested`)."""
    host = scheduler(db)
    made = _series(host, office, "bob", office.leave)
    with as_user(host, "chris") as chris:
        chris.series.approve(made.id)
    nb.make_notices(host)
    clear(db)
    patch = (
        SeriesPatch(resources=[AllocationIn(resource_id=office.bob.id), alloc(office.rooms[1])])
        if change == "template"
        else SeriesPatch(start=at(14, day=7), end=at(15, day=7))
    )
    with as_user(host, "bob") as bob:
        bob.series.update(made.id, patch)
    assert told(db, host) == [("series.requested", APPROVERS)]


def test_deleting_a_series_makes_one_notice(db: Database, office: Office) -> None:
    host = scheduler(db)
    made = _series(host, office, "dana", office.meeting)
    nb.make_notices(host)
    clear(db)
    with as_user(host, "dana") as dana:
        dana.series.delete(made.id)
    assert told(db, host) == [("series.deleted", {"bob"})]


def test_switched_off_the_built_in_kinds_make_nothing(db: Database, office: Office) -> None:
    host = scheduler(db, disabled=("notices",))
    with as_user(host, "dana") as dana:
        book(dana, office.meeting, office.bob, booked_for="bob")
    assert nb.notice_jobs(db) == []


def test_the_built_in_kinds_are_listed_with_their_email_defaults(db: Database) -> None:
    with as_user(scheduler(db), "alice") as alice:
        (notices,) = [p for p in alice.plugins() if p.name == "notices"]
    emailed = {k.name for k in notices.notice_kinds if k.email_default}
    assert {k.name for k in notices.notice_kinds} == {
        f"{subject}.{what}"
        for subject in ("booking", "series")
        for what in (
            "requested", "stage_approved", "approved", "declined", "cancelled", "booked_for_you", "changed", "deleted"
        )
    } | {"booking.overdue"}  # fmt: skip
    assert emailed == {k.name for k in notices.notice_kinds if not k.name.endswith((".changed", ".deleted"))}
    assert notices.builtin


def test_the_kinds_a_substitute_acts_in_offer_whom_they_acted_for() -> None:
    """`on_behalf_of` is a value of the approvals, declines and stage approvals only (decision 30), and their texts
    show it after "By:" in English and German."""
    from open_scheduler.notices.builtin import NoticesPlugin
    from open_scheduler.notices.texts import MESSAGES

    kinds = {kind.name: set(kind.values) for kind in NoticesPlugin().notice_kinds()}
    acted = {name for name, values in kinds.items() if "on_behalf_of" in values}
    assert acted == {f"{s}.{w}" for s in ("booking", "series") for w in ("approved", "declined", "stage_approved")}
    staged = {"booking.stage_approved", "series.stage_approved"}  # they also say who it waits for now
    assert all(values == {"on_behalf_of", "resource"} for name, values in kinds.items() if name in acted - staged)
    assert all(kinds[name] == {"on_behalf_of", "resource", "stage"} for name in staged)
    assert all(values == {"resource"} for name, values in kinds.items() if name not in acted)  # overdue's too
    assert MESSAGES["en"]["notices.booking.stage_approved.line.4"] == "Acting for: {on_behalf_of}"
    assert MESSAGES["de"]["notices.series.declined.line.4"] == "In Vertretung für: {on_behalf_of}"
    assert MESSAGES["en"]["notices.booking.stage_approved.line.5"] == "Waiting for: {stage}"
    assert MESSAGES["de"]["notices.series.stage_approved.line.5"] == "Wartet auf: {stage}"
    assert not any("{stage}" in text for key, text in MESSAGES["en"].items() if ".stage_approved." not in key)
    assert MESSAGES["en"]["notices.booking.requested.line.4"] == "Where: {workspace}"


def test_a_stage_approval_tells_the_people_and_the_next_approvers(db: Database, office: Office) -> None:
    """With one stage, the type's implicit `approval` stage: approving confirms, so no stage approval is made."""
    host = scheduler(db)
    with as_user(host, "bob") as bob:
        made = book(bob, office.leave, office.bob, booked_for="bob")
    told(db, host)
    clear(db)
    with as_user(host, "chris") as chris:
        chris.bookings.approve(made.id)
    assert [kind for kind, _ in told(db, host)] == ["booking.approved"]


# --- whose: the names of its resources (M10 spec §5.4) ----------------------------------------------------------------


def values(db: Database, host: Scheduler) -> list[tuple[str, dict[str, str]]]:
    """Make the due notices, then each notice's kind and values (as its texts read them), in the log's order."""
    nb.make_notices(host)
    return [(notice.kind, dict(notice_ref(notice).values)) for notice in nb.notices(db)]


def test_every_kind_offers_the_names_of_its_resources() -> None:
    """`{resource}` says whose leave or which room it is: the actor needn't be the person (an approver before)."""
    from open_scheduler.notices.builtin import NoticesPlugin

    assert all("resource" in kind.values for kind in NoticesPlugin().notice_kinds())


def test_a_bookings_notice_names_its_resources_by_name(db: Database, office: Office) -> None:
    host = scheduler(db)
    with as_user(host, "dana") as dana:
        book(dana, office.meeting, office.rooms[1], office.bob, booked_for="bob")
    assert values(db, host) == [("booking.booked_for_you", {"resource": "Bob, Room 1"})]


def test_a_notice_names_a_resource_with_an_accent_beside_its_letter(db: Database, office: Office) -> None:
    host = scheduler(db)
    with as_user(host, "alice") as alice:
        alice.resources.update(office.rooms[1].id, ResourcePatch(name="Örsted"))
        alice.resources.update(office.rooms[2].id, ResourcePatch(name="Zuse"))
    with as_user(host, "dana") as dana:
        book(dana, office.meeting, office.rooms[2], office.rooms[1], office.bob, booked_for="bob")
    assert values(db, host) == [("booking.booked_for_you", {"resource": "Bob, Örsted, Zuse"})]


def test_a_request_and_its_approval_name_whose_it_is(db: Database, office: Office) -> None:
    host = scheduler(db)
    with as_user(host, "bob") as bob:
        made = book(bob, office.leave, office.bob, booked_for="bob")
    with as_user(host, "chris") as chris:
        chris.bookings.approve(made.id)
    assert values(db, host) == [("booking.requested", {"resource": "Bob"}), ("booking.approved", {"resource": "Bob"})]


def test_a_series_notice_names_its_resources(db: Database, office: Office) -> None:
    host = scheduler(db)
    made = _series(host, office, "bob", office.leave)
    with as_user(host, "chris") as chris:
        chris.series.approve(made.id)
    assert values(db, host) == [("series.requested", {"resource": "Bob"}), ("series.approved", {"resource": "Bob"})]


def test_a_resource_deleted_before_the_notice_is_made_is_left_out(db: Database, office: Office) -> None:
    """The notices are made after the write: a resource gone by then is left out of the names, not a failure."""
    host = scheduler(db)
    with as_user(host, "dana") as dana:
        made = book(dana, office.meeting, office.bob, office.rooms[2], booked_for="bob")
        dana.bookings.delete(made.id)
    with as_user(host, "alice") as alice:
        alice.resources.delete(office.rooms[2].id)
    assert values(db, host) == [
        ("booking.booked_for_you", {"resource": "Bob"}),
        ("booking.deleted", {"resource": "Bob"}),
    ]
