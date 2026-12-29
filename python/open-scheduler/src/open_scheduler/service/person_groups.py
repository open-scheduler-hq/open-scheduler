"""The groups a quota per group counts a booking in (M8 spec §14.9): those of the person it's for, as the host says.

They decide whether a booking is refused, so nothing is guessed. A rule's `user_groups` answers "no groups" when the
host's lookup fails, which refuses more; here it would let the booking past its limit. So a failing lookup refuses the
write, to be tried again (503 `quota.groups_unavailable`), and a host without `get_user` can't have such quotas (501
`quota.groups_unsupported`). Only what such a quota counts asks (`counted_groups`): every other booking is written as if
there were none.
"""

import logging
from collections.abc import Callable, Collection
from dataclasses import dataclass
from typing import NamedTuple, cast

from ..engine import BookingSpec
from ..engine.quotas import QuotaPer, QuotaSpec
from ..errors import ServiceUnavailable, Unsupported
from ..hooks import User, UserLookup, reserved_user_id
from ..storage.tenant import OSSession
from .context import Context, operation_running
from .names import name_groups

__all__ = ["AskedGroups", "Counted", "PersonGroups", "counted_groups", "require_group_lookup"]

_log = logging.getLogger("open_scheduler.service")
_GROUPS = "open_scheduler.person_groups"  # in the write's session: people's groups
_NAMES = "open_scheduler.group_names"  # and the names of groups


def _host(ctx: Context) -> object | None:
    """Whom to ask: a plugin's job has no `hooks`, and asks through the scheduler's."""
    return ctx.hooks if ctx.lookups is None else ctx.lookups


def require_group_lookup(ctx: Context) -> UserLookup:
    """The host's `get_user`, or 501 `quota.groups_unsupported`: without it, nobody but the caller has known groups.
    So it is without hooks too, where any id is a user but nobody's groups are known."""
    host = _host(ctx)
    if not isinstance(host, UserLookup):
        raise Unsupported(
            "a quota per group needs the host's get_user, to know people's groups", code="quota.groups_unsupported"
        )
    return host


@dataclass(frozen=True)
class _Failed:
    """The host was asked and couldn't say."""


_FAILED = _Failed()
_Answer = tuple[str, ...] | _Failed


class Counted(NamedTuple):
    """Whom a write counts in quotas per group, and the groups of those quotas it may name in its answer."""

    people: Collection[str | None] = ()
    groups: Collection[str] = ()


class AskedGroups:
    """What a write will need to know of the host for quotas per group, asked before it begins: the groups of the
    people it counts, and the names of the groups a refusal or a dry run may tell of. So a slow host holds up nobody
    else's booking, and one that reads its own tables does so while no write of the library is open. Make one, then
    `bring` it into the write as its first step.

    `whom` says who and which, in a short read of its own; it raises nothing the write itself wouldn't. Someone it
    didn't name, since their booking came in between, is asked about when they're counted (`PersonGroups.of`). A
    lookup that fails is raised there too, so that the write says first what else is wrong with it, and one that needs
    nobody's groups after all isn't stopped.

    A call that joins a write already open (a plugin's, a template's) can only ask inside it: in `bring`, before the
    call locks anything."""

    def __init__(self, ctx: Context, whom: Callable[[OSSession], Counted]) -> None:
        self._ctx, self._whom = ctx, whom
        self._joins = operation_running()
        self._groups: dict[str, _Answer] = {}
        self._names: dict[str, str | None] = {}
        if not self._joins and isinstance(_host(ctx), UserLookup):
            with ctx.read() as s:
                counted = whom(s)
            self._ask(counted)

    def bring(self, s: OSSession) -> None:
        groups: dict[str, _Answer] = s.info.setdefault(_GROUPS, {})
        names: dict[str, str | None] = s.info.setdefault(_NAMES, {})
        if self._joins and isinstance(_host(self._ctx), UserLookup):
            self._groups, self._names = groups, names  # what the write knows already isn't asked again
            self._ask(self._whom(s))
        groups.update(self._groups)
        names.update(self._names)

    def _ask(self, counted: Counted) -> None:
        for user_id in dict.fromkeys(counted.people):
            if user_id is not None and user_id != self._ctx.user.id and user_id not in self._groups:
                self._groups[user_id] = _ask(self._ctx, user_id)
        _name(self._ctx, counted.groups, self._names)


class PersonGroups:
    """People's groups in a write, and the names of groups, each asked about once: the answers are kept in the write's
    session (`AskedGroups`). The caller's own groups come with the request."""

    def __init__(self, ctx: Context, s: OSSession) -> None:
        self._ctx = ctx
        self._groups: dict[str, _Answer] = s.info.setdefault(_GROUPS, {})
        self._names: dict[str, str | None] = s.info.setdefault(_NAMES, {})

    def of(self, user_id: str) -> tuple[str, ...]:
        """The person's groups now; none for one the host doesn't know. 503 when the host couldn't say."""
        if user_id == self._ctx.user.id:
            return self._ctx.user.groups
        if user_id not in self._groups:
            self._groups[user_id] = _ask(self._ctx, user_id)
        found = self._groups[user_id]
        if isinstance(found, _Failed):
            # It names neither the person nor the quota: the caller may not know of either.
            raise ServiceUnavailable(
                "people's groups can't be looked up now; try again", code="quota.groups_unavailable"
            )
        return found

    def name(self, group_ids: Collection[str]) -> dict[str, str]:
        """What to call each of these groups: by its id, where the host has no name for it."""
        _name(self._ctx, group_ids, self._names)
        return {id: self._names.get(id) or id for id in group_ids}


def _name(ctx: Context, group_ids: Collection[str], known: dict[str, str | None]) -> None:
    """Fill `known` with the names of these groups; None for one the host doesn't name."""
    if missing := [id for id in group_ids if id not in known]:
        known.update(dict.fromkeys(missing))
        known.update({group.id: group.name for group in name_groups(_host(ctx), ctx.tenant_id, missing)})


def _ask(ctx: Context, user_id: str) -> _Answer:
    """From `get_user`, whose answer comes with the groups; `get_users`' may be names only."""
    if reserved_user_id(user_id):  # the library's own: nobody
        return ()
    lookup, tenant = require_group_lookup(ctx), ctx.tenant_id
    try:
        user = cast(object, lookup.get_user(tenant, user_id))  # the host's answer, checked whatever it says it is
    except Exception:
        _log.exception("the host's get_user(%r, %r) failed; a quota per group needs the groups", tenant, user_id)
        return _FAILED
    if user is None:
        return ()
    if not isinstance(user, User) or user.id != user_id:
        got = f"the user {user.id!r}" if isinstance(user, User) else f"a {type(user).__name__}"
        _log.error("the host's get_user(%r, %r) answered %s; a quota per group needs it", tenant, user_id, got)
        return _FAILED
    return user.groups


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
