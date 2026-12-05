"""The host's users, looked up through its optional `get_user` (M4 spec §12.4): as feeds read as their owner, and as
UIs name the people of the bookings they show (M5 spec §12.5)."""

import logging
from collections.abc import Iterable
from typing import cast

from ..hooks import AllowAll, User, UserLookup, reserved_user_id
from ..schemas import UserOut

_log = logging.getLogger("open_scheduler.service")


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


def name_users(hooks: object | None, tenant_id: str, ids: Iterable[str | None]) -> list[UserOut]:
    """Names for `ids` (M5 spec §12.5), by id: one `get_user` call per person. The library's own ids, users the host
    doesn't know and those whose lookup fails (logged) are left out, so a view shows their ids; hooks without
    `get_user` name nobody. Names are only shown, so a failing lookup never fails the read."""
    if not users_known(hooks):
        return []
    named: list[UserOut] = []
    for user_id in sorted({id for id in ids if id is not None and not reserved_user_id(id)}):
        try:
            user = lookup_user(hooks, tenant_id, user_id)
        except Exception:
            _log.exception("the host's get_user(%r, %r) failed; the user isn't named", tenant_id, user_id)
            continue
        if user is not None:
            named.append(UserOut(id=user.id, display_name=user.display_name))
    return named
