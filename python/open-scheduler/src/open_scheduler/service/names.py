"""Names for the users and groups that `principals` fields hold (M8 spec §2.1): users through the host's
`get_user`/`get_users` (`service.users`), groups through its `get_groups` (`hooks.PrincipalSearch`). Names are only
shown, so a host's failure or wrong answer is logged and leaves the id unnamed; nothing fails."""

import logging
from collections.abc import Collection, Iterable, Mapping
from typing import cast

from ..engine.fields import FieldType, is_principal, principal_key
from ..hooks import PrincipalSearch
from ..schemas import GroupOut, ResourceOut, ResourceTypeOut, UserOut
from .context import Context
from .users import name_users

__all__ = ["Names", "name_groups", "name_principals", "principal_keys", "resources_principal_keys", "split_keys"]

_log = logging.getLogger("open_scheduler.service")


def principal_keys(values: Iterable[object]) -> set[str]:
    """The `user:<id>`/`group:<id>` keys of `principals` values; entries of a wrong shape are skipped."""
    keys: set[str] = set()
    for value in values:
        if isinstance(value, list):
            keys |= {principal_key(e) for e in cast(list[object], value) if is_principal(e)}  # pyright: ignore[reportArgumentType]
    return keys


def resources_principal_keys(resources: Iterable[ResourceOut], types: Iterable[ResourceTypeOut]) -> set[str]:
    """The principals the resources' `principals` fields hold, as the resources are given (already without the private
    fields the reader may not see)."""
    fields = {t.id: [d.key for d in t.field_defs if d.type == FieldType.PRINCIPALS] for t in types}
    return principal_keys(r.fields.get(key) for r in resources for key in fields.get(r.resource_type_id, ()))


def split_keys(keys: Iterable[str]) -> tuple[list[str], list[str]]:
    """The user ids and the group ids among `kind:id` keys, each sorted and once."""
    users: set[str] = set()
    groups: set[str] = set()
    for key in keys:
        kind, _, id = key.partition(":")
        (users if kind == "user" else groups).add(id)
    return sorted(users), sorted(groups)


def name_groups(hooks: object | None, tenant_id: str, ids: Collection[str]) -> list[GroupOut]:
    """The groups among `ids` the host's `get_groups` names, by id; none without the method or when it fails."""
    if not ids or not isinstance(hooks, PrincipalSearch):
        return []
    try:
        answer = cast(object, hooks.get_groups(tenant_id, sorted(ids)))
    except Exception:
        _log.exception("the host's get_groups(%r, …) failed; %d groups aren't named", tenant_id, len(ids))
        return []
    if not isinstance(answer, Mapping):
        _log.error("the host's get_groups(%r, …) answered a %s; no group is named", tenant_id, type(answer).__name__)
        return []
    named: list[GroupOut] = []
    for id, name in cast("Mapping[object, object]", answer).items():
        if not isinstance(id, str) or id not in ids or not isinstance(name, str):
            _log.error("the host's get_groups(%r, …) answered %.100r for %.100r; it's ignored", tenant_id, name, id)
            continue
        named.append(GroupOut(id=id, name=name))
    return sorted(named, key=lambda group: group.id)


def name_principals(hooks: object | None, tenant_id: str, keys: Iterable[str]) -> tuple[list[UserOut], list[GroupOut]]:
    """The named users and groups among `kind:id` keys."""
    users, groups = split_keys(keys)
    return name_users(hooks, tenant_id, users), name_groups(hooks, tenant_id, groups)


class Names:
    """`s.names`: names for principals, for reads and exports that show `principals` values (M8 spec §2.1), such as
    the `csv` plugin's. It checks nothing: it names only what the caller already shows."""

    def __init__(self, ctx: Context) -> None:
        self._ctx = ctx

    def principals(self, keys: Collection[str]) -> dict[str, str]:
        """`kind:id` → name, for the keys the host names; others are left out."""
        users, groups = name_principals(self._ctx.hooks, self._ctx.tenant_id, keys)
        return {
            **{f"user:{u.id}": u.display_name or u.id for u in users},
            **{f"group:{g.id}": g.name for g in groups},
        }

    def users(self, ids: Iterable[str]) -> list[UserOut]:
        return name_users(self._ctx.hooks, self._ctx.tenant_id, ids)

    def groups(self, ids: Collection[str]) -> list[GroupOut]:
        return name_groups(self._ctx.hooks, self._ctx.tenant_id, ids)
