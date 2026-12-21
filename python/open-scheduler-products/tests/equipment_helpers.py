"""Helpers of Equipment's tests (M10 spec §6): People's world with Equipment activated, its categories, items made in
them, and accounts holding its roles."""

from dataclasses import dataclass
from typing import Any, Final

from sqlalchemy import select

from open_scheduler_products.models import EquipmentCategoryRow

from .people_helpers import Place

EQUIPMENT: Final = "products.equipment"
API: Final = "/plugins/products/equipment"
BASICS: Final = {"country": "DE", "region": "BY", "time_zone": "Europe/Berlin", "language": "en"}


@dataclass
class Shop:
    """An organization with Equipment: its workspace, and its categories' resource and booking types by preset."""

    place: Place
    workspace: str
    roles: dict[str, str]
    types: dict[str, str]
    booking_types: dict[str, str]

    def call(self, method: str, path: str, body: Any = None, *, status: int, **kw: Any) -> Any:
        return self.place.call(method, path, body, status=status, **kw)

    def item(self, name: str, preset: str = "instrument", *, user: str | None = None, **more: Any) -> str:
        """An item of the category, placed in the tree."""
        who = {"user": user} if user else {}
        body = {"resource_type_id": self.types[preset], "name": name, **more}
        made = self.call("POST", "/resources", body, status=201, **who)
        self.call("POST", f"/workspaces/{self.workspace}/nodes", {"resource_id": made["id"]}, status=201, **who)
        return str(made["id"])

    def book(
        self, preset: str, item: str, start: str, end: str, *, status: int = 201, user: str = "mia", **more: Any
    ) -> Any:
        body = {
            "booking_type_id": self.booking_types[preset],
            "resources": [{"resource_id": item}],
            "start": start,
            "end": end,
            **more,
        }
        return self.call("POST", "/bookings", body, status=status, user=user)

    def enlist(self, user: str, role: str) -> None:
        """Give `user` the product's role, in both its scopes."""
        self.place.hooks.known.add(user)
        for key, scope in ((role, self.workspace), (f"{role}:organization", None)):
            if key in self.roles:
                body = {"role_id": self.roles[key], "principal": {"kind": "user", "id": user}, "workspace_id": scope}
                answer = self.place.client.post("/v1/role-assignments", json=body)
                assert answer.status_code in (201, 409), answer.text  # 409: held already


def activate_equipment(
    place: Place, answers: dict[str, Any] | None = None, *, samples: bool = False, **basics: Any
) -> Shop:
    """Equipment activated as the owner, with the basics (Berlin, English) unless others are given; `desk` and `ada`
    hold its Desk staff and Equipment admin roles, `mia` and `max` are only members of the organization."""
    place.hooks.language = str(basics.get("language", "en"))
    with place.session() as session:
        made = session.products.activate(EQUIPMENT, answers or {}, parameters={**BASICS, **basics}, samples=samples)
        with session.read() as s:
            rows = list(s.scalars(select(EquipmentCategoryRow)))
    place.run_jobs()
    shop = Shop(
        place,
        str(made.workspace.id),
        {key: str(id) for key, id in made.roles.items()},
        {row.preset: str(row.resource_type_id) for row in rows},
        {row.preset: str(row.booking_type_id) for row in rows},
    )
    place.hooks.known |= {"mia", "max"}
    shop.enlist("desk", "desk")
    shop.enlist("ada", "admin")
    return shop


def codes(answer: Any) -> list[str]:
    """The problem codes of a refusal's body."""
    return [e["code"] for e in answer.get("errors", [])] or [answer["code"]]
