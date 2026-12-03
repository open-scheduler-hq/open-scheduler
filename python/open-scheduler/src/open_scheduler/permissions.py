"""The permission model (M3 spec §3.2): the permissions a role can hold, and the preset roles."""

__all__ = ["PERMISSIONS", "PRESETS", "PRESET_NAMES"]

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
