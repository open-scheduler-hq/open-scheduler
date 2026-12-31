"""`POST /v1/plugins/ai/bookings/propose` (M9 spec §4): the person's text, read by
the model with what they may book, becomes a draft the booking form opens, checked as them. Nothing is saved; no
read or write is open across the provider's call."""

import uuid
from datetime import datetime
from typing import Annotated, Any
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ConfigDict, StringConstraints

from open_scheduler.api.problems import BUSY_RETRY_SECONDS, CONFLICT_RETRY_SECONDS
from open_scheduler.errors import InvalidState, Unprocessable
from open_scheduler.plugins import Public, Session, router
from open_scheduler.schemas import LocaleTag
from open_scheduler.service import SchedulerSession
from open_scheduler.storage import database_busy, write_conflict

from ..calls import call
from ..messages import MESSAGES
from ..plugin import ai_plugin
from ..settings import effective
from ..usage_out import TokenUsage
from .check import CheckItem, CheckOut, check_draft
from .context import BookingContext, booking_context
from .draft import Draft, ModelQuestion, Unclear, make_draft
from .prompt import booking_request

__all__ = ["ChoiceOut", "DraftOut", "LabelsOut", "ProposeIn", "ProposeOut", "booking_routes", "draft_out"]

booking_routes = router()


class ProposeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    workspace_id: uuid.UUID
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]
    locale: LocaleTag = "en"


class DraftAllocationOut(BaseModel):
    """`amount` left out: the type's default (never null, which would book the whole capacity). The route leaves
    out what isn't set, so an absent amount stays absent."""

    resource_id: str
    amount: float | None = None


class DraftOut(BaseModel):
    """What the booking form's `draft` takes, times with the workspace's offset."""

    booking_type_id: str
    resources: list[DraftAllocationOut]
    start: datetime
    end: datetime
    description: str | None
    fields: dict[str, Any]
    tentative: bool
    rule: str | None


class LabelsOut(BaseModel):
    booking_type: str
    granularity: str
    resources: dict[str, str]


class ChoiceOut(BaseModel):
    label: str
    text: str


class ProposeOut(BaseModel):
    """A draft with its labels and check, or a question with its choices (sent back appended to the text)."""

    draft: DraftOut | None
    labels: LabelsOut | None
    check: CheckOut | None
    question: str | None
    choices: list[ChoiceOut]
    usage: TokenUsage


def _unclear(reason: str, locale: str) -> Unprocessable:
    texts = MESSAGES.get(locale.split("-")[0].lower(), MESSAGES["en"])
    text = texts[f"ai.booking_unclear_{reason}"]
    return Unprocessable(
        f"the AI's answer can't be a booking: {reason}",
        code="ai.booking_unclear",
        params={"reason": reason, "text": text},
    )


def draft_out(draft: Draft, context: BookingContext) -> tuple[DraftOut, LabelsOut]:
    zone = ZoneInfo(context.workspace.time_zone)
    kind = context.type(draft.booking_type_id)
    assert kind is not None  # make_draft chose it from the context
    names = {r.id: r.name for r in context.resources}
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
    labels = LabelsOut(
        booking_type=kind.name,
        granularity=kind.granularity,
        resources={str(r["resource_id"]): names[str(r["resource_id"])] for r in draft.resources},
    )
    return out, labels


@booking_routes.post("/bookings/propose", response_model_exclude_unset=True)
def propose_booking(body: ProposeIn, session: Session, scheduler: Public) -> ProposeOut:
    """A draft for the person's text (spec §4.1), checked as them; or a question. 403 without `workspace.book`, 404
    for a workspace the organization hasn't, 409 `ai.not_configured` unless booking is on, 422 `ai.booking_unclear`
    for an answer the server can't make a draft of, the limits' 429s and the provider's errors."""
    ai = ai_plugin(scheduler.plugins)
    found = effective(scheduler, ai, session.tenant_id)
    context = booking_context(
        session,
        body.workspace_id,
        body.text,
        private_types=found.private_types,
        now=scheduler.clock(),
        locale=body.locale,
    )
    if found.provider is None or "booking" not in found.features:
        raise InvalidState("AI booking isn't on for this organization", code="ai.not_configured")
    answer = call(
        scheduler,
        ai,
        found,
        tenant_id=session.tenant_id,
        user_id=session.user.id,
        feature="booking",
        request=booking_request(context, body.text, body.locale),
    )
    usage = TokenUsage(input_tokens=answer.usage.input_tokens, output_tokens=answer.usage.output_tokens)
    result = make_draft(answer.data, context)
    if isinstance(result, Unclear):
        raise _unclear(result.reason, body.locale)
    if isinstance(result, ModelQuestion):
        choices = [ChoiceOut(label=c.label, text=c.text) for c in result.choices]
        return ProposeOut(draft=None, labels=None, check=None, question=result.text, choices=choices, usage=usage)
    draft, labels = draft_out(result, context)
    return ProposeOut(
        draft=draft, labels=labels, check=_checked(session, result), question=None, choices=[], usage=usage
    )


def _checked(session: SchedulerSession, draft: Draft) -> CheckOut:
    """The draft's check. The model's answer is paid for, so when the database is too busy for the dry run, or ended it
    for another write, the draft comes back all the same, with that as its check's error: saving it checks it anyway."""
    try:
        return check_draft(session, draft)
    except Exception as error:
        if database_busy(error):
            code, wait = "database.busy", BUSY_RETRY_SECONDS
        elif write_conflict(error):
            code, wait = "database.conflict", CONFLICT_RETRY_SECONDS
        else:
            raise
        later = CheckItem(code=code, path=[], params={"retry_after": wait})
        return CheckOut(ok=False, warnings=[], usage=[], errors=[later])
