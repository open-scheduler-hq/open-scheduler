"""Done-when 9 (M10 spec §1.4), "Off, not gone", with the three real products: an admin switches each off, and every
member's list of products says so (the web shows a product's pages only while it's on: `products/shell-data.tsx`);
switched back on, its data reads as it did: its workspace, its bookings, the people in its tree, its settings (Leave's
types and allowances, Equipment's categories and items, Planning's projects), for its admin and for a member.

Switching off changes the app's row only (§2.3: "Switching a product off doesn't change the API: its workspace stays
reachable there for those with permissions, as any workspace is"), so a member's reads answer the same meanwhile."""

from datetime import date, timedelta
from typing import Any

from .conftest import World
from .test_people_links import Org

LEAVE, EQUIPMENT, PLANNING = "products.leave", "products.equipment", "products.planning"
ANSWERS: dict[str, dict[str, Any]] = {
    LEAVE: {},
    EQUIPMENT: {"sites": ["Berlin"]},
    PLANNING: {"teams": ["Engineering"], "first_project": "Apollo"},
}
P = "/plugins/products"
WINDOW = "from=2026-12-01T00:00:00Z&to=2027-12-01T00:00:00Z"


class Company(Org):
    """Acme (Germany, Bavaria, Berlin's time) with all three products, and data in each: Bob, a member linked to his
    person, asked for three days of vacation and has his own allowance; he booked a projector; a planner (Alice, the
    admin) planned him on Apollo."""

    def __init__(self, world: World, name: str = "Acme", email: str = "alice@x.example") -> None:
        super().__init__(world, name, email)
        self.workspaces = {
            product: str(self.app("POST", f"/products/{product}", {"answers": answers}, expect=201)["workspace_id"])
            for product, answers in ANSWERS.items()
        }
        self.bob = self.member(f"bob@{email.split('@')[1]}")
        self.bob_person = self.person("Bob", self.bob.email)
        assert self.user_of(self.bob_person) == str(self.bob.id)
        bob = str(self.bob_person["id"])
        # Leave: a request, and a personal allowance.
        types = self.types(LEAVE)
        self.lib("POST", "/bookings", self.whole_days(types["Vacation"], bob, "2027-03-01", "2027-03-04"), expect=201,
                 user=self.bob)  # fmt: skip
        (quota,) = self.lib("GET", f"/quotas?workspace_id={self.workspaces[LEAVE]}", expect=200)["items"]
        self.lib("PUT", f"{P}/leave/people/{bob}/allowances/{quota['id']}", {"amount": 27}, expect=200)
        # Equipment: an item, booked by Bob.
        categories = self.lib("GET", f"{P}/equipment", expect=200)["categories"]
        category = categories[0]
        item = self.lib(
            "POST", f"{P}/equipment/items", {"category_id": category["resource_type_id"], "name": "Projector 1"},
            expect=201,
        )  # fmt: skip
        booking = {
            "booking_type_id": category["booking_type_id"],
            "resources": [{"resource_id": item["id"]}],
            "start": "2026-12-15T09:00:00Z",
            "end": "2026-12-15T11:00:00Z",
        }
        self.lib("POST", "/bookings", booking, expect=201, user=self.bob)
        # Planning: Bob on Apollo.
        (apollo,) = [p["booking_type_id"] for p in self.lib("GET", f"{P}/planning", expect=200)["projects"]]
        allocation = {
            "booking_type_id": apollo,
            "resources": [{"resource_id": bob, "amount": 4}],
            "start": "2027-04-04T22:00:00Z",
            "end": "2027-04-06T22:00:00Z",
        }
        self.lib("POST", "/bookings", allocation, expect=201)
        self.world.state.scheduler.run_due_jobs()

    def types(self, product: str) -> dict[str, str]:
        found = self.lib("GET", f"/booking-types?workspace_id={self.workspaces[product]}", expect=200)["items"]
        return {t["name"]: str(t["id"]) for t in found}

    @staticmethod
    def whole_days(type_id: str, person: str, first: str, after: str) -> dict[str, Any]:
        """A booking of `person` from `first` to the day before `after`, Berlin's midnights (winter: UTC+1)."""

        def midnight(day: str) -> str:
            return f"{date.fromisoformat(day) - timedelta(days=1)}T23:00:00Z"

        return {"booking_type_id": type_id, "resources": [{"resource_id": person}], "start": midnight(first),
                "end": midnight(after)}  # fmt: skip

    def listed(self, user: Any = None) -> dict[str, dict[str, Any]]:
        return {p["id"]: p for p in self.app("GET", "/products", expect=200, user=user)}

    def switch(self, product: str, enabled: bool) -> None:
        assert self.app("PATCH", f"/products/{product}", {"enabled": enabled}, expect=200)["enabled"] is enabled

    def admin_view(self) -> dict[str, Any]:
        """Everything of the products an admin reads: each workspace, its bookings, its tree and its types and
        quotas; People; Leave's defaults and Bob's allowances; Equipment's overview; Planning's."""
        bob = self.bob_person["id"]
        seen: dict[str, Any] = {}
        for product, workspace in self.workspaces.items():
            seen[product] = {
                "workspace": self.lib("GET", f"/workspaces/{workspace}", expect=200),
                "bookings": self.lib("GET", f"/bookings?workspace_id={workspace}&{WINDOW}&limit=500", expect=200)[
                    "items"
                ],
                "tree": self.lib("GET", f"/workspaces/{workspace}/nodes", expect=200),
                "types": self.lib("GET", f"/booking-types?workspace_id={workspace}&limit=500", expect=200)["items"],
                "quotas": self.lib("GET", f"/quotas?workspace_id={workspace}", expect=200)["items"],
            }
        seen["people"] = self.lib("GET", f"{P}/people", expect=200)
        seen["leave.defaults"] = self.lib("GET", f"{P}/leave/defaults", expect=200)
        seen["leave.bob"] = self.lib("GET", f"{P}/leave/people/{bob}/allowances", expect=200)
        seen["equipment"] = self.lib("GET", f"{P}/equipment", expect=200)
        seen["planning"] = self.lib("GET", f"{P}/planning", expect=200)
        return seen

    def member_view(self) -> dict[str, Any]:
        """What Bob reads of the products' pages: his own leave and allowances, Equipment and its items, the plan."""
        bob, user = self.bob_person["id"], self.bob
        leave = self.workspaces[LEAVE]
        return {
            "leave": self.lib("GET", f"/bookings?workspace_id={leave}&{WINDOW}&mine=true", expect=200, user=user)[
                "items"
            ],
            "allowances": self.lib("GET", f"{P}/leave/people/{bob}/allowances", expect=200, user=user),
            "equipment": self.lib("GET", f"{P}/equipment", expect=200, user=user),
            "items": self.lib("GET", f"/workspaces/{self.workspaces[EQUIPMENT]}/nodes", expect=200, user=user),
            "planning": self.lib("GET", f"{P}/planning", expect=200, user=user),
        }


def test_off_hides_a_product_from_everyone_and_on_shows_its_data_unchanged(world: World) -> None:
    acme = Company(world)
    admin, member = acme.admin_view(), acme.member_view()
    assert [len(admin[product]["bookings"]) for product in ANSWERS] == [1, 1, 1]
    assert len(member["leave"]) == 1 and [p["name"] for p in member["planning"]["projects"]] == ["Apollo"]
    for product in ANSWERS:
        assert acme.listed()[product]["enabled"] is True and acme.listed(acme.bob)[product]["enabled"] is True
    for product in ANSWERS:
        acme.switch(product, False)
        for user in (acme.admin, acme.bob):  # hidden from everyone, its admin included; still added
            state = acme.listed(user)[product]
            assert (state["added"], state["enabled"]) == (True, False), (product, user.email)
    assert acme.member_view() == member  # §2.3: the API doesn't change; only the pages hide
    for product in ANSWERS:
        acme.switch(product, True)
    assert acme.admin_view() == admin
    assert acme.member_view() == member
    for product, workspace in acme.workspaces.items():
        assert acme.listed()[product]["workspace_id"] == workspace
        assert acme.listed(acme.bob)[product]["enabled"] is True


def test_another_organizations_product_stays_on(world: World) -> None:
    acme, globex = Company(world), Company(world, "Globex", "gina@y.example")
    before = globex.admin_view()
    acme.switch(LEAVE, False)
    assert globex.listed(globex.bob)[LEAVE]["enabled"] is True
    assert globex.admin_view() == before


def test_gantt_plans_are_offered_and_come_back_with_their_plan_after_off_and_on(world: World) -> None:
    """The fourth product (M12 spec §4.1): its page is one the app ships, and off is not gone."""
    acme = Org(world, "Acme", "alice@x.example")
    assert "products.gantt" in {product["id"] for product in acme.app("GET", "/products", expect=200)}
    acme.app("POST", "/products/products.gantt", {"answers": {"first_plan": "Move"}}, expect=201)

    def plans() -> list[dict[str, Any]]:
        return acme.lib("GET", f"{P}/gantt/plans", expect=200)["items"]

    before = plans()
    assert [plan["name"] for plan in before] == ["Move"]
    for enabled in (False, True):
        answer = acme.app("PATCH", "/products/products.gantt", {"enabled": enabled}, expect=200)
        assert answer["enabled"] is enabled
        assert plans() == before
