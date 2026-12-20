"""`GET /plugins/products/directory` (M10 spec §4.1): whether People is set up in the caller's organization and which
of People's actions the caller may take there, so a UI shows the pages they may use."""

from open_scheduler.storage import Database

from .helpers import OWNER
from .people_helpers import Place, place_at

DIRECTORY = "/plugins/products/directory"
ALL = ["products.location_write", "products.people_invite", "products.people_plan", "products.people_write"]


def can(place: Place, user: str, tenant: str = "acme") -> dict[str, object]:
    return place.call("GET", DIRECTORY, status=200, user=user, tenant=tenant)


def test_the_directory_says_what_the_caller_may(db: Database) -> None:
    with place_at(db) as place:
        assert can(place, OWNER) == {"ready": False, "can": ALL}
        place.directory()
        place.grant("hr", "products.people_manage")
        assert can(place, OWNER) == {"ready": True, "can": ALL}
        assert can(place, "member") == {"ready": True, "can": []}
        assert can(place, "hr") == {"ready": True, "can": ["products.people_plan", "products.people_write"]}


def test_another_organizations_directory_isnt_ours(db: Database) -> None:
    with place_at(db) as place:
        place.directory()
        assert can(place, OWNER, tenant="other")["ready"] is False
