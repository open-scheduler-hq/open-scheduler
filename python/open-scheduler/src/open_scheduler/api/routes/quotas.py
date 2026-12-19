"""Quotas, grants, allowances, balances and recomputing (M2 spec §6.6). Writing takes `workspace.admin` on the
quota's workspace, reading `workspace.view`."""

import uuid
from typing import Annotated

from fastapi import Query, Response

from ...schemas import (
    BalanceOut,
    CarryOverOut,
    CarryOverRunIn,
    LocalDate,
    Page,
    QuotaAllowanceIn,
    QuotaAllowanceOut,
    QuotaAllowancePatch,
    QuotaCopyIn,
    QuotaGrantIn,
    QuotaGrantOut,
    QuotaGrantPatch,
    QuotaIn,
    QuotaOut,
    QuotaPatch,
    QuotaRecomputeIn,
    QuotaRecomputeOut,
)
from ..routing import Cursor, ExternalIdFilter, Limit, Session, make_router, no_content, problems

__all__ = ["quota_allowances", "quota_grants", "quotas"]

quotas = make_router("quotas")
quota_grants = make_router("quota grants")
quota_allowances = make_router("quota allowances")

SubjectFilter = Annotated[str | None, Query(max_length=255, description="Only this subject's.")]


@quotas.get("/quotas", responses=problems())
def list_quotas(
    s: Session,
    workspace_id: uuid.UUID,
    external_id: ExternalIdFilter = None,
    limit: Limit = 100,
    cursor: Cursor = None,
) -> Page[QuotaOut]:
    return s.quotas.list(workspace_id, external_id=external_id, limit=limit, cursor=cursor)


@quotas.post("/quotas", status_code=201, responses=problems(409, 415))
def create_quota(s: Session, body: QuotaIn) -> QuotaOut:
    """How much bookings of `booking_type_ids` may use per period, per resource, user or workspace. It counts the
    bookings that already exist; from then on, a booking that would go over it is refused (422 `quota.exceeded`) or,
    with `on_exceed: warn`, saved with that warning."""
    return s.quotas.create(body)


@quotas.post("/quotas/{quota_id}/copy", status_code=201, responses=problems(409, 415))
def copy_quota(s: Session, quota_id: uuid.UUID, body: QuotaCopyIn) -> QuotaOut:
    """A copy of a prototype quota counting `booking_type_id`, a type of the prototype's kind, named after it, with
    `allowance` where given (M10 spec §3.6). It counts the type's bookings at once."""
    return s.quotas.copy(quota_id, body)


@quotas.get("/quotas/{quota_id}", responses=problems())
def get_quota(s: Session, quota_id: uuid.UUID) -> QuotaOut:
    return s.quotas.get(quota_id)


@quotas.patch("/quotas/{quota_id}", responses=problems(409, 415))
def update_quota(s: Session, quota_id: uuid.UUID, body: QuotaPatch) -> QuotaOut:
    """Changes only the properties sent; `unit` and `per` can't change. A new `booking_type_ids` recounts the usage of
    the types that joined and drops that of the types that left; bookings aren't checked again."""
    return s.quotas.update(quota_id, body)


@quotas.delete("/quotas/{quota_id}", status_code=204, response_class=Response, responses=problems())
def delete_quota(s: Session, quota_id: uuid.UUID) -> Response:
    """Deletes its grants, allowances and usage too."""
    s.quotas.delete(quota_id)
    return no_content()


@quotas.get("/quotas/{quota_id}/balances", responses=problems())
def get_balances(
    s: Session,
    quota_id: uuid.UUID,
    day: Annotated[
        LocalDate | None,
        Query(
            alias="date",
            description="A day of the period to show (`YYYY-MM-DD`); default: today in the workspace's zone.",
        ),
    ] = None,
    subjects: Annotated[
        list[str] | None,
        Query(
            alias="subject",
            description="Only these subjects; default: every resource of the tree (`per: resource`), "
            "every user with usage, grants or allowances (`per: user`), or the one balance (`per: workspace`).",
        ),
    ] = None,
    limit: Limit = 100,
    cursor: Cursor = None,
) -> Page[BalanceOut]:
    """One balance per subject for the period that contains `date`, sorted by subject."""
    return s.quotas.balances(quota_id, day=day, subjects=subjects, limit=limit, cursor=cursor)


@quotas.post("/quotas/{quota_id}/recompute", responses=problems(415))
def recompute_quota(s: Session, quota_id: uuid.UUID, body: QuotaRecomputeIn | None = None) -> QuotaRecomputeOut:
    """Counts the usage of the quota's bookings again with today's calendars, for example after someone's working
    hours changed: those of `subject` (default: all) that end after `from`, for the days from `from` on (default: all
    days). Bookings aren't checked again."""
    return s.quotas.recompute(quota_id, body or QuotaRecomputeIn())


@quotas.post("/quotas/{quota_id}/carry-over", responses=problems(409, 415))
def carry_over_quota(s: Session, quota_id: uuid.UUID, body: CarryOverRunIn | None = None) -> CarryOverOut:
    """Carries one period over now: each subject's grant out of the period that contains `period` (default: the one
    before the current period) is made, or set right even if it has expired. The hourly schedule does this by itself;
    use it to redo a period or, with `force`, to include one that ended before the quota was set up and people added
    after it ended. Needs `workspace.admin`."""
    return s.quotas.carry_over(quota_id, body or CarryOverRunIn())


# --- grants -----------------------------------------------------------------------------------------------------------


@quota_grants.get("/quotas/{quota_id}/grants", responses=problems())
def list_quota_grants(
    s: Session, quota_id: uuid.UUID, subject: SubjectFilter = None, limit: Limit = 100, cursor: Cursor = None
) -> Page[QuotaGrantOut]:
    return s.quota_grants.list(quota_id, subject=subject, limit=limit, cursor=cursor)


@quota_grants.post("/quotas/{quota_id}/grants", status_code=201, responses=problems(409, 415))
def create_quota_grant(s: Session, quota_id: uuid.UUID, body: QuotaGrantIn) -> QuotaGrantOut:
    """Extra days, hours or bookings for one subject, from `valid_from` to `valid_until` (both included); a negative
    amount is a deduction. It counts for earlier dates too."""
    return s.quota_grants.create(quota_id, body)


@quota_grants.get("/quota-grants/{grant_id}", responses=problems())
def get_quota_grant(s: Session, grant_id: uuid.UUID) -> QuotaGrantOut:
    return s.quota_grants.get(grant_id)


@quota_grants.patch("/quota-grants/{grant_id}", responses=problems(409, 415))
def update_quota_grant(s: Session, grant_id: uuid.UUID, body: QuotaGrantPatch) -> QuotaGrantOut:
    return s.quota_grants.update(grant_id, body)


@quota_grants.delete("/quota-grants/{grant_id}", status_code=204, response_class=Response, responses=problems())
def delete_quota_grant(s: Session, grant_id: uuid.UUID) -> Response:
    s.quota_grants.delete(grant_id)
    return no_content()


# --- allowances -------------------------------------------------------------------------------------------------------


@quota_allowances.get("/quotas/{quota_id}/allowances", responses=problems())
def list_quota_allowances(
    s: Session, quota_id: uuid.UUID, subject: SubjectFilter = None, limit: Limit = 100, cursor: Cursor = None
) -> Page[QuotaAllowanceOut]:
    return s.quota_allowances.list(quota_id, subject=subject, limit=limit, cursor=cursor)


@quota_allowances.post("/quotas/{quota_id}/allowances", status_code=201, responses=problems(415))
def create_quota_allowance(s: Session, quota_id: uuid.UUID, body: QuotaAllowanceIn) -> QuotaAllowanceOut:
    """A subject's own allowance per period, such as 15 days for a part-timer, from the period that contains
    `valid_from` until a later one."""
    return s.quota_allowances.create(quota_id, body)


@quota_allowances.get("/quota-allowances/{allowance_id}", responses=problems())
def get_quota_allowance(s: Session, allowance_id: uuid.UUID) -> QuotaAllowanceOut:
    return s.quota_allowances.get(allowance_id)


@quota_allowances.patch("/quota-allowances/{allowance_id}", responses=problems(415))
def update_quota_allowance(s: Session, allowance_id: uuid.UUID, body: QuotaAllowancePatch) -> QuotaAllowanceOut:
    return s.quota_allowances.update(allowance_id, body)


@quota_allowances.delete(
    "/quota-allowances/{allowance_id}", status_code=204, response_class=Response, responses=problems()
)
def delete_quota_allowance(s: Session, allowance_id: uuid.UUID) -> Response:
    s.quota_allowances.delete(allowance_id)
    return no_content()
