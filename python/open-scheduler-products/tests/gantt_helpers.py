"""Helpers of Gantt plans' tests (M12 spec §4.1, §5.2): People's world with the product activated, people with accounts
in it, and plans made through its routes."""

import uuid
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any, Final

from fastapi import Request

from open_scheduler.hooks import User
from open_scheduler.schemas import LivePluginOp
from open_scheduler.storage import Base
from open_scheduler_products.models import (
    GanttChangeRow,
    GanttLinkRow,
    GanttMemberRow,
    GanttPeriodRow,
    GanttPlanRow,
    GanttTaskRow,
    GanttTemplateRow,
    GanttViewRow,
)

from .helpers import OWNER
from .people_helpers import PEOPLE, PeopleHooks, Place

GANTT: Final = "products.gantt"
API: Final = "/plugins/products/gantt"
PLANS: Final = f"{API}/plans"
BASICS: Final = {"time_zone": "Europe/Berlin"}
NOWHERE: Final = "00000000-0000-7000-8000-000000000000"
OF_A_PLAN: Final[tuple[type[Base], ...]] = (
    GanttTaskRow,
    GanttLinkRow,
    GanttMemberRow,
    GanttPeriodRow,
    GanttViewRow,
    GanttChangeRow,
)
TABLES: Final[tuple[type[Base], ...]] = (GanttPlanRow, *OF_A_PLAN, GanttTemplateRow)


class GanttHooks(PeopleHooks):
    """`PeopleHooks` with groups, and accounts that are switched off: the host gives no user for those, as the app."""

    def __init__(self) -> None:
        super().__init__()
        self.groups: dict[str, tuple[str, ...]] = {}
        self.disabled: set[str] = set()

    def get_user(self, tenant_id: str, user_id: str) -> User | None:
        return None if user_id in self.disabled else super().get_user(tenant_id, user_id)

    def get_current_user(self, request: Request) -> User | None:
        found = super().get_current_user(request)
        if found is None or found.id in self.disabled:
            return None
        return User(id=found.id, display_name=found.display_name, groups=self.groups.get(found.id, ()))


@dataclass
class Gantt:
    """An organization with Gantt plans: its workspace and the product's roles. `pia` makes plans (Planner), `max` and
    `mia` are members as everyone is, all three with a person in People; the owner is the tenant admin."""

    place: Place
    workspace: str
    roles: dict[str, str]

    def call(self, method: str, path: str, body: Any = None, *, status: int, **kw: Any) -> Any:
        return self.place.call(method, path, body, status=status, **kw)

    def give(self, role: str, kind: str, id: str | None = None) -> None:
        principal = {"kind": kind} | ({"id": id} if id is not None else {})
        body = {"role_id": self.roles[role], "principal": principal, "workspace_id": self.workspace}
        self.call("POST", "/role-assignments", body, status=201)

    def close_to_everyone(self, *members: str) -> None:
        """Takes the member role from everyone, and gives it to `members` by name."""
        params = {"workspace_id": self.workspace, "limit": 200}
        for held in self.call("GET", "/role-assignments", status=200, params=params)["items"]:
            if held["principal"]["kind"] == "everyone":
                self.call("DELETE", f"/role-assignments/{held['id']}", status=204)
        for user in members:
            self.give("member", "user", user)

    def person(self, name: str, account: str | None = None, **fields: Any) -> str:
        """A person in People, linked to `account` if given; their id."""
        made = self.call("POST", PEOPLE, {"name": name, "fields": fields}, status=201)
        if account is not None:
            self.place.hooks.known.add(account)
            self.call("POST", f"{PEOPLE}/{made['id']}/link", {"user_id": account}, status=200)
        return str(made["id"])

    def plan(self, name: str = "Website", *, user: str = "pia", **more: Any) -> Any:
        return self.call("POST", PLANS, {"name": name, **more}, status=201, user=user)

    def seat(self, plan: str, user: str, role: str, *, by: str = "pia", status: int = 200) -> Any:
        return self.call("PUT", f"{PLANS}/{plan}/members/{user}", {"role": role}, status=status, user=by)

    def seats(self, plan: str, *, by: str = OWNER) -> dict[str, str]:
        found = self.call("GET", f"{PLANS}/{plan}/members", status=200, user=by)
        return {m["user_id"]: m["role"] for m in found["items"]}

    def names(self, user: str, **params: Any) -> list[str]:
        return [p["name"] for p in self.call("GET", PLANS, status=200, user=user, params=params)["items"]]


def activate_gantt(place: Place, answers: dict[str, Any] | None = None, *, people: Iterable[str] = ()) -> Gantt:
    """Gantt plans activated as the owner, People set up first (Berlin, English); `people` get a person and an
    account each, beside `pia`, `max` and `mia`."""
    place.directory()
    with place.session() as session:
        made = session.products.activate(GANTT, answers or {}, parameters=BASICS)
    gantt = Gantt(place, str(made.workspace.id), {key: str(id) for key, id in made.roles.items()})
    for account in ("pia", "max", "mia", *people):
        gantt.person(account.title(), account)
    gantt.give("planner", "user", "pia")
    place.run_jobs()
    return gantt


def heard(gantt: Gantt, user: str) -> list[dict[str, Any]]:
    """The data of the plans' events that the user's stream of the product sends, the oldest first."""
    with gantt.place.session(user) as session:
        sent = session.live.changes(session.live.open(uuid.UUID(gantt.workspace)), 0).items
    found = [op for _, ops in sent if not isinstance(ops, str) for op in ops if isinstance(op, LivePluginOp)]
    return [op.data for op in found if op.type == "products.gantt_plan_changed"]
