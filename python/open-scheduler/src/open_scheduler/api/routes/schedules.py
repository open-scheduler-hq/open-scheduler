"""Periodic schedules (M8 spec §4.1; plan decision 6): running one now, for a host with its own cron."""

from typing import Annotated

from fastapi import Path

from ...schemas import ScheduleRunOut
from ..routing import Session, make_router, problems

__all__ = ["schedules"]

schedules = make_router("schedules")

ScheduleName = Annotated[str, Path(min_length=1, max_length=64, description="The schedule's name.")]


@schedules.post("/schedules/{name}/run", status_code=202, responses=problems())
def run_schedule(s: Session, name: ScheduleName) -> ScheduleRunOut:
    """Queue the periodic schedule `name`'s job for the caller's tenant now; the worker runs it. A host that switches
    the schedules off (`OPEN_SCHEDULER_SCHEDULES=off`) calls this per tenant from its own cron. `tenant.admin`. 404
    `schedule.not_found` for a schedule that doesn't exist."""
    return s.run_schedule(name)
