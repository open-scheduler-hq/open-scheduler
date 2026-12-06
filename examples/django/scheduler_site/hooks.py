"""Open Scheduler's host hooks for Django (M6 spec §5; part C plan, decision 4): Django's login signs people in to the
API too, Django's users are the people Open Scheduler names, and Django superusers are the tenant's owners.

The API calls these hooks in threads of its own, outside Django's request handling, so each one that reads the
database closes stale connections before and after, as Django does around a request (`close_old_connections`).
"""

from collections.abc import Collection, Generator, Mapping
from contextlib import contextmanager
from functools import cache
from importlib import import_module
from typing import TYPE_CHECKING, Final, cast

from django.conf import settings
from django.contrib.auth import get_user, get_user_model
from django.contrib.sessions.backends.base import SessionBase
from django.db import close_old_connections
from django.http import HttpRequest
from open_scheduler.hooks import AuthCheck, User
from open_scheduler.identity import RoleMap
from starlette.requests import Request

if TYPE_CHECKING:
    from django.contrib.auth.models import AbstractUser
    from django.db.models import QuerySet
    from open_scheduler.service import Scheduler

__all__ = ["ROLE_MAP", "SUPERUSERS", "TENANT_ID", "DjangoHooks"]

TENANT_ID: Final = "default"  # one fixed tenant: the whole Django site
SUPERUSERS: Final = "django:superusers"
"""The group the hooks put Django superusers in. A Django group of that name is dropped, so nobody gets the owner's
role by being put in a group."""
ROLE_MAP: Final = {SUPERUSERS: "owner", "*": "member"}  # `*`: every signed-in user


class DjangoHooks:
    def __init__(self) -> None:
        self.roles = RoleMap(ROLE_MAP)

    def get_tenant_id(self, request: Request) -> str:
        return TENANT_ID

    def get_current_user(self, request: Request) -> User | None:
        """The user of Django's session cookie, as Django's own request handling finds them: `get_user` checks that
        the session's password hash still matches (a changed password signs the session out) and that the user is
        still active."""
        key = request.cookies.get(settings.SESSION_COOKIE_NAME)
        if not key:
            return None
        django_request = HttpRequest()
        django_request.COOKIES = dict(request.cookies)
        django_request.session = _session_store()(key)
        with _connections():
            user = get_user(django_request)
            return _as_user(cast("AbstractUser", user)) if user.is_authenticated else None

    def authorize(self, check: AuthCheck) -> bool:
        return self.roles.decide(check)

    def bind_scheduler(self, scheduler: "Scheduler") -> None:
        self.roles.bind_scheduler(scheduler)

    def get_user(self, tenant_id: str, user_id: str) -> User | None:
        """An active user by username, with their groups: a calendar feed reads as its owner through it."""
        return self.get_users(tenant_id, [user_id]).get(user_id)

    def get_users(self, tenant_id: str, user_ids: Collection[str]) -> Mapping[str, User]:
        """The active users among `user_ids`, by username, in two queries however many there are."""
        if tenant_id != TENANT_ID or not user_ids:
            return {}
        with _connections():
            return {user.get_username(): _as_user(user) for user in _active_users(user_ids)}


def _active_users(usernames: Collection[str]) -> "QuerySet[AbstractUser]":
    model = get_user_model()
    found = model._default_manager.filter(**{f"{model.USERNAME_FIELD}__in": list(usernames)}, is_active=True)
    return found.prefetch_related("groups")


def _as_user(user: "AbstractUser") -> User:
    username = user.get_username()
    groups = sorted(group.name for group in user.groups.all() if group.name != SUPERUSERS)
    if user.is_superuser:
        groups.append(SUPERUSERS)
    return User(id=username, display_name=user.get_full_name() or username, groups=tuple(groups))


@contextmanager
def _connections() -> Generator[None]:
    close_old_connections()
    try:
        yield
    finally:
        close_old_connections()


@cache
def _session_store() -> type[SessionBase]:
    """The session engine's store, with a key that stays: when the session's hash was made with an old secret key
    (`SECRET_KEY_FALLBACKS`), `get_user` gives the session a new key, but a hook can't send the browser the new
    cookie. The next page Django serves renews it instead."""
    store = cast(type[SessionBase], import_module(settings.SESSION_ENGINE).SessionStore)

    class KeptKey(store):
        __qualname__ = store.__qualname__  # Django salts the session's data with the store's name

        def cycle_key(self) -> None:
            pass

    return KeptKey
