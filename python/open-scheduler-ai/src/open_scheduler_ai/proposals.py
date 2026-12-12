"""Proposals (M9 spec §5.4; part D plan, decisions 7, 8 and 13): what an assistant proposed for a person, kept for
seven days, at most 50 open at a time. Only the person reads, opens or discards theirs; a read checks the draft as
them now, and a proposal of a workspace they no longer see is gone."""

import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Final, Literal
from urllib.parse import quote
from zoneinfo import ZoneInfo

from pydantic import BaseModel
from sqlalchemy import CursorResult, delete, select

from open_scheduler.errors import Forbidden, NotFound
from open_scheduler.plugins import JobKind, Running, Schedule
from open_scheduler.schemas import BookingOut
from open_scheduler.service import Scheduler, SchedulerSession

from .booking.check import CheckOut, check_draft
from .booking.context import BookingContext
from .booking.draft import Draft
from .booking.routes import DraftAllocationOut, DraftOut, LabelsOut, draft_out
from .mcp.shapes import PrivateBookingOut, ShownBookingOut, active, shown_booking
from .models import AiProposal
from .plugin import AiPlugin

__all__ = [
    "KEPT",
    "MAX_OPEN",
    "PRUNE",
    "ProposalOut",
    "ProposalSummary",
    "ProposalsOut",
    "StoredProposal",
    "discard",
    "link_for",
    "list_proposals",
    "proposals_prune",
    "prune_schedule",
    "read_proposal",
    "store_booking",
    "store_cancel",
]

KEPT: Final = timedelta(days=7)
MAX_OPEN: Final = 50
PRUNE: Final = "ai.proposals_prune"

Kind = Literal["booking", "cancel"]


@dataclass(frozen=True)
class StoredProposal:
    id: uuid.UUID
    link: str | None


class ProposalOut(BaseModel):
    """A proposal: for `booking`, the draft (times with the workspace's offset), its labels and its check run now;
    for `cancel`, the booking as the person sees it now, null once it's gone or no longer active. `link`: where the
    person opens it, or null when the host gives none."""

    id: uuid.UUID
    kind: Kind
    workspace_id: uuid.UUID
    created_at: datetime
    expires_at: datetime
    link: str | None
    draft: DraftOut | None
    labels: LabelsOut | None
    check: CheckOut | None
    booking: PrivateBookingOut | ShownBookingOut | None


class ProposalSummary(BaseModel):
    id: uuid.UUID
    kind: Kind
    workspace_id: uuid.UUID
    created_at: datetime
    expires_at: datetime
    summary: str


class ProposalsOut(BaseModel):
    """The person's open proposals, newest first."""

    items: list[ProposalSummary]


def _not_found() -> NotFound:
    return NotFound("no such proposal", code="ai.proposal_not_found")


def link_for(
    scheduler: Scheduler, ai: AiPlugin, tenant_id: str, workspace_id: uuid.UUID | str, proposal_id: uuid.UUID | str
) -> str | None:
    """Where the person opens the proposal (decision 13): the host's `proposal_link`, else
    `OPEN_SCHEDULER_AI_PROPOSAL_URL` filled in, else None."""
    host: object = ai.host
    linker = getattr(host, "proposal_link", None)
    if callable(linker):
        found: object = linker(tenant_id, str(workspace_id), str(proposal_id))
        return found if isinstance(found, str) else None
    template = ai.environment.proposal_url
    if template is None:
        return None
    return (
        template.replace("{organization}", quote(tenant_id, safe=""))
        .replace("{workspace}", quote(str(workspace_id), safe=""))
        .replace("{id}", quote(str(proposal_id), safe=""))
    )


def _store(
    session: SchedulerSession,
    scheduler: Scheduler,
    kind: Kind,
    workspace_id: uuid.UUID,
    draft: dict[str, Any],
    check: CheckOut | None,
) -> StoredProposal:
    from .plugin import ai_plugin

    now = scheduler.clock()
    me = session.user.id
    with session.write() as s:
        row = AiProposal(
            id=uuid.uuid4(),
            tenant_id=session.tenant_id,
            user_id=me,
            workspace_id=workspace_id,
            kind=kind,
            draft=draft,
            check=None if check is None else check.model_dump(mode="json"),
            expires_at=now + KEPT,
            created_at=now,
            updated_at=now,
        )
        s.add(row)
        s.flush()
        older = (
            select(AiProposal.id)
            .where(AiProposal.user_id == me)
            .order_by(AiProposal.created_at.desc(), AiProposal.id.desc())
            .offset(MAX_OPEN)
        )
        dropped = list(s.scalars(older))
        if dropped:
            s.execute(delete(AiProposal).where(AiProposal.id.in_(dropped)).execution_options(synchronize_session=False))
    ai = ai_plugin(scheduler.plugins)
    return StoredProposal(row.id, link_for(scheduler, ai, session.tenant_id, workspace_id, row.id))


def store_booking(
    session: SchedulerSession,
    scheduler: Scheduler,
    draft: Draft,
    context: BookingContext,
    *,
    check: CheckOut | None = None,
) -> StoredProposal:
    """Keep a booking's draft for the person, with its labels and its check (run now unless given)."""
    _, labels = draft_out(draft, context)
    stored = {
        "booking_type_id": draft.booking_type_id,
        "resources": draft.resources,
        "start": draft.start.isoformat(),
        "end": draft.end.isoformat(),
        "rule": draft.rule,
        "tentative": draft.tentative,
        "description": draft.description,
        "labels": labels.model_dump(mode="json"),
    }
    check = check if check is not None else check_draft(session, draft)
    return _store(session, scheduler, "booking", context.workspace.id, stored, check)


def store_cancel(session: SchedulerSession, scheduler: Scheduler, booking: BookingOut) -> StoredProposal:
    """Keep the proposal to cancel the booking, with its summary as the person sees it now."""
    with session.read():
        kind = session.booking_types.get(booking.booking_type_id)
        zone = ZoneInfo(session.workspaces.get(booking.workspace_id).time_zone)
        shown = shown_booking(session, booking, kind, zone)
    names = ", ".join(r.name for r in shown.resources if r.name)
    summary = f"{shown.label}: {names}" if names else shown.label
    return _store(
        session, scheduler, "cancel", booking.workspace_id, {"booking_id": str(booking.id), "summary": summary}, None
    )


def _own(session: SchedulerSession, now: datetime, proposal_id: uuid.UUID) -> AiProposal:
    with session.read() as s:
        row = s.scalar(
            select(AiProposal).where(
                AiProposal.id == proposal_id, AiProposal.user_id == session.user.id, AiProposal.expires_at > now
            )
        )
        if row is None:
            raise _not_found()
        s.expunge(row)
        return row


def _draft(stored: dict[str, Any]) -> Draft:
    return Draft(
        booking_type_id=stored["booking_type_id"],
        resources=stored["resources"],
        start=datetime.fromisoformat(stored["start"]),
        end=datetime.fromisoformat(stored["end"]),
        rule=stored.get("rule"),
        tentative=bool(stored.get("tentative")),
        description=stored.get("description"),
    )


def read_proposal(session: SchedulerSession, scheduler: Scheduler, proposal_id: uuid.UUID) -> ProposalOut:
    """The person's own open proposal, checked now. 404 `ai.proposal_not_found` for anyone else's, an expired one,
    and one of a workspace the person no longer sees, which is deleted (its labels name resources and types)."""
    from .plugin import ai_plugin

    row = _own(session, scheduler.clock(), proposal_id)
    try:
        with session.read():
            workspace = session.workspaces.get(row.workspace_id)
            session.authorize("workspace.view", workspace)
    except (NotFound, Forbidden):
        discard(session, proposal_id)
        raise _not_found() from None
    zone = ZoneInfo(workspace.time_zone)
    link = link_for(scheduler, ai_plugin(scheduler.plugins), session.tenant_id, row.workspace_id, row.id)
    common: dict[str, Any] = {
        "id": row.id,
        "kind": row.kind,
        "workspace_id": row.workspace_id,
        "created_at": row.created_at,
        "expires_at": row.expires_at,
        "link": link,
    }
    if row.kind == "booking":
        draft = _draft(row.draft)
        out = DraftOut(
            booking_type_id=draft.booking_type_id,
            resources=[DraftAllocationOut.model_validate(item) for item in draft.resources],
            start=draft.start.astimezone(zone),
            end=draft.end.astimezone(zone),
            description=draft.description,
            fields={},
            tentative=draft.tentative,
            rule=draft.rule,
        )
        labels = LabelsOut.model_validate(row.draft["labels"])
        check = check_draft(session, draft)
        return ProposalOut(**common, draft=out, labels=labels, check=check, booking=None)
    return ProposalOut(**common, draft=None, labels=None, check=None, booking=_booking(session, row.draft, zone))


def _booking(
    session: SchedulerSession, stored: dict[str, Any], zone: ZoneInfo
) -> PrivateBookingOut | ShownBookingOut | None:
    try:
        with session.read():
            booking = session.bookings.get(uuid.UUID(stored["booking_id"]))
            if not active(booking):
                return None
            kind = session.booking_types.get(booking.booking_type_id)
            return shown_booking(session, booking, kind, zone)
    except (NotFound, Forbidden):
        return None


def list_proposals(session: SchedulerSession, scheduler: Scheduler) -> ProposalsOut:
    """The person's open proposals, newest first, without checks. Those of a workspace the person no longer sees are
    left out and deleted, as the single read does (the part D review, M6): their summaries name types and resources."""
    now = scheduler.clock()
    with session.read() as s:
        rows = list(
            s.scalars(
                select(AiProposal)
                .where(AiProposal.user_id == session.user.id, AiProposal.expires_at > now)
                .order_by(AiProposal.created_at.desc(), AiProposal.id.desc())
            )
        )
        lost = {id for id in {row.workspace_id for row in rows} if not _sees(session, id)}
        items = [_summary(row) for row in rows if row.workspace_id not in lost]
    if lost:
        with session.write() as s:
            s.execute(
                delete(AiProposal)
                .where(AiProposal.user_id == session.user.id, AiProposal.workspace_id.in_(lost))
                .execution_options(synchronize_session=False)
            )
    return ProposalsOut(items=items)


def _sees(session: SchedulerSession, workspace_id: uuid.UUID) -> bool:
    try:
        session.authorize("workspace.view", session.workspaces.get(workspace_id))
    except (NotFound, Forbidden):
        return False
    return True


def _summary(row: AiProposal) -> ProposalSummary:
    if row.kind == "booking":
        labels = LabelsOut.model_validate(row.draft["labels"])
        names = ", ".join(labels.resources.values())
        text = f"{labels.booking_type}: {names}" if names else labels.booking_type
    else:
        text = str(row.draft.get("summary") or "")
    return ProposalSummary(
        id=row.id,
        kind=row.kind,  # type: ignore[arg-type]  # written only as `Kind`
        workspace_id=row.workspace_id,
        created_at=row.created_at,
        expires_at=row.expires_at,
        summary=text,
    )


def discard(session: SchedulerSession, proposal_id: uuid.UUID) -> None:
    """Delete the person's own proposal; 404 `ai.proposal_not_found` when there is none."""
    with session.write() as s:
        gone: CursorResult[Any] = s.execute(  # pyright: ignore[reportAssignmentType]  # a DML statement's result
            delete(AiProposal)
            .where(AiProposal.id == proposal_id, AiProposal.user_id == session.user.id)
            .execution_options(synchronize_session=False)
        )
    if not gone.rowcount:
        raise _not_found()


def _prune(running: Running) -> None:
    """The tenant's expired proposals go."""
    now = running.scheduler.clock()
    with running.session.write() as s:
        s.execute(
            delete(AiProposal)
            .where(AiProposal.tenant_id == running.job.tenant_id, AiProposal.expires_at <= now)
            .execution_options(synchronize_session=False)
        )


def _with_proposals(engine: Any) -> list[str]:
    with engine.connect() as connection:
        return list(connection.scalars(select(AiProposal.__table__.c.tenant_id).distinct()))


proposals_prune: Final = JobKind(name=PRUNE, run=_prune)
prune_schedule: Final = Schedule(PRUNE, PRUNE, "P1D", tenants=_with_proposals)
