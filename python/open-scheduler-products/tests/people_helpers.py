"""Helpers of People's tests (M10 spec §4): a client of the library with the products plugin and a test product that
holds People, hooks that know some accounts and verified emails, roles given by permission, and running due jobs."""

import tempfile
import uuid
from collections.abc import Callable, Collection, Generator, Mapping
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Final

from fastapi.testclient import TestClient
from sqlalchemy import update

from open_scheduler.api import create_app
from open_scheduler.api.routing import STATE_KEY
from open_scheduler.files import LocalFiles
from open_scheduler.hooks import FoundPrincipal, User
from open_scheduler.plugins import CustomFieldType, Product, hookimpl
from open_scheduler.schemas import WorkspaceOut
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import Database
from open_scheduler.storage.models import ResourceType
from open_scheduler_products import plugin
from open_scheduler_products.directory import Basics, ensure_directory
from open_scheduler_products.locations import LOCATION_FIELD

from .helpers import NOW, OWNER, Hooks, call

PEOPLE: Final = "/plugins/products/people"
LOCATIONS: Final = "/plugins/products/locations"
BERLIN: Final = Basics(country="DE", region="BY", time_zone="Europe/Berlin")


class PeopleHooks(Hooks):
    """`Hooks` that know only `known` accounts and answer `verified` emails (lower-cased) with an account."""

    def __init__(self) -> None:
        self.known: set[str] = {OWNER, "hr", "planner", "member", "u-anna", "u-ben", "u-cara"}
        self.verified: dict[str, str] = {}
        self.unverified: dict[str, str] = {}
        self.asked: list[str] = []
        self.language: str | None = None

    def get_user(self, tenant_id: str, user_id: str) -> User | None:
        return User(id=user_id, display_name=user_id.title()) if user_id in self.known else None

    def search_principals(self, tenant_id: str, query: str, kinds: Collection[str], limit: int) -> list[FoundPrincipal]:
        found = [FoundPrincipal("user", id, id.title()) for id in sorted(self.known) if query.lower() in id]
        return found[:limit] if "user" in kinds else []

    def get_groups(self, tenant_id: str, ids: Collection[str]) -> Mapping[str, str]:
        return {}

    def tenant_locale(self, tenant_id: str) -> str | None:
        return self.language

    def verified_member_by_email(self, tenant_id: str, email: str) -> str | None:
        self.asked.append(email)
        return self.verified.get(email.strip().lower())

    def member_has_email(self, tenant_id: str, user_id: str, email: str) -> bool:
        address = email.strip().lower()
        return user_id in (self.verified.get(address), self.unverified.get(address))


def _setup(session: SchedulerSession, workspace: WorkspaceOut, answers: Mapping[str, Any]) -> None:
    ensure_directory(session, BERLIN)


class PeopleTest:
    """A product whose workspace holds People (`uses_people`), made from the planning template."""

    OPEN_SCHEDULER_NAME = "peopletest"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    @hookimpl
    def products(self) -> list[Product]:
        return [
            Product(
                id="peopletest.staff",
                name="peopletest.name",
                description="peopletest.description",
                template="products.planning",
                setup=_setup,
                uses_people=True,
            )
        ]

    @hookimpl
    def field_types(self) -> list[CustomFieldType]:
        """A type of another plugin, whose values are the organization's locations."""
        return [CustomFieldType("peopletest.place", LOCATION_FIELD.check, reads=True)]

    @hookimpl
    def messages(self) -> dict[str, dict[str, str]]:
        return {"en": {"peopletest.name": "Staff", "peopletest.description": "People's product."}}


@dataclass
class Place:
    """The owner's client, the hooks, and the scheduler behind them."""

    client: TestClient
    hooks: PeopleHooks
    scheduler: Scheduler
    roles: dict[tuple[str, ...], str] = field(default_factory=dict[tuple[str, ...], str])

    def as_user(self, user: str) -> dict[str, str]:
        return {"X-User": user}

    def call(
        self,
        method: str,
        path: str,
        body: Any = None,
        *,
        status: int,
        user: str = OWNER,
        tenant: str = "acme",
        **kw: Any,
    ) -> Any:
        headers = {**self.as_user(user), "X-Tenant": tenant}
        return call(self.client, method, path, body, status=status, headers=headers, **kw)

    def grant(self, user: str, *permissions: str, workspace_id: str | None = None) -> None:
        """Give `user` a role holding `permissions`, tenant-wide unless `workspace_id`."""
        role = self.roles.get(permissions)
        if role is None:
            made = self.call(
                "POST", "/roles", {"name": "+".join(permissions), "permissions": list(permissions)}, status=201
            )
            role = self.roles[permissions] = made["id"]
        body = {"role_id": role, "principal": {"kind": "user", "id": user}, "workspace_id": workspace_id}
        self.call("POST", "/role-assignments", body, status=201)

    def session(self, user: str = OWNER) -> Any:
        return self.scheduler.session("acme", User(id=user))

    def directory(self) -> None:
        with self.session() as session:
            ensure_directory(session, BERLIN)
        self.run_jobs()

    def activate(self, product_id: str = "peopletest.staff") -> Any:
        with self.session() as session:
            made = session.products.activate(product_id, {})
        self.run_jobs()
        return made

    def run_jobs(self) -> None:
        self.scheduler.run_due_jobs()

    def drift_fields(self, type_id: str, defs: list[Any]) -> None:
        """Store the type's fields as given, with no check and no event: the drift a database edit or an older
        version might leave, which the API now refuses (People's guard)."""
        with self.session() as session, session.write() as s:
            s.execute(update(ResourceType).where(ResourceType.id == uuid.UUID(type_id)).values(field_defs=defs))

    def person(self, name: str, user: str = OWNER, **fields: Any) -> Any:
        return self.call("POST", PEOPLE, {"name": name, "fields": fields}, status=201, user=user)


@contextmanager
def place_at(
    db: Database,
    when: datetime = NOW,
    clock: Callable[[], datetime] | None = None,
    *,
    hooks: PeopleHooks | None = None,
    secret_key: bytes | None = None,
) -> Generator[Place]:
    hooks = hooks or PeopleHooks()
    with tempfile.TemporaryDirectory() as directory:
        app = create_app(
            db,
            hooks,
            plugins=[plugin, PeopleTest()],
            load_entry_points=False,
            run_jobs=False,
            clock=clock or (lambda: when),
            files=LocalFiles(directory),
            secret_key=secret_key,
        )
        with TestClient(app, headers={"X-User": OWNER}) as client:
            scheduler: Scheduler = getattr(app.state, STATE_KEY)
            yield Place(client, hooks, scheduler)
