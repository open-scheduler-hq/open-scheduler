"""The permission model (M3 spec §3.2–§3.3): the permissions a role can hold, the preset roles, and `decide()`, which
answers the service's checks from the permissions role assignments give the user. Active plugins add permissions and
actions (M4 spec §5): `RoleModel` is the core's model with the plugins' permissions, and `decide()` answers a plugin's
action with the plugin's rule.

A host that uses the model returns `decide(check)` from its `authorize` hook, or combines it with rules of its own:

    def authorize(self, check: AuthCheck) -> bool:
        if check.action == "booking.create" and is_frozen(check.target):
            return False
        return decide(check)
"""

import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING, Final

from .hooks import ACTIONS, WIDENABLE, AuthCheck, Write
from .schemas import (
    ApprovalSubstituteShared,
    BookingTypeOut,
    QuotaOut,
    QuotaSubject,
    ResourceOut,
    RoleAssignmentOut,
    RoleOut,
)

if TYPE_CHECKING:
    from .plugins.declarations import Permission

__all__ = [
    "BOOKING_TYPE_SCOPED_KEYS",
    "CORE_MODEL",
    "KIND_SCOPE",
    "PERMISSIONS",
    "PRESETS",
    "PRESET_NAMES",
    "QUOTA_SCOPED_KEYS",
    "RoleModel",
    "decide",
    "is_kind_scoped",
    "known_permission",
    "scoped_kinds",
]

PERMISSIONS: tuple[str, ...] = (
    "tenant.admin",
    "workspace.view",
    "workspace.admin",
    "booking.book_own",
    "booking.book_any",
    "booking.approve",
    "booking.self_approve",
    "booking.view_private",
    "booking.override_rules",
    "booking.handover",
)

_MEMBER = ("workspace.view", "booking.book_own")
# The workspace actions that, like booking, need `workspace.view` and a booking permission.
_WORKSPACE_BOOKING = frozenset({"workspace.book", "workspace.book_others", "workspace.approve", "workspace.override"})

# The preset roles, in this order, with their permissions in `PERMISSIONS`' order. No preset short of `owner` sees
# private data (part B): a tenant gives that through a role of its own.
PRESETS: dict[str, tuple[str, ...]] = {
    "viewer": ("workspace.view",),
    "member": _MEMBER,
    "planner": (*_MEMBER, "booking.book_any"),
    "approver": (*_MEMBER, "booking.approve", "booking.handover"),
    "admin": tuple(p for p in PERMISSIONS if p not in ("tenant.admin", "booking.view_private")),
    "owner": PERMISSIONS,
}

PRESET_NAMES: dict[str, str] = {
    "viewer": "Viewer",
    "member": "Member",
    "planner": "Planner",
    "approver": "Approver",
    "admin": "Admin",
    "owner": "Owner",
}


@dataclass(frozen=True)
class RoleModel:
    """The permissions roles can hold (M4 spec §5.1): the core's, then the active plugins', by plugin name, each
    plugin's in the order it declares them; the presets with their permissions, each preset's core ones and then the
    plugins' that name it (`owner` holds every permission); and the plugin of each plugin permission."""

    permissions: tuple[str, ...]
    presets: Mapping[str, tuple[str, ...]]
    plugin_of: Mapping[str, str]

    @classmethod
    def with_plugins(cls, declared: Iterable[tuple[str, "Permission"]]) -> "RoleModel":
        """The core's model with the plugins' permissions, as `(plugin, declaration)` pairs whose names and presets
        the plugin registry checked."""
        ordered = sorted(declared, key=lambda pair: pair[0])  # by plugin name, each plugin's in its order
        permissions = (*PERMISSIONS, *(permission.name for _, permission in ordered))
        presets = {
            preset: permissions
            if preset == "owner"
            else (*core, *(permission.name for _, permission in ordered if preset in permission.presets))
            for preset, core in PRESETS.items()
        }
        return cls(permissions, presets, {permission.name: plugin for plugin, permission in ordered})


CORE_MODEL = RoleModel(PERMISSIONS, PRESETS, {})
"""The model without plugins."""

_BOOKING_WRITES = frozenset({"booking.create", "booking.update", "booking.delete", "booking.cancel"})


KIND_SCOPE: Final = "booking_type.manage:"
_KIND: Final = re.compile(r"[a-z][a-z0-9_-]{0,39}")
BOOKING_TYPE_SCOPED_KEYS: Final = frozenset(
    {"name", "color", "category", "archived", "default_amount", "tentative", "field_defs"}
)
"""What a kind-scoped manager may change of a booking type of their kind, or set on a copy of its prototype."""
QUOTA_SCOPED_KEYS: Final = frozenset({"allowance"})
"""What a kind-scoped manager may change of a quota that counts only types of their kind."""
_QUOTA_COPY_KEYS: Final = frozenset({"booking_type_id", "allowance"})


def is_kind_scoped(name: str) -> bool:
    """Whether `name` is a kind-scoped permission, `booking_type.manage:<kind>` (M10 spec §3.6)."""
    return name.startswith(KIND_SCOPE) and _KIND.fullmatch(name.removeprefix(KIND_SCOPE)) is not None


def known_permission(model: "RoleModel", name: str) -> bool:
    """Whether a role may hold `name`: one of the model's permissions, the core's or an active plugin's (M4 spec §5.1),
    or a kind-scoped one, `booking_type.manage:<kind>` (M10 spec §3.6)."""
    return name in model.permissions or is_kind_scoped(name)


def scoped_kinds(held: Iterable[str]) -> frozenset[str]:
    """The kinds whose booking types `held` lets the user manage."""
    return frozenset(name.removeprefix(KIND_SCOPE) for name in held if is_kind_scoped(name))


def _holds(check: AuthCheck, permissions: Iterable[str]) -> bool:
    """Every permission held; a kind-scoped one also by `workspace.admin`, which allows all it allows (M10 spec
    §3.6)."""
    held = check.permissions
    return all(p in held or (is_kind_scoped(p) and "workspace.admin" in held) for p in permissions)


def _one_kind(types: Sequence[BookingTypeOut], kinds: frozenset[str], *, prototypes: bool) -> bool:
    """`types` are non-empty, all of one kind the user manages, and all prototypes or none (`prototypes`)."""
    return (
        bool(types)
        and len({t.kind for t in types}) == 1
        and all(t.kind in kinds and t.prototype is prototypes for t in types)
    )


def _kind_scoped(check: AuthCheck) -> bool:
    """`booking_type.write` or `quota.write` for a holder of `booking_type.manage:<kind>` (M10 spec §3.6)."""
    target, kinds = check.target, scoped_kinds(check.permissions)
    if not kinds or not isinstance(target, Write):
        return False
    record = target.record
    if check.action == "booking_type.write":
        if not isinstance(record, BookingTypeOut) or record.kind not in kinds:
            return False
        if target.op == "update":
            return not record.prototype and target.changes <= BOOKING_TYPE_SCOPED_KEYS
        return target.op == "copy" and record.prototype and target.changes <= BOOKING_TYPE_SCOPED_KEYS
    if not isinstance(record, QuotaOut) or target.quota is not None:
        return False  # grants and allowance rows, and creates: workspace admins only
    if not _one_kind(target.counted, kinds, prototypes=False):
        return False
    if target.op == "update":
        return not record.prototype and target.changes <= QUOTA_SCOPED_KEYS
    return (
        target.op == "copy"
        and record.prototype
        and _one_kind(target.source_counted, kinds, prototypes=True)
        and {t.kind for t in target.source_counted} == {t.kind for t in target.counted}
        and target.changes <= _QUOTA_COPY_KEYS
    )


def decide(check: AuthCheck) -> bool:
    """Whether the model allows the check (M3 spec §3.3), from the check alone. Anything it doesn't know is refused.

    - `tenant.admin`, `workspace.view`, `workspace.admin`: the permission of that name; `tenant.admin` only
      tenant-wide (`workspace_id` None).
    - `workspace.book`: `workspace.view`, and `booking.book_own` or `booking.book_any`.
    - `workspace.book_others`, `.approve`, `.override`, what a UI may offer in the workspace (M5 spec §3.2):
      `workspace.view`, and `booking.book_any`; `booking.approve`, `booking.self_approve`, `workspace.admin`, or the
      facts' `stage_approver` (M8 spec §3.2); `booking.override_rules`.
    - `booking.create`, `.update`, `.delete`, `.cancel`: `workspace.view`, and `booking.book_any`, or
      `booking.book_own` and the booking is their own.
    - `booking.approve`: `workspace.view`, and `booking.self_approve` for a booking they're involved in; for one
      they aren't, the facts' `stage_approver`, or the stage's permission (`stage_permission`) held, or
      `workspace.admin` held while the facts allow escalation (M8 spec §3.1, §3.2).
    - `booking.override`: `workspace.view` and `booking.override_rules`.
    - `booking.handover` (M8 spec §5.1): `workspace.view`, and `booking.handover`, or the type lets the person check
      out their own bookings (the facts' `handover_self`) and the booking is their own.
    - `role.write`: `tenant.admin`, and every permission of the role (asked with the role as stored and as it
      would be saved, so nobody adds or removes a permission they don't hold).
    - `role.assign`: `workspace.admin` in the assignment's workspace, or `tenant.admin` for a tenant-wide one, and
      every permission of the role there.
    - `booking.view`: `workspace.view`, and the booking isn't private, or they're involved, or
      `booking.view_private` (M3 part B).
    - `booking.view_private`: `workspace.view`, and they're involved or `booking.view_private`.
    - `workspace.view_private`: `workspace.view` and `booking.view_private`.
    - `quota.view_private`: the subject is the user, or `workspace.view` and `booking.view_private`. A group's members
      don't see their group's (M8 spec §14.9): in a small group, the total less one's own tells a colleague's.
    - `quota.view_balance`: `workspace.view`, and the subject is the user or one of their groups, or `workspace.admin`,
      or `booking.view_private` (M8 spec §4.5).
    - `resource.view_private`: `tenant.admin` (tenant-wide), or the resource is the user.
    - `resource.write`, `resource_type.write`, `calendar.write`, `file.write` (M10 spec §3.1): `tenant.admin`,
      tenant-wide.
    - `node.write`, `booking_type.write`, `quota.write`: `workspace.admin` in the check's workspace.
    - `booking_type.write` and `quota.write` also for a holder of `booking_type.manage:<kind>` there (M10 spec §3.6):
      an update of a booking type of the kind, or a copy of its prototype, that changes only
      `BOOKING_TYPE_SCOPED_KEYS`; an update of the allowance of a quota counting only non-prototype types of the
      kind; a copy of a prototype quota onto one such type. `workspace.admin` holds every kind-scoped permission.
    - `principals.search`: `tenant.admin` tenant-wide, or `workspace.admin` in the check's workspace.
    - `substitute.manage`, on an approval substitute row (M8 spec §3.3): the user's own row; another's with
      `workspace.view`, `workspace.admin` and `booking.approve` in its workspace, or `tenant.admin` for a tenant-wide
      one, so one gives only what one holds.

    A booking check without facts counts as someone else's private booking that the user is involved in: approving
    it needs `booking.self_approve`, and viewing it `booking.view_private`.

    A plugin's action, one that isn't in `hooks.ACTIONS`, is answered by the plugin's rule, which the service puts on
    the check (`plugin_rule`, M4 spec §5.3); without one, it's refused. A core action is never answered by a rule.

    An action in `hooks.WIDENABLE` that the rule above refuses is asked of the active plugins through `check.widen`
    (M10 spec §3.2): one that answers `True` allows it. Nothing is ever narrowed, and no other action is widened.
    """
    if _core(check):
        return True
    return check.widen is not None and check.action in WIDENABLE and check.widen(check) is True


def _core(check: AuthCheck) -> bool:
    """`decide()`'s own rule, before any plugin widens it."""
    if check.plugin_rule is not None and check.action not in ACTIONS:
        return bool(check.plugin_rule(check))
    action = check.action
    held = check.permissions
    if action == "tenant.admin":
        return check.workspace_id is None and "tenant.admin" in held
    if action in ("workspace.view", "workspace.admin"):
        return action in held
    if action == "role.write":
        target = check.target
        return (
            isinstance(target, RoleOut)
            and check.workspace_id is None
            and "tenant.admin" in held
            and _holds(check, target.permissions)
        )
    if action == "role.assign":
        target = check.target
        if not isinstance(target, RoleAssignmentOut) or target.workspace_id != check.workspace_id:
            return False
        admin = "tenant.admin" if target.workspace_id is None else "workspace.admin"
        return admin in held and _holds(check, target.role.permissions)
    if action == "substitute.manage":
        target = check.target
        if not isinstance(target, ApprovalSubstituteShared) or target.workspace_id != check.workspace_id:
            return False
        if target.user_id == check.user.id:
            return True
        if target.workspace_id is None:
            return "tenant.admin" in held
        return {"workspace.view", "workspace.admin", "booking.approve"} <= held
    if action in ("resource.write", "resource_type.write", "calendar.write", "file.write"):
        return check.workspace_id is None and "tenant.admin" in held
    if action in ("booking_type.write", "quota.write"):
        return check.workspace_id is not None and ("workspace.admin" in held or _kind_scoped(check))
    if action == "node.write":
        return check.workspace_id is not None and "workspace.admin" in held
    if action == "principals.search":
        return "tenant.admin" in held if check.workspace_id is None else "workspace.admin" in held
    if action == "resource.view_private":
        target = check.target
        if isinstance(target, ResourceOut) and target.user_id is not None and target.user_id == check.user.id:
            return True
        return check.workspace_id is None and "tenant.admin" in held
    if action == "quota.view_private":
        target = check.target
        if isinstance(target, QuotaSubject) and target.user_id is not None and target.user_id == check.user.id:
            return True
        return "workspace.view" in held and "booking.view_private" in held
    if action == "quota.view_balance":
        target = check.target
        if "workspace.view" not in held:
            return False
        if isinstance(target, QuotaSubject):
            if target.user_id is not None and target.user_id == check.user.id:
                return True
            if target.group_id is not None and target.group_id in check.user.groups:
                return True
        return "workspace.admin" in held or "booking.view_private" in held
    if action == "workspace.view_private":
        return "workspace.view" in held and "booking.view_private" in held
    if action not in _WORKSPACE_BOOKING and not action.startswith("booking."):
        return False
    if "workspace.view" not in held:
        return False
    facts = check.booking
    own = facts is not None and facts.own
    involved = facts is None or facts.involved
    if action == "workspace.book":
        return "booking.book_own" in held or "booking.book_any" in held
    if action == "workspace.book_others":
        return "booking.book_any" in held
    if action == "workspace.approve":
        if facts is not None and facts.stage_approver:
            return True
        return "booking.approve" in held or "booking.self_approve" in held or "workspace.admin" in held
    if action == "workspace.override":
        return "booking.override_rules" in held
    if action in _BOOKING_WRITES:
        return "booking.book_any" in held or ("booking.book_own" in held and own)
    if action == "booking.approve":
        if involved:
            return "booking.self_approve" in held
        assert facts is not None  # `involved` is True without facts
        stage_held = facts.stage_permission is not None and facts.stage_permission in held
        return facts.stage_approver or stage_held or (facts.escalation and "workspace.admin" in held)
    if action == "booking.override":
        return "booking.override_rules" in held
    if action == "booking.handover":
        return "booking.handover" in held or (facts is not None and facts.handover_self and own)
    if action in ("booking.view", "booking.view_private"):
        if facts is None:
            return "booking.view_private" in held
        if action == "booking.view" and not facts.private:
            return True
        return facts.involved or "booking.view_private" in held
    return False
