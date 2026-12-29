"""The groups a quota per group counts a booking in (M8 spec §14.9): those of the person it's for, as the host says.

They decide whether a booking is refused, so nothing is guessed. A rule's `user_groups` answers "no groups" when the
host's lookup fails, which refuses more; here it would let the booking past its limit. So a failing lookup refuses the
write, to be tried again (503 `quota.groups_unavailable`), and a host without `get_user` can't have such quotas (501
`quota.groups_unsupported`). Only what such a quota counts asks (`counted_groups`): every other booking is written as if
there were none.
"""

import logging
from typing import cast

from ..engine import BookingSpec
from ..engine.quotas import QuotaPer, QuotaSpec
from ..errors import ServiceUnavailable, Unsupported
from ..hooks import User, UserLookup, reserved_user_id
from ..storage.tenant import OSSession
from .context import Context

__all__ = ["PersonGroups", "counted_groups", "require_group_lookup"]

_log = logging.getLogger("open_scheduler.service")
_KEY = "open_scheduler.person_groups"  # in the write's session


def require_group_lookup(hooks: object | None) -> UserLookup:
    """The host's `get_user`, or 501 `quota.groups_unsupported`: without it, nobody but the caller has known groups.
    So it is without hooks too, where any id is a user but nobody's groups are known."""
    if not isinstance(hooks, UserLookup):
        raise Unsupported(
            "a quota per group needs the host's get_user, to know people's groups", code="quota.groups_unsupported"
        )
    return hooks


class PersonGroups:
    """People's groups, each person asked once per write: the answers are kept in the write's session. The caller's
    come with the request."""

    def __init__(self, ctx: Context, s: OSSession) -> None:
        self._ctx = ctx
        self._found: dict[str, tuple[str, ...]] = s.info.setdefault(_KEY, {})

    def of(self, user_id: str) -> tuple[str, ...]:
        """The person's groups now; none for one the host doesn't know."""
        if user_id == self._ctx.user.id:
            return self._ctx.user.groups
        if user_id not in self._found:
            self._found[user_id] = self._ask(user_id)
        return self._found[user_id]

    def _ask(self, user_id: str) -> tuple[str, ...]:
        """From `get_user`, whose answer comes with the groups; `get_users`' may be names only."""
        if reserved_user_id(user_id):  # the library's own: nobody
            return ()
        lookup, tenant = require_group_lookup(self._ctx.hooks), self._ctx.tenant_id
        try:
            user = cast(object, lookup.get_user(tenant, user_id))  # the host's answer, checked whatever it says it is
        except Exception as error:
            _log.exception("the host's get_user(%r, %r) failed; a quota per group needs the groups", tenant, user_id)
            raise _unavailable() from error
        if user is None:
            return ()
        if not isinstance(user, User) or user.id != user_id:
            got = f"the user {user.id!r}" if isinstance(user, User) else f"a {type(user).__name__}"
            _log.error("the host's get_user(%r, %r) answered %s; a quota per group needs it", tenant, user_id, got)
            raise _unavailable()
        return user.groups


def _unavailable() -> ServiceUnavailable:
    """It names neither the person nor the quota: the caller may not know of either."""
    return ServiceUnavailable("people's groups can't be looked up now; try again", code="quota.groups_unavailable")


def counted_groups(quota: QuotaSpec, booking: BookingSpec, people: PersonGroups) -> tuple[str, ...] | None:
    """The groups `booking_usage` needs to count `booking` in `quota`; None, asking nobody, when it needs none: for
    another kind of quota, one without groups, a booking it doesn't count, or one for nobody."""
    if (
        quota.per is not QuotaPer.GROUP
        or not quota.group_ids
        or not booking.active
        or booking.booked_for is None
        or booking.booking_type_id not in quota.booking_type_ids
    ):
        return None
    return people.of(booking.booked_for)
