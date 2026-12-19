"""The sample organization (M10 spec §8.3), for a signed-in person (a session, not an API token).

- `GET /sample-organization`: what they learn of it: its id as its member; who to ask, when they may make one.
- `POST /sample-organization`: make it (201) with every offered product and its sample data, switching the session to
  it; asked again by its admin, add what it lacks (200)."""

from fastapi import APIRouter, Response

from .. import samples
from .deps import SignedIn, State, user_id
from .schemas import SampleOrganizationIn, SampleOrganizationOut

__all__ = ["sample_routes"]

sample_routes = APIRouter(prefix="/v1/sample-organization", tags=["samples"])


def _out(found: samples.SampleState) -> SampleOrganizationOut:
    return SampleOrganizationOut(
        id=found.id,
        member=found.member,
        admins=found.admins,
        may_create=found.may_create,
        offered=found.offered,
        incomplete=found.incomplete,
    )


@sample_routes.get("")
def get_sample_organization(state: State, caller: SignedIn) -> SampleOrganizationOut:
    """The sample organization as the caller may see it: `id` only for its members; `admins`, its owners' names, only
    for someone who may create organizations and isn't its member; `may_create`; `offered`: whether any product is."""
    return _out(samples.sample_state(state, user_id(caller)))


@sample_routes.post("", status_code=201)
def make_sample_organization(
    body: SampleOrganizationIn, response: Response, state: State, caller: SignedIn
) -> SampleOrganizationOut:
    """Make the sample organization, named in `language`, its basics those of the caller's organization now, and
    switch this session to it (201); for its admin, add what it lacks instead (200). 403
    `organization.creation_refused`, 409 `sample.no_products`, 409 `sample.exists` (someone else's)."""
    made = samples.make_sample(state, user_id(caller), caller.organization_id, caller.session_id, body.language)
    if not made.created:
        response.status_code = 200
    return _out(samples.sample_state(state, user_id(caller)))
