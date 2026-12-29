"""Leave's routes under `/v1/plugins/products/leave/` (M10 spec §5.2): the default allowances per location, a person's
allowances, leave types with what they count against, and the leave year. Setting them is `products.leave_settings` in
the Leave workspace (its admins: HR); a person reads their own allowances. Names, colors, approval and privacy of a type
use the core API."""

import uuid
from typing import Annotated

from fastapi import APIRouter, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from open_scheduler.plugins import Session
from open_scheduler.schemas import BookingTypeOut, Number, QuotaDate, QuotaOut, ResourceOut, YearStartMonth
from open_scheduler.service import SchedulerSession

from ..directory import directory, lock_directory, locked_directory
from ..models import LeaveDefaultRow
from ..people import person_of
from .allowances import (
    PersonAllowanceOut,
    clear_personal,
    leave_workspace_id,
    person_allowances,
    set_default,
    set_personal,
)
from .counting import Amount, CountsAgainst, CountsAgainstOut, count_against, set_leave_year, tells_private
from .types import NotALeaveType, add_leave_type, leave_types

__all__ = ["SETTINGS", "add_leave_routes"]

SETTINGS = "products.leave_settings"
OWN = "products.leave_allowances_read"


class _In(BaseModel):
    model_config = ConfigDict(extra="forbid")


class LeaveDefaultIn(_In):
    amount: Amount


class LeaveDefaultOut(BaseModel):
    quota_id: uuid.UUID
    location_id: uuid.UUID
    amount: Number


class LeaveDefaultPage(BaseModel):
    items: list[LeaveDefaultOut]


class PersonalAllowanceIn(_In):
    """`amount`: a full-time, full-year figure, pro-rated as the quota says, like the location's default."""

    amount: Amount
    valid_from: QuotaDate | None = None


class PersonAllowancePage(BaseModel):
    items: list[PersonAllowanceOut]


class LeaveTypeIn(_In):
    """`allowance`: what the type counts against (null: nothing)."""

    name: Annotated[str, Field(min_length=1, max_length=200)]
    allowance: CountsAgainst | None = None
    approval: bool = True
    half_days: bool = True
    private: bool = False


class TypeAllowanceIn(CountsAgainst):
    """`delete_unused`: an allowance no type counts against any more may be deleted, which is refused without it.
    `expect`: a dry run's, whose answer, deletions included, this change must still give (409 otherwise)."""

    delete_unused: bool = False
    expect: Annotated[str, Field(max_length=100)] | None = None


class LeaveYearIn(_In):
    """The first month of every allowance's leave year, and how many days a week full-time work is (null: as it is)."""

    year_start_month: YearStartMonth
    part_time_days: Annotated[int, Field(strict=True, ge=1, le=7)] | None = None


class AllowancePage(BaseModel):
    items: list[QuotaOut]


def _settings(session: SchedulerSession) -> uuid.UUID:
    """The Leave workspace's id, once the caller may change Leave's settings; 409 without Leave."""
    workspace = leave_workspace_id(session)
    session.authorize(SETTINGS, workspace_id=workspace)
    return workspace


def _person(session: SchedulerSession, person_id: uuid.UUID, *, own: bool = False) -> ResourceOut:
    """The person, once the caller may change their allowances (HR, in the write that locks the directory); with `own`,
    read them (also the person): in a read, the directory row unlocked."""
    with session.read() if own else session.write() as s:
        row = directory(s) if own else locked_directory(s)
        workspace = leave_workspace_id(session)
        person = person_of(session, row, person_id)
        session.authorize(OWN if own else SETTINGS, person, workspace_id=workspace)
        return person


def _leave_type(session: SchedulerSession, workspace: uuid.UUID, booking_type_id: uuid.UUID) -> BookingTypeOut:
    for found in leave_types(session, workspace):
        if found.id == booking_type_id:
            return found
    raise NotALeaveType("no leave type has this id")


def add_leave_routes(found: APIRouter) -> None:
    @found.get("/leave/defaults")
    def get_defaults(session: Session) -> LeaveDefaultPage:
        """Every location's default allowance per leave quota."""
        with session.read() as s:
            _settings(session)
            rows = s.scalars(select(LeaveDefaultRow).order_by(LeaveDefaultRow.quota_id, LeaveDefaultRow.location_id))
            return LeaveDefaultPage(
                items=[LeaveDefaultOut(quota_id=r.quota_id, location_id=r.location_id, amount=r.amount) for r in rows]
            )

    @found.put("/leave/defaults/{quota_id}/{location_id}")
    def put_default(
        session: Session, quota_id: uuid.UUID, location_id: uuid.UUID, body: LeaveDefaultIn
    ) -> LeaveDefaultOut:
        """A location's default for a leave quota: its people's allowance from the next leave year."""
        with session.write():
            _settings(session)
            with session.as_plugin():
                set_default(session, quota_id, location_id, body.amount)
        return LeaveDefaultOut(quota_id=quota_id, location_id=location_id, amount=body.amount)

    @found.get("/leave/people/{person_id}/allowances")
    def get_allowances(session: Session, person_id: uuid.UUID) -> PersonAllowancePage:
        """A person's allowances in each leave quota (HR, or the person themself)."""
        with session.read():
            person = _person(session, person_id, own=True)
            with session.as_plugin():
                return PersonAllowancePage(items=person_allowances(session, person))

    @found.put("/leave/people/{person_id}/allowances/{quota_id}")
    def put_allowance(
        session: Session, person_id: uuid.UUID, quota_id: uuid.UUID, body: PersonalAllowanceIn
    ) -> PersonAllowancePage:
        """A personal allowance, from the leave year containing `valid_from` (else this one) on."""
        with session.write():
            person = _person(session, person_id)
            with session.as_plugin():
                set_personal(session, person, quota_id, body.amount, body.valid_from)
                return PersonAllowancePage(items=person_allowances(session, person))

    @found.delete("/leave/people/{person_id}/allowances/{quota_id}", status_code=204, response_class=Response)
    def delete_allowance(session: Session, person_id: uuid.UUID, quota_id: uuid.UUID) -> Response:
        """Back to the location's default from the next leave year."""
        with session.write():
            person = _person(session, person_id)
            with session.as_plugin():
                clear_personal(session, person, quota_id)
        return Response(status_code=204)

    @found.post("/leave/types", status_code=201)
    def post_type(session: Session, body: LeaveTypeIn) -> BookingTypeOut:
        """A new leave type, in the overlap and max-away rules, and what it counts against."""
        with session.write() as s:
            workspace = _settings(session)
            lock_directory(s)  # first, as everything that writes Leave's allowances does
            with session.as_plugin():
                made = add_leave_type(
                    session, workspace, body.name, approval=body.approval, half_days=body.half_days,
                    private=body.private,
                )  # fmt: skip
                if body.allowance is not None:
                    count_against(session, workspace, made, body.allowance)
                return made

    @found.put("/leave/types/{booking_type_id}/allowance")
    def put_type_allowance(
        session: Session, booking_type_id: uuid.UUID, body: TypeAllowanceIn, dry_run: bool = False
    ) -> CountsAgainstOut:
        """What a leave type counts against, from this leave year on; the answer says what that does to the leave
        booked. With `dry_run` nothing is stored, so it can be said first; its answer's `expect`, sent with the change,
        holds it to that. What it does to private leave is for those who may see that (`workspace.view_private`)."""
        with session.write():
            workspace = _settings(session)
            with session.as_plugin():
                chosen = _leave_type(session, workspace, booking_type_id)
                private = tells_private(session, workspace, chosen, body)
            if private:
                session.authorize("workspace.view_private", session.workspaces.get(workspace))
            with session.as_plugin():
                return count_against(
                    session, workspace, chosen, body, delete_unused=body.delete_unused, expect=body.expect,
                    dry_run=dry_run,
                )  # fmt: skip

    @found.put("/leave/year")
    def put_year(session: Session, body: LeaveYearIn) -> AllowancePage:
        """The leave year, one for all allowances; answers those that changed."""
        with session.write():
            workspace = _settings(session)
            with session.as_plugin():
                changed = set_leave_year(session, workspace, body.year_start_month, body.part_time_days)
                return AllowancePage(items=changed)
