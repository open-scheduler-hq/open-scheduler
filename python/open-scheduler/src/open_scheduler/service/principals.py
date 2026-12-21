"""Finding and naming users and groups for `principals` fields (M8 spec §2.1): `s.principal_directory`, which
`GET /v1/principals` serves. Only admins may ask (`tenant.admin`, or `workspace.admin` in some workspace, as the
host's `authorize` decides), since it lists the tenant's people; the host's answers are checked and only names go
out. And which of a workspace's resources the `allowed_users` rules would refuse a user (M8 spec §2.5)."""

import logging
import uuid
from collections.abc import Collection, Sequence
from typing import Literal, cast

from sqlalchemy import select

from ..engine.fields import Issue
from ..engine.rules import AllowedUsersRule, OnViolation, PluginRule, allowed_users_refusal, applicable
from ..errors import Forbidden, Unsupported, ValidationFailed
from ..hooks import FoundPrincipal, PrincipalSearch
from ..plugins import RefusalCheck
from ..schemas import AllowedResourcesOut, NamedPrincipalOut, RefusedResource
from ..storage.models import BookingType, Workspace
from ..storage.tenant import OSSession
from .booking_types import type_rules
from .context import Context, get_or_404
from .convert import workspace_out
from .names import name_principals
from .rule_read import SessionRead

__all__ = ["MAX_FOUND", "MAX_NAMED", "PrincipalDirectory"]

_log = logging.getLogger("open_scheduler.service")

MAX_FOUND = 20  # principals one search answers
MAX_NAMED = 50  # principals one naming request names
KINDS: tuple[Literal["user", "group"], ...] = ("user", "group")


class PrincipalDirectory:
    def __init__(self, ctx: Context) -> None:
        self._ctx = ctx

    def _search_hook(self) -> PrincipalSearch:
        hooks = self._ctx.hooks
        if not isinstance(hooks, PrincipalSearch):
            raise Unsupported("the host's hooks can't find users and groups", code="principals.unsupported")
        return hooks

    def _require_admin(self) -> None:
        """`principals.search`, tenant-wide, else in some workspace (M10 spec §3.1), as the host's `authorize`
        answers."""
        with self._ctx.read() as s:
            if self._ctx.allowed("principals.search", None):
                return
            for workspace_id in s.scalars(select(Workspace.id).order_by(Workspace.id)):
                if self._ctx.allowed("principals.search", None, workspace_id=workspace_id):
                    return
        raise Forbidden("only admins may look up users and groups")

    def search(self, query: str, *, kinds: Collection[str] = KINDS, limit: int = MAX_FOUND) -> list[NamedPrincipalOut]:
        """The host's users and groups of `kinds` whose names match `query` (2 to 100 characters, trimmed), at most
        `limit` (≤ 20). A found entry of a kind not asked for, or without a string name, is ignored and logged."""
        hook = self._search_hook()
        text = query.strip()
        if not 2 <= len(text) <= 100:
            raise ValidationFailed([Issue("value.invalid", ("query",), {"reason": "length", "min": 2, "max": 100})])
        wanted = [k for k in KINDS if k in kinds]
        if not wanted or len(wanted) != len(set(kinds)):
            raise ValidationFailed([Issue("value.invalid", ("kind",), {"reason": "unknown_kind"})])
        self._require_admin()
        count = max(1, min(limit, MAX_FOUND))
        tenant = self._ctx.tenant_id
        answer = cast(object, hook.search_principals(tenant, text, wanted, count))
        if not isinstance(answer, Sequence):
            _log.error("the host's search_principals(%r, …) answered a %s", tenant, type(answer).__name__)
            return []
        found: list[NamedPrincipalOut] = []
        for item in cast(Sequence[object], answer):
            if (
                not isinstance(item, FoundPrincipal)
                or item.kind not in wanted
                or not isinstance(item.id, str)  # pyright: ignore[reportUnnecessaryIsInstance]
                or not 1 <= len(item.id) <= 255
                or not isinstance(item.name, str)  # pyright: ignore[reportUnnecessaryIsInstance]
            ):
                _log.error("the host's search_principals(%r, …) answered %.100r; it's ignored", tenant, item)
                continue
            found.append(NamedPrincipalOut(kind=item.kind, id=item.id, name=item.name, known=True))
        return found[:count]

    def name(self, keys: Sequence[str]) -> list[NamedPrincipalOut]:
        """The names of the principals `keys` (`user:<id>`, `group:<id>`, at most 50), in their order, once each; one
        the host can't name has its id as name and `known: false`."""
        hook = self._search_hook()
        if not keys or len(keys) > MAX_NAMED:
            raise ValidationFailed([Issue("value.invalid", ("principal",), {"reason": "count", "max": MAX_NAMED})])
        for index, key in enumerate(keys):
            kind, sep, id = key.partition(":")
            if not sep or kind not in KINDS or not 1 <= len(id) <= 255:
                raise ValidationFailed([Issue("value.invalid", ("principal", index), {"reason": "principal"})])
        self._require_admin()
        ordered = list(dict.fromkeys(keys))
        users, groups = name_principals(hook, self._ctx.tenant_id, ordered)
        names = {
            **{f"user:{u.id}": u.display_name or u.id for u in users},
            **{f"group:{g.id}": g.name for g in groups},
        }
        out: list[NamedPrincipalOut] = []
        for key in ordered:
            kind, _, id = key.partition(":")
            known = key in names
            principal = cast(Literal["user", "group"], kind)
            out.append(NamedPrincipalOut(kind=principal, id=id, name=names[key] if known else id, known=known))
        return out

    def allowed_resources(
        self, workspace_id: uuid.UUID, booking_type_id: uuid.UUID, user_id: str | None = None
    ) -> AllowedResourcesOut:
        """The tree's resources that the type's `allowed_users` rules, and its plugin rules whose kind answers
        `refused_resources` (M10 spec §3.8), would refuse `user_id` (default: the caller), from the check bookings get,
        so the two agree; each rule only for the resources it covers (§3.7). In tree order, then rule order. Needs
        `workspace.view`, and `workspace.book_others` for another user; a type of another workspace is
        `reference.not_found`."""
        caller = self._ctx.user.id
        user = caller if user_id is None else user_id
        with self._ctx.read() as s:
            workspace = workspace_out(get_or_404(s, Workspace, workspace_id))
            self._ctx.authorize("workspace.view", workspace)
            if user != caller:
                self._ctx.authorize("workspace.book_others", workspace)
            booking_type = s.get(BookingType, booking_type_id)
            if booking_type is None or booking_type.workspace_id != workspace_id:
                params = {"id": str(booking_type_id)}
                raise ValidationFailed([Issue("reference.not_found", ("booking_type_id",), params)])
            every = type_rules(booking_type).rules
            if not any(isinstance(rule, AllowedUsersRule | PluginRule) for rule in every):
                return AllowedResourcesOut(refused=[])
            read = SessionRead(self._ctx, s, workspace_id)
            groups = read.user_groups(user)
            placed = [n.resource_id for n in read.nodes() if n.resource_id is not None]
            reach = applicable(every, placed)
            found: set[tuple[str, int]] = set()
            resources = read.resources(placed)
            kinds = read.resource_types()
            for index, rule in enumerate(every):
                if isinstance(rule, AllowedUsersRule):
                    for id in reach[index]:
                        resource = resources.get(id)
                        kind = None if resource is None else kinds.get(resource.resource_type_id)
                        if resource is None or kind is None:
                            continue
                        if allowed_users_refusal(rule, kind.field_defs, resource.fields, user, groups):
                            found.add((id, index))
                elif isinstance(rule, PluginRule) and reach[index]:
                    check = (read, s, user, tuple(groups), str(booking_type.id), index, reach[index])
                    found.update((id, index) for id in plugin_refusals(self._ctx, rule, *check))
            order = {id: position for position, id in enumerate(placed)}
            refused = [
                RefusedResource(
                    resource_id=uuid.UUID(id),
                    rule_index=index,
                    reject=every[index].on_violation is OnViolation.REJECT,
                    overridable=True,
                )
                for id, index in sorted(found, key=lambda item: (order[item[0]], item[1]))
            ]
            return AllowedResourcesOut(refused=refused)


def plugin_refusals(
    ctx: Context,
    rule: PluginRule,
    read: SessionRead,
    s: OSSession,
    user: str,
    groups: tuple[str, ...],
    booking_type_id: str,
    index: int,
    covered: frozenset[str],
) -> set[str]:
    """The covered resources a plugin rule would refuse the user, by its kind's `refused_resources` (M10 spec
    §3.8): none when the kind is gone, has no such answer, refuses the stored params, or fails (logged; the
    booking check still applies the rule). The allowed-resources read and the free-time search both ask it."""
    kind = ctx.plugins.rule_kinds.get(rule.name)
    if kind is None or kind.refused_resources is None:
        return set()
    try:
        params = kind.params.model_validate(rule.params)
        workspace = get_or_404(s, Workspace, uuid.UUID(read.workspace_id))
        when = (ctx.now(), workspace.time_zone)
        check = RefusalCheck(read, s, user, groups, booking_type_id, params, index, covered, *when)
        answer = kind.refused_resources(check)
    except Exception:  # a plugin's failure leaves the read as the core rules answer it
        _log.exception("the rule kind %s failed to answer refused_resources", rule.name)
        return set()
    return {str(id) for id in answer} & covered
