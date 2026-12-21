"""Helpers of Leave's tests (M10 spec §5): People's world with Leave activated, and people linked to accounts."""

from typing import Any, Final

from .people_helpers import Place

LEAVE: Final = "products.leave"
BASICS: Final = {"country": "DE", "region": "BY", "time_zone": "Europe/Berlin", "language": "en"}


def activate_leave(place: Place, answers: dict[str, Any] | None = None, **basics: Any) -> Any:
    """Leave activated as the owner, with the basics (Berlin, English) unless others are given."""
    with place.session() as session:
        made = session.products.activate(LEAVE, answers or {}, parameters={**BASICS, **basics})
    place.run_jobs()
    return made


def linked(place: Place, name: str, account: str, **fields: Any) -> Any:
    """A person whose Email is verified for `account`, linked by People's job."""
    email = f"{account}@x.example"
    place.hooks.verified[email] = account
    made = place.person(name, email=email, **fields)
    place.run_jobs()
    return made


def types_of(place: Place, workspace: str) -> dict[str, Any]:
    found = place.call("GET", "/booking-types", status=200, params={"workspace_id": workspace})["items"]
    return {t["name"]: t for t in found}


def role_id(place: Place, external_id: str) -> str:
    (found,) = place.call("GET", "/roles", status=200, params={"external_id": external_id})["items"]
    return str(found["id"])
