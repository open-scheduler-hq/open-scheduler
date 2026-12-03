"""Ids that follow viewing (M3 spec §4.4): conflicts, the overlap rule's findings and a series' skipped occurrences list
the bookings the user may view, from any workspace, and count the others: in `private` when they're in the caller's
workspace, in `other_workspaces` when not."""

from collections.abc import Iterator
from typing import Any

import pytest

from open_scheduler.engine import Blocks, OnConflict
from open_scheduler.errors import Conflict, ValidationFailed
from open_scheduler.schemas import OnViolation, OverlapRuleIn
from open_scheduler.service import SchedulerSession
from open_scheduler.storage import Database

from .build import at, book, booking_type, place, workspace
from .privacy_build import Clinic, Users, decided, hookless, open_clinic
from .series_build import repeat, week

VIOLATIONS: list[tuple[str, OnViolation]] = [("Shift", "reject"), ("Standby", "warn")]


@pytest.fixture
def setup(db: Database) -> Iterator[SchedulerSession]:
    with hookless(db) as session:
        yield session


@pytest.fixture
def as_(db: Database) -> Iterator[Users]:
    with decided(db) as users:
        yield users


@pytest.fixture
def clinic(setup: SchedulerSession) -> Clinic:
    return open_clinic(setup)


def counted(items: list[dict[str, Any]]) -> list[tuple[list[str], int, int]]:
    return [(item["booking_ids"], item["private"], item["other_workspaces"]) for item in items]


def test_conflicts_list_what_the_user_may_view_and_count_the_rest(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    """Bob's day: a private sick leave and a meeting in the team's workspace, and a course in the lab's, whose type
    blocks him everywhere. Paula may view only the meeting; Alice, every one of them."""
    lab = workspace(setup, "Lab")
    place(setup, lab, clinic.bob)
    training = booking_type(setup, lab, "Training", blocks=Blocks.EVERYWHERE)
    sick = book(setup, clinic.sick, at(9), at(11), clinic.bob)
    meeting = book(setup, clinic.meeting, at(12), at(13), clinic.bob)
    course = book(setup, training, at(14), at(15), clinic.bob)

    def overflows(session: SchedulerSession) -> list[tuple[list[str], int, int]]:
        with pytest.raises(Conflict) as error:
            book(session, clinic.meeting, at(8), at(18), clinic.bob)
        return counted(error.value.conflicts)

    assert overflows(as_("paula")) == [([], 1, 0), ([str(meeting.id)], 0, 0), ([], 0, 1)]
    listed = [([str(sick.id)], 0, 0), ([str(meeting.id)], 0, 0), ([str(course.id)], 0, 0)]
    assert overflows(as_("alice")) == listed
    assert overflows(setup) == listed  # without hooks, everything may be viewed


def test_the_overlap_rules_ids_follow_viewing_in_issues_and_in_warnings(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    """Bob's rota entry is private; his chat isn't. Neither type rejects conflicts, so only the overlap rule does."""
    rota = booking_type(setup, clinic.ws, "Rota", privacy="private", on_conflict=OnConflict.WARN)
    chat = booking_type(setup, clinic.ws, "Chat", on_conflict=OnConflict.WARN)
    entry = book(setup, rota, at(9), at(11), clinic.bob)
    talk = book(setup, chat, at(11), at(13), clinic.bob)
    shift, standby = (
        booking_type(
            setup,
            clinic.ws,
            name,
            on_conflict=OnConflict.WARN,
            rules=[OverlapRuleIn(kind="overlap", booking_type_ids=[rota.id, chat.id], on_violation=violation)],
        )
        for name, violation in VIOLATIONS
    )
    paula = as_("paula")
    with pytest.raises(ValidationFailed) as error:
        book(paula, shift, at(10), at(12), clinic.bob)
    [issue] = error.value.issues
    found = (issue.code, issue.params["booking_ids"], issue.params["private"], issue.params["other_workspaces"])
    assert found == ("booking.overlap", [str(talk.id)], 1, 0)
    made = book(paula, standby, at(10), at(12), clinic.bob)
    [warning] = [w for w in made.warnings if w.code == "booking.overlap"]
    assert (warning.params["booking_ids"], warning.params["private"]) == ([str(talk.id)], 1)
    with pytest.raises(ValidationFailed) as error:
        book(as_("alice"), shift, at(10), at(12), clinic.bob)
    assert error.value.issues[0].params["booking_ids"] == sorted([str(entry.id), str(talk.id)])


def test_a_series_skips_occurrences_with_the_ids_the_user_may_view(
    setup: SchedulerSession, clinic: Clinic, as_: Users
) -> None:
    sick = book(setup, clinic.sick, week(2), week(2, 17), clinic.bob)
    for user, ids, private in (("paula", [], 1), ("alice", [str(sick.id)], 0)):
        weekly = repeat(
            as_(user), clinic.meeting, week(1), week(1, 10), clinic.bob, rule="FREQ=WEEKLY;COUNT=3", on_conflict="skip"
        )
        [skipped] = weekly.skipped
        assert skipped.problem.conflicts is not None
        assert counted(skipped.problem.conflicts) == [(ids, private, 0)]
        setup.series.delete(weekly.id)
