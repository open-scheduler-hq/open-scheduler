"""Invitations (M7 spec §6.3; part C plan, decision 11). The code's data holds the invitation's id and the invitation
its current code's hash. Accepting grants the membership and verifies the invited address; one that assigns groups
or roles waits for part D."""

import uuid
from collections.abc import Sequence
from datetime import timedelta
from typing import Any, cast

from sqlalchemy import select
from sqlalchemy.orm import Session

from . import codes
from .accounts import check_email, email_key
from .clock import Clock
from .errors import AppError
from .organizations import add_member
from .storage import InvitationRow, MembershipRow, OneTimeCodeRow, UserRow

__all__ = ["accept", "create", "inspect"]


def create(
    s: Session,
    *,
    organization_id: uuid.UUID,
    email: str,
    invited_by: uuid.UUID | None,
    groups: Sequence[str] = (),
    roles: Sequence[Any] = (),
    lifetime: timedelta = codes.INVITATION_LIFETIME,
    clock: Clock,
) -> tuple[InvitationRow, str]:
    """An invitation and its code."""
    address = check_email(email)
    now = clock.now()
    invitation = InvitationRow(
        id=uuid.uuid4(),
        organization_id=organization_id,
        email=address,
        email_key=email_key(address),
        invited_by=invited_by,
        groups=list(groups),
        roles=list(roles),
        created_at=now,
        ends_at=now + lifetime,
    )
    s.add(invitation)
    s.flush()
    code = codes.issue(
        s,
        "invitation",
        email=address,
        organization_id=organization_id,
        data={"invitation": str(invitation.id)},
        lifetime=lifetime,
        clock=clock,
    )
    invitation.code_hash = codes.digest(code)
    s.flush()
    return invitation, code


def _invitation(s: Session, found: OneTimeCodeRow | None, code: str, clock: Clock) -> InvitationRow | None:
    data: object = found.data if found is not None else None
    if not isinstance(data, dict):
        return None
    try:
        invitation_id = uuid.UUID(str(cast("dict[str, object]", data).get("invitation")))
    except ValueError:
        return None
    invitation = s.get(InvitationRow, invitation_id)
    if (
        invitation is None
        or invitation.code_hash != codes.digest(code)
        or invitation.accepted_at is not None
        or invitation.ends_at <= clock.now()
    ):
        return None
    return invitation


def inspect(s: Session, code: str, *, clock: Clock) -> InvitationRow | None:
    """The invitation a code stands for, without using the code; None for one that isn't valid."""
    return _invitation(s, codes.find(s, "invitation", code, clock=clock), code, clock)


def accept(s: Session, code: str, user: UserRow, *, clock: Clock) -> MembershipRow:
    """Join the organization the code invites to, as `user`, whose email must be the invited one (403
    `invitation.email_mismatch`); 409 `invitation.used` the second time, 400 `invitation.invalid` for a code that
    isn't valid, 409 `invitation.needs_part_d` for one assigning groups or roles."""
    invitation = inspect(s, code, clock=clock)
    if invitation is None:
        used = s.scalar(
            select(OneTimeCodeRow.used_at).where(
                OneTimeCodeRow.code_hash == codes.digest(code), OneTimeCodeRow.kind == "invitation"
            )
        )
        raise AppError(409, "invitation.used") if used is not None else AppError(400, "invitation.invalid")
    if invitation.email_key != user.email_key:
        raise AppError(403, "invitation.email_mismatch")
    if invitation.groups or invitation.roles:
        raise AppError(409, "invitation.needs_part_d")
    if codes.consume(s, "invitation", code, clock=clock) is None:
        raise AppError(409, "invitation.used")
    now = clock.now()
    invitation.accepted_at = now
    membership = add_member(s, invitation.organization_id, user.id, clock=clock)
    stored = s.get(UserRow, user.id)
    if stored is not None and stored.email_verified_at is None:
        stored.email_verified_at = now
    s.flush()
    return membership
