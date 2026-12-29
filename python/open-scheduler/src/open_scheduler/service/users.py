"""The host's users, looked up through its optional `get_user` (M4 spec §12.4): as feeds read as their owner, and as
UIs name the people of the bookings they show (M5 spec §12.5), in batches where the host has `get_users` (M6 spec
§2.7)."""

import logging
from collections.abc import Iterable, Mapping, Sequence
from typing import cast

from ..hooks import AllowAll, User, UserBatchLookup, UserLookup, reserved_user_id
from ..schemas import BookingOut, UserOut

_log = logging.getLogger("open_scheduler.service")

BATCH = 500  # ids per `get_users` call


def users_known(hooks: object | None) -> bool:
    """Whether `get_user` can answer: the hooks have the method (`hooks.UserLookup`), or there are none, which works as
    `AllowAll` does."""
    return hooks is None or isinstance(hooks, UserLookup)


def lookup_user(hooks: object | None, tenant_id: str, user_id: str) -> User | None:
    """The host's user `user_id` of the tenant as they are now, or None: for a user the host doesn't know, and for the
    library's own ids (`hooks.reserved_user_id`), without asking. An answer that isn't that user counts as none, logged
    as the host's error. Without hooks, any id is a user, as with `AllowAll`. `RuntimeError` when the hooks have no
    `get_user` (`users_known`)."""
    lookup: UserLookup
    if hooks is None:
        lookup = AllowAll()
    elif isinstance(hooks, UserLookup):
        lookup = hooks
    else:
        raise RuntimeError("the host's hooks have no get_user method")
    if reserved_user_id(user_id):
        return None
    user = cast(object, lookup.get_user(tenant_id, user_id))  # the host's answer, checked whatever it says it is
    if user is None:
        return None
    if not isinstance(user, User) or user.id != user_id:
        got = f"the user {user.id!r}" if isinstance(user, User) else f"a {type(user).__name__}"
        _log.error("the host's get_user(%r, %r) answered %s; the user counts as unknown", tenant_id, user_id, got)
        return None
    return user


def _batch(lookup: UserBatchLookup, tenant_id: str, user_ids: Sequence[str]) -> list[UserOut]:
    """The users among `user_ids` that one `get_users` call names. An answer for an id that wasn't asked about, or a
    user under another's id, counts for nobody, logged as the host's error; a failing call names nobody, logged."""
    try:
        answer = cast(object, lookup.get_users(tenant_id, user_ids))  # the host's answer, checked whatever it says
    except Exception:
        _log.exception("the host's get_users(%r, …) failed; %d users aren't named", tenant_id, len(user_ids))
        return []
    if not isinstance(answer, Mapping):
        _log.error("the host's get_users(%r, …) answered a %s; nobody is named", tenant_id, type(answer).__name__)
        return []
    asked = set(user_ids)
    named: list[UserOut] = []
    for key, user in cast("Mapping[object, object]", answer).items():
        if key not in asked or not isinstance(user, User) or user.id != key:
            _log.error("the host's get_users(%r, …) answered %.100r for %.100r; it's ignored", tenant_id, user, key)
            continue
        named.append(UserOut(id=user.id, display_name=user.display_name))
    return named


def people_of(bookings: Iterable[BookingOut]) -> set[str]:
    """Whom a read of `bookings` names (M5 spec §12.5): who made them, whom they are for, who handed them out and who
    took them back."""
    named = (id for b in bookings for id in (b.created_by, b.booked_for, b.checked_out_by, b.returned_by))
    return {id for id in named if id is not None}


def name_users(hooks: object | None, tenant_id: str, ids: Iterable[str | None]) -> list[UserOut]:
    """Names for `ids` (M5 spec §12.5), by id: one `get_users` call per 500 people where the hooks have it beside
    `get_user` (M6 spec §2.7), else one `get_user` call per person. The library's own ids, users the host doesn't know
    and those whose lookup fails (logged) are left out, so a view shows their ids; hooks without `get_user` name nobody.
    Names are only shown, so a failing lookup never fails the read."""
    if not users_known(hooks):
        return []
    wanted = sorted({id for id in ids if id is not None and not reserved_user_id(id)})
    if isinstance(hooks, UserBatchLookup):
        parts = (wanted[start : start + BATCH] for start in range(0, len(wanted), BATCH))
        return sorted((user for part in parts for user in _batch(hooks, tenant_id, part)), key=lambda user: user.id)
    named: list[UserOut] = []
    for user_id in wanted:
        try:
            user = lookup_user(hooks, tenant_id, user_id)
        except Exception:
            _log.exception("the host's get_user(%r, %r) failed; the user isn't named", tenant_id, user_id)
            continue
        if user is not None:
            named.append(UserOut(id=user.id, display_name=user.display_name))
    return named
