"""Open Scheduler's host hooks for Flask (M6 spec §6; part C plan, decision 5): the app's own session signs people in
to the API too, the example's `users` table is the people Open Scheduler names, and its admins are the tenant's owners.
"""

import hmac
from collections.abc import Collection, Mapping
from typing import TYPE_CHECKING, Any, Final, cast

import flask
from open_scheduler.hooks import AuthCheck, User
from open_scheduler.identity import RoleMap
from sqlalchemy import Engine, Row
from starlette.requests import Request

from scheduler_app.users import active_users, session_auth

if TYPE_CHECKING:
    from open_scheduler.service import Scheduler

__all__ = ["ADMINS", "ROLE_MAP", "TENANT_ID", "FlaskHooks", "as_user", "signed_in"]

TENANT_ID: Final = "default"  # one fixed tenant: the whole app
ADMINS: Final = "flask:admins"  # the group the hooks put the example's admins in
ROLE_MAP: Final = {ADMINS: "owner", "*": "member"}  # `*`: every signed-in user


def signed_in(app: flask.Flask, engine: Engine, session: Mapping[str, Any]) -> Row[Any] | None:
    """The active user a session names, while their password is the one the session was made with."""
    username, auth = session.get("user"), session.get("auth")
    if not isinstance(username, str) or not isinstance(auth, str):
        return None
    found = active_users(engine, [username])
    if not found:
        return None
    config = cast(Mapping[str, object], app.config)
    fallbacks = cast(list[str | bytes], config.get("SECRET_KEY_FALLBACKS") or [])  # Flask 3.1: the old keys
    keys: list[str | bytes | None] = [app.secret_key, *fallbacks]  # a session outlives a new secret key
    if any(key and hmac.compare_digest(auth, session_auth(key, found[0].password_hash)) for key in keys):
        return found[0]
    return None


def as_user(row: Row[Any]) -> User:
    return User(id=row.username, display_name=row.full_name or row.username, groups=(ADMINS,) if row.is_admin else ())


class FlaskHooks:
    def __init__(self, app: flask.Flask, engine: Engine) -> None:
        self.app = app
        self.engine = engine
        self.roles = RoleMap(ROLE_MAP)

    def get_tenant_id(self, request: Request) -> str:
        return TENANT_ID

    def get_current_user(self, request: Request) -> User | None:
        """The user of Flask's session cookie: opened with the app's own session interface (its key, salt and
        lifetime), outside a request of Flask's, from the request's `Cookie` header alone."""
        cookie = request.headers.get("cookie")
        if not cookie:
            return None
        session = self.app.session_interface.open_session(self.app, flask.Request({"HTTP_COOKIE": cookie}))
        row = signed_in(self.app, self.engine, session) if session is not None else None
        return as_user(row) if row is not None else None

    def authorize(self, check: AuthCheck) -> bool:
        return self.roles.decide(check)

    def bind_scheduler(self, scheduler: "Scheduler") -> None:
        self.roles.bind_scheduler(scheduler)

    def get_user(self, tenant_id: str, user_id: str) -> User | None:
        """An active user, with their groups: a calendar feed reads as its owner through it."""
        return self.get_users(tenant_id, [user_id]).get(user_id)

    def get_users(self, tenant_id: str, user_ids: Collection[str]) -> Mapping[str, User]:
        if tenant_id != TENANT_ID:
            return {}
        return {row.username: as_user(row) for row in active_users(self.engine, user_ids)}
