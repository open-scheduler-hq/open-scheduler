"""Properties of the facts and permissions the hook receives (M3 spec §2.3, §3.1), against brute-force definitions."""

import uuid

from hypothesis import given
from hypothesis import strategies as st

from open_scheduler.hooks import BookingFacts
from open_scheduler.service.access import booking_facts, permissions_from

USERS = st.sampled_from(["alice", "bob", "chris"])
WORKSPACES = st.sampled_from([uuid.UUID(int=1), uuid.UUID(int=2)])
PERMISSIONS = st.frozensets(st.sampled_from(["workspace.view", "booking.book_own", "booking.approve"]))


@given(
    user=USERS,
    booked_for=st.none() | USERS,
    created_by=st.none() | USERS,
    rows=st.lists(USERS, unique=True, max_size=3),
)
def test_booking_facts_match_their_definition(
    user: str, booked_for: str | None, created_by: str | None, rows: list[str]
) -> None:
    """Own: booked for the user, and no other user's row. Involved: the creator, whom it's for, or one of its rows."""
    others = [row for row in rows if row != user]
    own = booked_for == user and not others
    involved = user in {created_by, booked_for} or user in rows
    assert booking_facts(user, booked_for, created_by, rows) == BookingFacts(own=own, involved=involved)


@given(
    assignments=st.lists(st.tuples(st.none() | WORKSPACES, PERMISSIONS), max_size=5),
    workspace=st.none() | WORKSPACES,
)
def test_permissions_are_the_union_over_matching_scopes(
    assignments: list[tuple[uuid.UUID | None, frozenset[str]]], workspace: uuid.UUID | None
) -> None:
    """Tenant-wide assignments count everywhere; a workspace's only in that workspace."""
    expected: set[str] = set()
    for scope, permissions in assignments:
        if scope is None or scope == workspace:
            expected |= permissions
    assert permissions_from(assignments, workspace) == frozenset(expected)
