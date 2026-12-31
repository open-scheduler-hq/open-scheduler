"""Housekeeping: `housekeeping(state)`, run every ten minutes on a thread of its own by the
serving process and by `app worker`. It finishes a start the database wasn't ready for, and once an hour removes
ended sessions, codes used or ended more than a day ago, queued emails older than a week (part E: the worker sent or
gave up on them long before), and throttle rows that count nothing any more."""

import logging
import threading
from datetime import timedelta
from typing import Final

from sqlalchemy import delete, or_

from .errors import StartError
from .organizations import delete_pending_tenants, forget_pending_accounts
from .setup import log_setup_code, setup_required
from .start import finish_start
from .state import AppState
from .storage import EmailRow, OneTimeCodeRow, SessionRow, writing

__all__ = ["CLEAN_EVERY", "THREAD_NAME", "TICK", "Housekeeper", "housekeeping"]

TICK: Final = timedelta(minutes=10)
CLEAN_EVERY: Final = timedelta(hours=1)
CODES_KEPT: Final = timedelta(days=1)
EMAILS_KEPT: Final = timedelta(days=7)
THREAD_NAME: Final = "open-scheduler-app housekeeping"
_log: Final = logging.getLogger("open_scheduler_app.housekeeping")


def housekeeping(state: AppState) -> bool:
    """One round: whether it cleaned up (at most once an hour, and only once the app started)."""
    if not state.ready:
        try:
            reason = finish_start(state)
        except StartError as error:
            reason = str(error)
        if reason is not None:
            if reason != state.started.refused:
                state.started.refused = reason
                _log.warning("the app isn't ready (%s): run `open-scheduler app migrate`", reason)
            return False
    code = state.started.setup_code
    if code is not None:
        if setup_required(state.database):
            log_setup_code(state.settings.public_url, code)
        else:
            state.started.setup_code = None
    now = state.clock.now()
    last = state.started.cleaned_at
    if last is not None and now - last < CLEAN_EVERY:
        return False
    state.started.cleaned_at = now
    with writing(state.database) as s:
        s.execute(
            delete(SessionRow)
            .where(or_(SessionRow.ends_at <= now, SessionRow.last_seen_at <= now - state.settings.session_idle))
            .execution_options(synchronize_session=False)
        )
        s.execute(
            delete(OneTimeCodeRow)
            .where(or_(OneTimeCodeRow.used_at <= now - CODES_KEPT, OneTimeCodeRow.ends_at <= now - CODES_KEPT))
            .execution_options(synchronize_session=False)
        )
        s.execute(
            delete(EmailRow)
            .where(EmailRow.created_at <= now - EMAILS_KEPT)
            .execution_options(synchronize_session=False)
        )
    state.throttle.prune()
    delete_pending_tenants(state)  # deleted organizations' tenants (M10 spec §3.14)
    forget_pending_accounts(state)  # and who left while the library couldn't forget them
    return True


class Housekeeper:
    """Runs `housekeeping(state)` every `every` on a daemon thread until `stop()`; a round that fails is logged."""

    def __init__(self, state: AppState, every: timedelta = TICK) -> None:
        self._state = state
        self._every = every.total_seconds()
        self._stopping = threading.Event()
        self._thread = threading.Thread(target=self._run, name=THREAD_NAME, daemon=True)

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        self._stopping.set()
        self._thread.join(timeout=10)

    def _run(self) -> None:
        while not self._stopping.wait(self._every):
            try:
                housekeeping(self._state)
            except Exception:
                _log.exception("a round of housekeeping failed")
