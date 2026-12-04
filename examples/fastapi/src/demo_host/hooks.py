"""The demo's host hooks (spec §4.7, M3 spec §9): one fixed tenant, the user picked at the demo login, and the
ready-made permission model, `decide()`, over the roles the sample data assigns (`seed.py`). Bob and Chris are in the
group `staff`; Dana is new in M3, and only looks.

NOT SECURE: the login is a list to pick from, without a password. It's for trying Open Scheduler on your own machine.
A real host answers these questions from its own login and permissions, and `get_user` from its user directory.
"""

from open_scheduler.hooks import AuthCheck, User
from open_scheduler.permissions import decide
from starlette.requests import Request

__all__ = ["SESSION_KEY", "TENANT_ID", "USERS", "DemoHooks"]

TENANT_ID = "default"
SESSION_KEY = "user"
USERS: dict[str, User] = {
    user.id: user
    for user in (
        User(id="alice", display_name="Alice"),
        User(id="bob", display_name="Bob", groups=("staff",)),
        User(id="chris", display_name="Chris", groups=("staff",)),
        User(id="dana", display_name="Dana"),
    )
}


class DemoHooks:
    def get_tenant_id(self, request: Request) -> str:
        return TENANT_ID

    def get_current_user(self, request: Request) -> User | None:
        user_id = request.session.get(SESSION_KEY)
        return USERS.get(user_id) if isinstance(user_id, str) else None

    def authorize(self, check: AuthCheck) -> bool:
        return decide(check)  # the user's permissions come with the check, from their role assignments

    def get_user(self, tenant_id: str, user_id: str) -> User | None:
        """For calendar feeds, which read as their owner (M4 spec §12.4)."""
        return USERS.get(user_id) if tenant_id == TENANT_ID else None
