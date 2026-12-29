"""A setup's turns (M9 spec §3.1, §3.3): each turn is one job of `ai.setup_turn`, in the
tenant's lane `ai:setup`, so an organization's setups run one at a time, and at most `MAX_RUNNING` turns run at once in
the whole instance.

A turn claims its row with one conditional update (`queued`/`repairing` → `writing` for its turn) and runs only when
that changed the row; a job that finds the row `writing` or `checking` never asks the model again (`_leave_alone`).
Every later write is conditional the same way, so a cancelled (deleted) or finished setup is never written. No
transaction is open during the provider's call or the dry run. A turn doesn't raise: what it doesn't expect ends the
setup with `ai.setup_failed`, and the log gets the exception's type only.

A database that another write keeps busy is the exception. A turn that can't begin for it is put off by a minute, as
any job is. Once the model was asked, its answer is paid for: the turn tries to check and keep it for five minutes
(`record`), also after its job's lease ran out. If that isn't enough, the setup ends as after a crash."""

import logging
import uuid
from collections.abc import Sequence
from datetime import timedelta
from typing import Any, Final, cast

from sqlalchemy import Engine, delete, or_, select, update

from open_scheduler.errors import Forbidden, SchedulerError
from open_scheduler.hooks import User
from open_scheduler.plugins import JobKind, Running, Schedule, queue
from open_scheduler.service.jobs import record
from open_scheduler.storage import database_busy

from ..calls import call
from ..errors import AiProblem
from ..models import AiSetup
from ..plugin import ai_plugin
from ..providers.base import Usage
from ..settings import effective
from .checks import Checked, Failed, check_answer, error
from .prompt import MAX_ERRORS, setup_request

__all__ = ["KIND", "MAX_RUNNING", "PRUNE", "RUNNING", "TURNS", "prune_schedule", "setup_prune", "setup_turn"]

_log = logging.getLogger("open_scheduler_ai")

KIND: Final = "ai.setup_turn"
PRUNE: Final = "ai.setup_prune"
ENDED_KEPT: Final = timedelta(hours=1)
"""How long a setup that ended is kept, for the page to read it (decision 13)."""
MADE_KEPT: Final = timedelta(days=1)
"""How long any setup is kept: one that never ended (its worker gone, say) goes then."""
TURNS: Final = 3
"""A setup's turns at most: the first and two repairs (spec §3.3)."""
MAX_RUNNING: Final = 2
"""How many turns run at once in the whole instance: a turn waits on the provider for up to minutes, and the rest of a
worker's threads (4) stay with email and webhooks, however many organizations set up at once."""
LEFT_ALONE: Final = timedelta(minutes=2)
"""How long a turn that another job had begun may stay as it is before the setup ends. A thread that still holds an
answer needs only a free database, which it tries every second, or the end of its checks."""
RUNNING: Final = frozenset({"queued", "writing", "checking", "repairing"})
_WAITING: Final = ("queued", "repairing")
_BUSY: Final = ("writing", "checking")
_MESSAGE: Final = 300


class _Turn:
    def __init__(self, running: Running) -> None:
        payload = running.job.payload
        self.running = running
        self.scheduler = running.scheduler
        self.tenant_id = running.job.tenant_id
        self.id = uuid.UUID(str(payload["setup"]))
        self.turn = int(payload["turn"])

    def _now(self) -> Any:
        return self.scheduler.clock()

    def move(self, before: Sequence[str], *, then: int | None = None, **values: Any) -> bool:
        """`_move`, tried again while another write holds the database: the model's answer is paid for."""
        return record(lambda: self._move(before, then=then, **values))

    def _move(self, before: Sequence[str], *, then: int | None = None, **values: Any) -> bool:
        """Set `values` on the row if it is still at this turn in one of the states `before`; with `then`, queue that
        turn in the same write. Whether it changed the row."""
        with self.running.session.write() as s:
            changed = s.execute(
                update(AiSetup)
                .where(
                    AiSetup.id == self.id,
                    AiSetup.tenant_id == self.tenant_id,
                    AiSetup.turn == self.turn,
                    AiSetup.state.in_(before),
                )
                .values(**values)
                .execution_options(synchronize_session=False)
            )
            moved = getattr(changed, "rowcount", 0) == 1
            if moved and then is not None:
                queue(s, KIND, {"setup": str(self.id), "turn": then})
            return moved

    def fail(self, errors: list[dict[str, Any]], usage: Usage | None = None, history: list[Any] | None = None) -> None:
        values: dict[str, Any] = {"state": "failed", "errors": errors, "finished_at": self._now()}
        if history is not None:
            values["history"] = history
        self.move((*_WAITING, *_BUSY), **values, **_tokens(usage))

    def _leave_alone(self) -> None:
        """Another job has begun this turn, unless the setup is over or gone. Its worker died, or its thread still holds
        the model's answer and waits for the database: the job's lease ran out meanwhile, or the job was put off. Both
        look the same from here, so the turn gets `LEFT_ALONE` to go on, and another job then looks again. If it's
        still where it was, nobody is at it any more: the setup ends with `ai.timeout`."""
        with self.running.session.write() as s:
            found = select(AiSetup.state).where(AiSetup.id == self.id, AiSetup.turn == self.turn)
            state = s.scalar(found.where(AiSetup.state.in_(_BUSY)))
            if state is None:
                return
            if self.running.job.payload.get("seen") != state:
                again = {"setup": str(self.id), "turn": self.turn, "seen": state}
                queue(s, KIND, again, run_at=self._now() + LEFT_ALONE)
            else:
                self._move((state,), state="failed", errors=[error("ai.timeout")], finished_at=self._now())

    def run(self) -> None:
        if not self._move(_WAITING, state="writing"):
            self._leave_alone()
            return
        with self.running.session.read() as s:
            row = s.scalar(select(AiSetup).where(AiSetup.id == self.id))
            if row is None:
                return
            s.expunge(row)
        person = User(id=row.user_id, groups=tuple(row.groups))
        try:
            with self.scheduler.session(self.tenant_id, person) as session:
                session.authorize("tenant.admin")  # a person who lost it spends nothing
        except Forbidden as refused:
            self.fail([error(refused.code)])
            return
        ai = ai_plugin(self.scheduler.plugins)
        found = effective(self.scheduler, ai, self.tenant_id)
        if found.provider is None or "setup" not in found.features:
            self.fail([error("ai.not_configured")])
            return
        history = [(entry.get("answer"), entry.get("errors", [])) for entry in row.history]
        request = setup_request(
            row.description,
            row.locale,
            row.samples,
            history,
            plugins=self.scheduler.plugins,
            deadline=ai.environment.turn_seconds,
        )
        try:
            answer = call(
                self.scheduler,
                ai,
                found,
                tenant_id=self.tenant_id,
                user_id=row.user_id,
                feature="setup",
                request=request,
                for_admin=True,  # its message goes to the server's log below, never to the row
                throttled=False,
            )
        except AiProblem as problem:
            message = problem.params.get("message")
            if message:
                _log.warning("ai setup turn %d failed: %s: %s", self.turn, problem.code, str(message)[:_MESSAGE])
            if problem.code == "ai.bad_answer":  # not one JSON object: repaired like any failed check
                self.repair(row, None, [error("ai.bad_answer")], problem.usage, final=False)
            else:
                self.fail([error(problem.code)], problem.usage)
            return
        except SchedulerError as refused:  # the ceiling, or settings changed meanwhile
            self.fail([error(refused.code)])
            return
        if not self.move(("writing",), state="checking"):
            return

        def check() -> Checked | Failed:
            with self.scheduler.session(self.tenant_id, person) as session:
                return check_answer(answer.data, person=session, locale=row.locale, samples=row.samples)

        outcome = record(check)
        if isinstance(outcome, Checked):
            self.move(
                ("checking",),
                state="done",
                template=outcome.template,
                summary=outcome.summary,
                warnings=outcome.warnings,
                finished_at=self._now(),
                **_tokens(answer.usage),
            )
            return
        self.repair(row, answer.data, outcome.errors, answer.usage, final=outcome.final)

    def repair(
        self, row: AiSetup, data: object, errors: list[dict[str, Any]], usage: Usage | None, *, final: bool
    ) -> None:
        """A turn whose answer failed: kept in the history; the next turn queued, unless this was the last turn or no
        repair can help."""
        errors = errors[:MAX_ERRORS]
        kept: dict[str, Any] | None = cast(dict[str, Any], data) if isinstance(data, dict) else None
        history: list[dict[str, Any]] = [*row.history, {"answer": kept, "errors": errors}]
        if final or self.turn >= TURNS:
            self.fail(errors, usage, history)
            return
        self.move(
            _BUSY,
            then=self.turn + 1,
            state="repairing",
            turn=self.turn + 1,
            history=history,
            **_tokens(usage),
        )


def _tokens(usage: Usage | None) -> dict[str, Any]:
    if usage is None:
        return {}
    return {
        "input_tokens": AiSetup.input_tokens + usage.input_tokens,
        "output_tokens": AiSetup.output_tokens + usage.output_tokens,
    }


def _run(running: Running) -> None:
    turn = _Turn(running)
    try:
        turn.run()
    except Exception as failure:  # not raised out of the job: the setup ends, and the next turn never runs twice
        if database_busy(failure):
            raise  # nor can the end be written now: the job is put off, and begins the turn or ends it then
        _log.warning("ai setup turn %d failed: %s", turn.turn, type(failure).__name__)
        turn.fail([error("ai.setup_failed")])


setup_turn: Final = JobKind(name=KIND, run=_run, retries=(), lane=lambda payload: "setup", max_running=MAX_RUNNING)
"""Each turn of a setup; a failed attempt isn't run again (the turn itself ends the setup)."""


def _prune(running: Running) -> None:
    """The tenant's setups that ended more than `ENDED_KEPT` ago, and any made more than `MADE_KEPT` ago, go."""
    now = running.scheduler.clock()
    with running.session.write() as s:
        s.execute(
            delete(AiSetup)
            .where(
                AiSetup.tenant_id == running.job.tenant_id,
                or_(AiSetup.finished_at < now - ENDED_KEPT, AiSetup.created_at < now - MADE_KEPT),
            )
            .execution_options(synchronize_session=False)
        )


def _with_setups(engine: Engine) -> list[str]:
    """The tenants that have setups, workspaces or not (a first setup comes before any workspace)."""
    with engine.connect() as connection:
        return list(connection.scalars(select(AiSetup.__table__.c.tenant_id).distinct()))


setup_prune: Final = JobKind(name=PRUNE, run=_prune)
prune_schedule: Final = Schedule(PRUNE, PRUNE, "PT15M", tenants=_with_setups)
