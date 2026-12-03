"""The permission model (M3 spec §3.2–§3.3): the permissions a role can hold, the preset roles, and `decide()`, which
answers the service's checks from the permissions role assignments give the user.

A host that uses the model returns `decide(check)` from its `authorize` hook, or combines it with rules of its own:

    def authorize(self, check: AuthCheck) -> bool:
        if check.action == "booking.create" and is_frozen(check.target):
            return False
        return decide(check)
"""

from collections.abc import Iterable

from .hooks import AuthCheck
from .schemas import QuotaSubject, ResourceOut, RoleAssignmentOut, RoleOut

__all__ = ["PERMISSIONS", "PRESETS", "PRESET_NAMES", "decide"]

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
)

_MEMBER = ("workspace.view", "booking.book_own")

# The preset roles, in this order, with their permissions in `PERMISSIONS`' order. No preset short of `owner` sees
# private data (part B): a tenant gives that through a role of its own.
PRESETS: dict[str, tuple[str, ...]] = {
    "viewer": ("workspace.view",),
    "member": _MEMBER,
    "planner": (*_MEMBER, "booking.book_any"),
    "approver": (*_MEMBER, "booking.approve"),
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

_BOOKING_WRITES = frozenset({"booking.create", "booking.update", "booking.delete", "booking.cancel"})


def _holds(check: AuthCheck, permissions: Iterable[str]) -> bool:
    return check.permissions.issuperset(permissions)


def decide(check: AuthCheck) -> bool:
    """Whether the model allows the check (M3 spec §3.3), from the check alone. Anything it doesn't know is refused.

    - `tenant.admin`, `workspace.view`, `workspace.admin`: the permission of that name; `tenant.admin` only
      tenant-wide (`workspace_id` None).
    - `workspace.book`: `workspace.view`, and `booking.book_own` or `booking.book_any`.
    - `booking.create`, `.update`, `.delete`, `.cancel`: `workspace.view`, and `booking.book_any`, or
      `booking.book_own` and the booking is their own.
    - `booking.approve`: `workspace.view`, and `booking.approve` for a booking they aren't involved in, or
      `booking.self_approve` for one they are.
    - `booking.override`: `workspace.view` and `booking.override_rules`.
    - `role.write`: `tenant.admin`, and every permission of the role (asked with the role as stored and as it
      would be saved, so nobody adds or removes a permission they don't hold).
    - `role.assign`: `workspace.admin` in the assignment's workspace, or `tenant.admin` for a tenant-wide one, and
      every permission of the role there.
    - `booking.view`: `workspace.view`, and the booking isn't private, or they're involved, or
      `booking.view_private` (M3 part B).
    - `booking.view_private`: `workspace.view`, and they're involved or `booking.view_private`.
    - `workspace.view_private`: `workspace.view` and `booking.view_private`.
    - `quota.view_private`: the subject is the user, or `workspace.view` and `booking.view_private`.
    - `resource.view_private`: `tenant.admin` (tenant-wide), or the resource is the user.

    A booking check without facts counts as someone else's private booking that the user is involved in: approving
    it needs `booking.self_approve`, and viewing it `booking.view_private`.
    """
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
    if action == "workspace.view_private":
        return "workspace.view" in held and "booking.view_private" in held
    if action != "workspace.book" and not action.startswith("booking."):
        return False
    if "workspace.view" not in held:
        return False
    facts = check.booking
    own = facts is not None and facts.own
    involved = facts is None or facts.involved
    if action == "workspace.book":
        return "booking.book_own" in held or "booking.book_any" in held
    if action in _BOOKING_WRITES:
        return "booking.book_any" in held or ("booking.book_own" in held and own)
    if action == "booking.approve":
        return "booking.self_approve" in held if involved else "booking.approve" in held
    if action == "booking.override":
        return "booking.override_rules" in held
    if action in ("booking.view", "booking.view_private"):
        if facts is None:
            return "booking.view_private" in held
        if action == "booking.view" and not facts.private:
            return True
        return facts.involved or "booking.view_private" in held
    return False
