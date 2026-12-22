"""Helpers of Planning's tests (M10 spec §7): People's world with Resource planning activated, accounts holding its
roles, and people, open roles and projects made through its routes."""

from dataclasses import dataclass
from typing import Any, Final

from open_scheduler.hooks import User
from open_scheduler.plugins import queue

from .helpers import OWNER
from .people_helpers import LOCATIONS, PEOPLE, Place

PLANNING: Final = "products.planning"
API: Final = "/plugins/products/planning"
BASICS: Final = {"time_zone": "Europe/Berlin"}
ANSWERS: Final = {"teams": ["Engineering", "Sales"]}


@dataclass
class Plan:
    """An organization with Resource planning: its workspace, the product's roles, and its types. `pia` plans
    (Planner), `max` and `mia` are its team members, the owner is the tenant admin."""

    place: Place
    workspace: str
    roles: dict[str, str]
    prototype: str
    role_type: str
    person_type: str

    def call(self, method: str, path: str, body: Any = None, *, status: int, **kw: Any) -> Any:
        return self.place.call(method, path, body, status=status, **kw)

    def state(self, user: str = "pia") -> Any:
        return self.call("GET", API, status=200, user=user)

    def enlist(self, user: str, role: str, *, organization: bool = True) -> None:
        """Give `user` the product's role, in both its scopes (the workspace's alone without `organization`)."""
        self.place.hooks.known.add(user)
        scopes = ((role, self.workspace), (f"{role}:organization", None))
        for key, scope in scopes if organization else scopes[:1]:
            if key in self.roles:
                body = {"role_id": self.roles[key], "principal": {"kind": "user", "id": user}, "workspace_id": scope}
                answer = self.place.client.post("/v1/role-assignments", json=body)
                assert answer.status_code in (201, 409), answer.text  # 409: held already

    def project(self, name: str, *, user: str = "pia", **more: Any) -> str:
        """A project made by the planner, active unless `status` is given; its booking type's id."""
        body = {"name": name, "status": "active", **more}
        return str(self.call("POST", f"{API}/projects", body, status=201, user=user)["booking_type_id"])

    def client(self, name: str, color: str = "#0ea5e9", *, user: str = "pia") -> str:
        return str(self.call("POST", f"{API}/clients", {"name": name, "color": color}, status=201, user=user)["id"])

    def role(self, name: str, *, user: str = "pia", **more: Any) -> str:
        """An open role under "Open roles"; its resource's id."""
        return str(self.call("POST", f"{API}/roles", {"name": name, **more}, status=201, user=user)["id"])

    def person(self, name: str, *, account: str | None = None, **fields: Any) -> str:
        """A person in People, placed in the plan by People's sync, linked to `account` if given; their id."""
        made = self.call("POST", PEOPLE, {"name": name, "fields": fields}, status=201)
        if account is not None:
            self.place.hooks.known.add(account)
            self.call("POST", f"{PEOPLE}/{made['id']}/link", {"user_id": account}, status=200)
        self.place.run_jobs()
        return str(made["id"])


def activate_planning(
    place: Place, answers: dict[str, Any] | None = None, *, samples: bool = False, **basics: Any
) -> Plan:
    """Resource planning activated as the owner, People set up first (Berlin, English) unless `basics` say otherwise;
    `pia` holds Planner, `max` and `mia` Team member (as everyone does)."""
    place.hooks.language = str(basics.get("language", "en"))
    if not basics:
        place.directory()
    with place.session() as session:
        made = session.products.activate(
            PLANNING, ANSWERS if answers is None else answers, parameters={**BASICS, **basics}, samples=samples
        )
    place.run_jobs()
    state = place.call("GET", API, status=200)
    plan = Plan(
        place,
        str(made.workspace.id),
        {key: str(id) for key, id in made.roles.items()},
        str(state["prototype_id"]),
        str(state["role_type_id"]),
        str(state["person_type_id"]),
    )
    place.hooks.known |= {"mia", "max"}
    plan.enlist("pia", "planner")
    plan.enlist("max", "member")
    return plan


def working_week(place: Place, start: str, end: str) -> None:
    """The first location works Monday to Friday from `start` to `end` (People set up already)."""
    first = place.call("GET", LOCATIONS, status=200)["items"][0]
    hours = [{"start": start, "end": end}]
    week = {"days": {day: hours for day in ("mon", "tue", "wed", "thu", "fri")}}
    place.call("PATCH", f"{LOCATIONS}/{first['id']}", {"weeks": [week]}, status=200)
    place.run_jobs()


def run_check(place: Place) -> None:
    """People's nightly check, now, which also adopts Planning's projects whose event was missed."""
    with place.scheduler.session("acme", User(id=OWNER)) as session, session.write() as s:
        queue(s, "products.people_check", {})
    place.run_jobs()
