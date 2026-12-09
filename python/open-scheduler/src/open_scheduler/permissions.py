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

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import TYPE_CHECKING

from .hooks import ACTIONS, AuthCheck
from .schemas import ApprovalSubstituteShared, QuotaSubject, ResourceOut, RoleAssignmentOut, RoleOut

if TYPE_CHECKING:
    from .plugins.declarations import Permission

__all__ = ["CORE_MODEL", "PERMISSIONS", "PRESETS", "PRESET_NAMES", "RoleModel", "decide"]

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


def _holds(check: AuthCheck, permissions: Iterable[str]) -> bool:
    return check.permissions.issuperset(permissions)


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
    - `quota.view_private`: the subject is the user, or `workspace.view` and `booking.view_private`.
    - `quota.view_balance`: `workspace.view`, and the subject is the user, or `workspace.admin`, or
      `booking.view_private` (M8 spec §4.5).
    - `resource.view_private`: `tenant.admin` (tenant-wide), or the resource is the user.
    - `substitute.manage`, on an approval substitute row (M8 spec §3.3): the user's own row; another's with
      `workspace.view`, `workspace.admin` and `booking.approve` in its workspace, or `tenant.admin` for a tenant-wide
      one, so one gives only what one holds.

    A booking check without facts counts as someone else's private booking that the user is involved in: approving
    it needs `booking.self_approve`, and viewing it `booking.view_private`.

    A plugin's action, one that isn't in `hooks.ACTIONS`, is answered by the plugin's rule, which the service puts on
    the check (`plugin_rule`, M4 spec §5.3); without one, it's refused. A core action is never answered by a rule.
    """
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
        if isinstance(target, QuotaSubject) and target.user_id is not None and target.user_id == check.user.id:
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
