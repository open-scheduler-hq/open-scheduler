"""The person's proposals under `/v1/plugins/ai/` (M9 spec §5.4; part D plan, decision 8): `GET proposals`, and
`GET`/`DELETE proposals/{id}` for the proposal's own person only (anyone else, an admin included, gets 404)."""

import uuid

from fastapi import Response

from open_scheduler.plugins import Public, Session, router

from .proposals import ProposalOut, ProposalsOut, discard, list_proposals, read_proposal

__all__ = ["proposal_routes"]

proposal_routes = router()


@proposal_routes.get("/proposals")
def get_proposals(session: Session, scheduler: Public) -> ProposalsOut:
    """The caller's open proposals, newest first, each with a one-line summary; at most 50."""
    return list_proposals(session, scheduler)


@proposal_routes.get("/proposals/{proposal_id}", response_model_exclude_unset=True)
def get_proposal(proposal_id: uuid.UUID, session: Session, scheduler: Public) -> ProposalOut:
    """The caller's own proposal, its draft checked as them now (or, to cancel, the booking as they see it now, null
    once it isn't active). 404 `ai.proposal_not_found` for anyone else's, once it's older than seven days, and once
    the caller no longer sees its workspace (it's deleted then)."""
    return read_proposal(session, scheduler, proposal_id)


@proposal_routes.delete("/proposals/{proposal_id}", status_code=204)
def delete_proposal(proposal_id: uuid.UUID, session: Session) -> Response:
    """Discards the caller's own proposal: saved, declined, or no longer wanted."""
    discard(session, proposal_id)
    return Response(status_code=204)
