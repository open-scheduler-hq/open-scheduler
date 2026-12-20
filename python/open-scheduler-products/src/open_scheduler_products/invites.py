"""Who People invites (M10 spec §4.2): the chosen people's names and Emails, for a holder of `products.people_invite`.
The host sends the invitations; it reads the Emails here, as the plugin, since an inviter may not see private fields."""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass

from sqlalchemy import select

from open_scheduler.service import SchedulerSession

from .directory import locked_directory
from .models import FormerRow
from .sync import today_at

__all__ = ["InviteTarget", "invitation_targets"]


@dataclass(frozen=True)
class InviteTarget:
    """A person to invite: their Email (None without one) and whether an account is them already."""

    person_id: uuid.UUID
    name: str
    email: str | None
    linked: bool


def invitation_targets(session: SchedulerSession, person_ids: Sequence[uuid.UUID]) -> list[InviteTarget]:
    """The people among `person_ids`, in that order, for a holder of `products.people_invite` (403 otherwise; 409
    `products.people_not_ready` before People is set up). An id that isn't a current person is left out: one removed
    and kept as former staff, or whose Left date has passed (one ahead is still working here). The session must serve
    the plugin `products` (`Scheduler.session(..., plugin="products")`)."""
    with session.write() as s:
        row = locked_directory(s)
        session.authorize("products.people_invite")
        formers = set(s.scalars(select(FormerRow.resource_id)))
        with session.as_plugin():
            found = session.resources.get_many(set(person_ids))
            gone = {  # a Left date passed at their location; one ahead is someone still working here
                person.id
                for person in found.values()
                if person.active_until is not None
                and person.active_until < today_at(session, person.fields.get("location"))
            }
    left = formers | gone
    targets: list[InviteTarget] = []
    for person_id in dict.fromkeys(person_ids):
        person = found.get(person_id)
        if person is None or person.resource_type_id != row.person_type_id or person.id in left:
            continue
        email = person.fields.get("email")
        address = email.strip() if isinstance(email, str) and email.strip() else None
        targets.append(InviteTarget(person.id, person.name, address, person.user_id is not None))
    return targets
