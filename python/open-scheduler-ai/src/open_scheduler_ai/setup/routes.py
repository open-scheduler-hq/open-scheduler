"""The setup's routes under `/v1/plugins/ai/` (M9 spec §3.1): `POST setup` for an organization's admins, `GET` and
`DELETE setup/{id}` for the setup's own person only (anyone else, an admin included, gets 404)."""

import uuid
from datetime import datetime
from typing import Annotated, Any, Literal, cast

from fastapi import Response
from pydantic import BaseModel, ConfigDict, StringConstraints, field_validator
from pydantic_core import PydanticCustomError
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError

from open_scheduler.errors import InvalidState, NotFound
from open_scheduler.plugins import Public, Session, queue, router
from open_scheduler.schemas import LocaleTag
from open_scheduler.service import SchedulerSession

from ..limits import check_limits
from ..models import AiSetup
from ..plugin import ai_plugin
from ..settings import effective
from ..usage_out import TokenUsage
from .turns import KIND, RUNNING

__all__ = ["SetupCreated", "SetupIn", "SetupOut", "setup_routes"]

setup_routes = router()

State = Literal["queued", "writing", "checking", "repairing", "done", "failed"]


class SetupIn(BaseModel):
    """What to set up: a description of what to schedule, the language to write in, and whether to add a few sample
    bookings."""

    model_config = ConfigDict(extra="forbid")

    description: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000)]
    locale: LocaleTag = "en"
    samples: bool = False

    @field_validator("description")
    @classmethod
    def _no_nul(cls, value: str) -> str:
        """As the core's bodies: PostgreSQL can't store a NUL in text."""
        if "\x00" in value:
            raise PydanticCustomError("value.invalid", "text can't contain NUL characters", {"reason": "nul_character"})
        return value


class SetupCreated(BaseModel):
    id: uuid.UUID


class SetupOut(BaseModel):
    """A setup's state and, once done, the checked `template`, its `summary` (the model's, plain text) and the dry
    run's `warnings`; once failed, the last check's `errors` and `template_draft`, the last answer's template. `usage`:
    every turn's tokens."""

    id: uuid.UUID
    state: State
    turn: int
    template: dict[str, Any] | None = None
    summary: str | None = None
    warnings: list[dict[str, Any]] | None = None
    errors: list[dict[str, Any]] | None = None
    template_draft: dict[str, Any] | None = None
    usage: TokenUsage


def _draft(history: list[dict[str, Any]]) -> dict[str, Any] | None:
    for entry in reversed(history):
        answer: object = entry.get("answer")
        if isinstance(answer, dict):
            template = cast(dict[str, object], answer).get("template")
            if isinstance(template, dict):
                return cast(dict[str, Any], template)
    return None


def _out(row: AiSetup) -> SetupOut:
    return SetupOut(
        id=row.id,
        state=row.state,  # type: ignore[arg-type]  # written only as `State`
        turn=row.turn,
        template=row.template,
        summary=row.summary,
        warnings=row.warnings,
        errors=row.errors,
        template_draft=_draft(row.history) if row.state == "failed" else None,
        usage=TokenUsage(input_tokens=row.input_tokens, output_tokens=row.output_tokens),
    )


def _not_found() -> NotFound:
    return NotFound("no such setup", code="ai.setup_not_found")


def _busy() -> InvalidState:
    return InvalidState("a setup of this organization is still queued or running", code="ai.setup_busy")


@setup_routes.post("/setup", status_code=202)
def start_setup(body: SetupIn, session: Session, scheduler: Public) -> SetupCreated:
    """Starts a setup (spec §3.1): stores the description with the caller's id and groups, and queues its first turn.
    The page polls `GET setup/{id}`. 409 `ai.not_configured` when setup isn't on; 409 `ai.setup_busy` while one of the
    organization's setups is queued or running (turns run earliest first, two at once in the whole instance: one
    organization's backlog held everyone else's back), counted against nothing. Counted against the setup throttle
    once, whatever its repairs."""
    session.authorize("tenant.admin")
    ai = ai_plugin(scheduler.plugins)
    found = effective(scheduler, ai, session.tenant_id)
    if found.provider is None or "setup" not in found.features:
        raise InvalidState("AI setup isn't on for this organization", code="ai.not_configured")
    with session.read() as s:
        if s.scalar(select(AiSetup.id).where(AiSetup.state.in_(RUNNING)).limit(1)) is not None:
            raise _busy()
    check_limits(
        scheduler,
        session.tenant_id,
        session.user.id,
        "setup",
        throttle=found.throttle["setup"],
        ceiling=found.ceiling,
        own_key=found.own_key,
    )
    now = scheduler.clock()
    try:
        return _store(session, body, now)
    except IntegrityError:  # another of the organization's setups started meanwhile (the database holds one)
        raise _busy() from None


def _store(session: SchedulerSession, body: SetupIn, now: datetime) -> SetupCreated:
    with session.write() as s:
        row = AiSetup(
            id=uuid.uuid4(),
            tenant_id=session.tenant_id,
            user_id=session.user.id,
            groups=list(session.user.groups),
            description=body.description,
            locale=body.locale,
            samples=body.samples,
            state="queued",
            turn=1,
            history=[],
            input_tokens=0,
            output_tokens=0,
            created_at=now,
            updated_at=now,
        )
        s.add(row)
        s.flush()
        queue(s, KIND, {"setup": str(row.id), "turn": 1})
        return SetupCreated(id=row.id)


def _own(s: Any, setup_id: uuid.UUID, user_id: str) -> AiSetup:
    row = s.scalar(select(AiSetup).where(AiSetup.id == setup_id, AiSetup.user_id == user_id))
    if row is None:
        raise _not_found()
    return row


@setup_routes.get("/setup/{setup_id}")
def get_setup(setup_id: uuid.UUID, session: Session) -> SetupOut:
    """The caller's own setup; 404 `ai.setup_not_found` for anyone else's, and once it's pruned."""
    with session.read() as s:
        return _out(_own(s, setup_id, session.user.id))


@setup_routes.delete("/setup/{setup_id}", status_code=204)
def delete_setup(setup_id: uuid.UUID, session: Session) -> Response:
    """Cancels and forgets the caller's own setup: a turn running meanwhile finishes and writes nothing."""
    with session.write() as s:
        _own(s, setup_id, session.user.id)
        s.execute(delete(AiSetup).where(AiSetup.id == setup_id).execution_options(synchronize_session=False))
    return Response(status_code=204)
