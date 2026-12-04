"""The notes plugin's permission and action (M4 spec §5): the permission `notes.add`, which the member, planner,
approver and admin presets include (and owner, which includes every permission), and the action `notes.add`, asked when
a note is added: the user holds the permission and may see the booking."""

from dataclasses import replace

from open_scheduler.hooks import AuthCheck
from open_scheduler.permissions import decide
from open_scheduler.plugins import Action, Permission

__all__ = ["ADD", "ADDING", "may_add"]

ADD = Permission("notes.add", presets=("member", "planner", "approver", "admin"))


def may_add(check: AuthCheck) -> bool:
    """`notes.add` held, and `booking.view` as `decide()` answers it on the same check (a core action, which `decide()`
    never answers with this rule)."""
    return "notes.add" in check.permissions and decide(replace(check, action="booking.view"))


ADDING = Action("notes.add", may_add)
