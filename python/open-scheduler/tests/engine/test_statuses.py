"""How a booking's status changes (spec §5.1, §5.2)."""

import pytest
from hypothesis import given
from hypothesis import strategies as st

from open_scheduler.engine import ACTIVE_STATUSES, BookingStatus
from open_scheduler.engine.statuses import (
    Approval,
    StatusAction,
    approve_needed,
    initial_status,
    transition,
    updated_status,
)

REQUESTED, CONFIRMED = BookingStatus.REQUESTED, BookingStatus.CONFIRMED
DECLINED, CANCELLED = BookingStatus.DECLINED, BookingStatus.CANCELLED


def test_only_requested_and_confirmed_are_active() -> None:
    assert {REQUESTED, CONFIRMED} == ACTIVE_STATUSES


@pytest.mark.parametrize(("approval", "expected"), [(Approval.NONE, CONFIRMED), (Approval.REQUIRED, REQUESTED)])
def test_a_new_booking_waits_for_approval_only_when_its_type_needs_it(
    approval: Approval, expected: BookingStatus
) -> None:
    assert initial_status(approval) is expected


@pytest.mark.parametrize(
    ("stored", "approval", "changed", "type_changed", "expected"),
    [
        # A change of times, resources, amounts or type on a type with approval asks again.
        (CONFIRMED, Approval.REQUIRED, True, False, REQUESTED),
        (CONFIRMED, Approval.REQUIRED, True, True, REQUESTED),
        # Descriptions, fields and metadata keep the status.
        (CONFIRMED, Approval.REQUIRED, False, False, CONFIRMED),
        (REQUESTED, Approval.REQUIRED, False, False, REQUESTED),
        (REQUESTED, Approval.REQUIRED, True, False, REQUESTED),
        # A type change to a type without approval confirms a request.
        (REQUESTED, Approval.NONE, True, True, CONFIRMED),
        # Without a type change, a request on a type without approval stays one (it was asked for).
        (REQUESTED, Approval.NONE, True, False, REQUESTED),
        (CONFIRMED, Approval.NONE, True, False, CONFIRMED),
        (CONFIRMED, Approval.NONE, True, True, CONFIRMED),
    ],
)
def test_an_update_changes_the_status_as_the_spec_says(
    stored: BookingStatus, approval: Approval, changed: bool, type_changed: bool, expected: BookingStatus
) -> None:
    assert updated_status(stored, approval, changed=changed, type_changed=type_changed) is expected


@pytest.mark.parametrize(
    ("default", "chosen", "expected"),
    [
        (REQUESTED, CONFIRMED, True),
        (REQUESTED, REQUESTED, False),
        (CONFIRMED, CONFIRMED, False),
        (CONFIRMED, REQUESTED, False),
    ],
)
def test_confirming_what_would_wait_for_approval_needs_the_approve_permission(
    default: BookingStatus, chosen: BookingStatus, expected: bool
) -> None:
    assert approve_needed(default, chosen) is expected


@pytest.mark.parametrize(
    ("action", "current", "expected"),
    [
        (StatusAction.APPROVE, REQUESTED, CONFIRMED),
        (StatusAction.DECLINE, REQUESTED, DECLINED),
        (StatusAction.CANCEL, REQUESTED, CANCELLED),
        (StatusAction.CANCEL, CONFIRMED, CANCELLED),
        (StatusAction.APPROVE, CONFIRMED, None),
        (StatusAction.APPROVE, DECLINED, None),
        (StatusAction.APPROVE, CANCELLED, None),
        (StatusAction.DECLINE, CONFIRMED, None),
        (StatusAction.DECLINE, DECLINED, None),
        (StatusAction.DECLINE, CANCELLED, None),
        (StatusAction.CANCEL, DECLINED, None),
        (StatusAction.CANCEL, CANCELLED, None),
    ],
)
def test_each_action_starts_only_from_its_statuses(
    action: StatusAction, current: BookingStatus, expected: BookingStatus | None
) -> None:
    assert transition(action, current) is expected


@given(
    st.sampled_from(sorted(ACTIVE_STATUSES)),
    st.sampled_from(list(Approval)),
    st.booleans(),
    st.booleans(),
)
def test_an_update_never_closes_a_booking_and_confirms_a_request_only_by_a_type_change(
    stored: BookingStatus, approval: Approval, changed: bool, type_changed: bool
) -> None:
    changed = changed or type_changed  # a type change is a change
    after = updated_status(stored, approval, changed=changed, type_changed=type_changed)
    assert after in ACTIVE_STATUSES
    if stored is REQUESTED and after is CONFIRMED:
        assert type_changed and approval is Approval.NONE
