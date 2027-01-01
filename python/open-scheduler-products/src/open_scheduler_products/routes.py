"""The plugin's routes under `/v1/plugins/products/` (M10 spec §4): People and Locations, and each product's."""

import uuid
from typing import Annotated, Final

from fastapi import APIRouter, Query, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from open_scheduler.errors import Forbidden
from open_scheduler.plugins import Session, router
from open_scheduler.schemas import ResourceImportOut

from .directory import directory
from .equipment.routes import add_equipment_routes
from .equipment.visitors.routes import add_link_routes
from .gantt.routes import gantt_routes
from .importing import PeopleImportIn, import_people
from .leave.routes import add_leave_routes
from .linking import link_by_hand, unlink_by_hand
from .locations import (
    LocationIn,
    LocationOut,
    LocationPage,
    LocationPatch,
    create_location,
    delete_location,
    list_locations,
    update_location,
)
from .models import DirectoryRow
from .people import (
    MAX_PAGE,
    PersonIn,
    PersonOut,
    PersonPage,
    PersonPatch,
    RemovedOut,
    WeeksIn,
    create_person,
    get_person,
    list_people,
    remove_person,
    set_weeks,
    update_person,
)
from .planning.routes import planning_routes
from .sync import PeopleCheckOut, last_check

__all__ = ["routes"]


class DirectoryOut(BaseModel):
    """Whether People is set up in the organization, and which of its actions the caller may take there."""

    ready: bool
    can: list[str]


CAN: Final = ("products.location_write", "products.people_invite", "products.people_plan", "products.people_write")


class LinkIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    user_id: Annotated[str, Field(min_length=1, max_length=255)]


def routes() -> APIRouter:
    found = router()

    @found.get("/directory")
    def get_directory(session: Session) -> DirectoryOut:
        """Whether People is set up here (M10 spec §4.1) and which of People's actions the caller may take, a hint for
        what a UI shows; each request still decides."""
        allowed: list[str] = []
        with session.read() as s:
            ready = s.scalars(select(DirectoryRow.id)).first() is not None
            for action in CAN:
                try:
                    session.authorize(action)
                except Forbidden:
                    continue
                allowed.append(action)
        return DirectoryOut(ready=ready, can=allowed)

    @found.get("/people")
    def get_people(
        session: Session,
        q: Annotated[str | None, Query(max_length=200)] = None,
        team: Annotated[str | None, Query(max_length=200)] = None,
        job_role: Annotated[str | None, Query(max_length=200)] = None,
        location: uuid.UUID | None = None,
        include_former: bool = False,
        limit: Annotated[int, Query(ge=1, le=MAX_PAGE)] = 100,
        cursor: Annotated[str | None, Query(max_length=1000)] = None,
    ) -> PersonPage:
        """The organization's people, as the caller may see them, by name (M10 spec §4.1): `q` matches the name, and
        the Email where the caller sees it; former staff only with `include_former`."""
        return list_people(
            session,
            q=q,
            team=team,
            job_role=job_role,
            location=location,
            include_former=include_former,
            limit=limit,
            cursor=cursor,
        )

    @found.post("/people", status_code=201)
    def post_person(session: Session, body: PersonIn) -> PersonOut:
        """Add a person (`products.people_manage`): their own calendar under their location's, the first location
        when none is given, a place in every People workspace."""
        return create_person(session, body)

    @found.post("/people/import")
    def post_import(session: Session, body: PeopleImportIn) -> ResourceImportOut:
        """Add and update people from a CSV file (`products.people_manage`), matched by Email; a Location by its name
        or id. All rows are kept, or none when any has an error or on a dry run."""
        return import_people(session, body)

    @found.get("/people/check")
    def get_check(session: Session) -> PeopleCheckOut:
        """The last nightly check's report (M10 spec §4.1), for people managers: when it ran and what it repaired."""
        with session.read() as s:
            directory(s)
            session.authorize("products.people_write")
            return last_check(s)

    @found.get("/people/{person_id}")
    def get_one(session: Session, person_id: uuid.UUID) -> PersonOut:
        return get_person(session, person_id)

    @found.patch("/people/{person_id}")
    def patch_person(session: Session, person_id: uuid.UUID, body: PersonPatch) -> PersonOut:
        """Change a person: people managers anything but who they are; planners Team, Job role and Skills."""
        return update_person(session, person_id, body)

    @found.put("/people/{person_id}/weeks")
    def put_weeks(session: Session, person_id: uuid.UUID, body: WeeksIn) -> PersonOut:
        """A person's own working weeks (`products.people_manage`); `[]`: their location's."""
        return set_weeks(session, person_id, body)

    @found.post("/people/{person_id}/remove")
    def post_remove(session: Session, person_id: uuid.UUID) -> RemovedOut:
        """Remove a person: deleted when nothing uses them, else anonymized and kept as former staff."""
        return remove_person(session, person_id)

    @found.post("/people/{person_id}/link")
    def post_link(session: Session, person_id: uuid.UUID, body: LinkIn) -> PersonOut:
        """Make the person an account (`products.people_manage`): 422 `products.unknown_account`, 409
        `products.account_linked` when the account already is someone."""
        return link_by_hand(session, person_id, body.user_id)

    @found.post("/people/{person_id}/unlink")
    def post_unlink(session: Session, person_id: uuid.UUID) -> PersonOut:
        """Make the person no account (`products.people_manage`)."""
        return unlink_by_hand(session, person_id)

    @found.get("/locations")
    def get_locations(session: Session) -> LocationPage:
        """The organization's locations, in their order, for every member (M10 spec §4.3)."""
        return list_locations(session)

    @found.post("/locations", status_code=201)
    def post_location(session: Session, body: LocationIn) -> LocationOut:
        """Add a location (`products.location_manage`): its calendar has the country's and region's public holidays,
        the week (default Monday to Friday, 09:00–17:00), the extra days off and the time zone."""
        return create_location(session, body)

    @found.patch("/locations/{location_id}")
    def patch_location(session: Session, location_id: uuid.UUID, body: LocationPatch) -> LocationOut:
        """Change a location, or move it in the list (`position`)."""
        return update_location(session, location_id, body)

    @found.delete("/locations/{location_id}", status_code=204)
    def remove_location(session: Session, location_id: uuid.UUID) -> Response:
        """Delete a location nobody works at; 409 `products.location_in_use`, `products.location_last`."""
        delete_location(session, location_id)
        return Response(status_code=204)

    add_leave_routes(found)
    add_equipment_routes(found)
    add_link_routes(found)
    planning_routes(found)
    gantt_routes(found)
    return found
