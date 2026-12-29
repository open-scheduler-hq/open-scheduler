"""Limits (M9 spec §2.6): requests per person, feature and window (ten minutes; a minute for MCP's tool calls), and
tokens per organization, key and day: on the instance's key the instance's ceiling (or the organization's, when
lower), on the organization's own key only the organization's own ceiling, if it set one (CLAUDE.md §5).

The throttle is counted before the call, in its own transaction, so a failed call still counts; the ceiling is read
from the use counts (`usage.py`), so a running request finishes and the next one is refused."""

from datetime import UTC, datetime, timedelta
from typing import Final, cast

from sqlalchemy import Table, delete, func, select
from sqlalchemy.dialects import postgresql, sqlite

from open_scheduler.errors import TooManyRequests
from open_scheduler.service import Scheduler
from open_scheduler.storage import database_busy

from .models import AiThrottle, AiUsage

__all__ = ["WINDOW", "check_limits", "check_throttle", "tokens_today"]

WINDOW: Final = timedelta(minutes=10)
_THROTTLE = cast("Table", AiThrottle.__table__)
_USAGE = cast("Table", AiUsage.__table__)


def _window(now: datetime, size: timedelta) -> datetime:
    """The start of the window `now` is in: windows of `size` (which divides a day) from midnight UTC."""
    at = now.astimezone(UTC)
    midnight = at.replace(hour=0, minute=0, second=0, microsecond=0)
    return midnight + (at - midnight) // size * size


def tokens_today(scheduler: Scheduler, tenant_id: str, *, own_key: bool = False) -> int:
    """The organization's tokens of the day on one key: the instance's, or with `own_key` its own."""
    today = scheduler.clock().astimezone(UTC).date()
    with scheduler.system_read() as s:
        total = s.scalar(
            select(func.coalesce(func.sum(_USAGE.c.input_tokens + _USAGE.c.output_tokens), 0)).where(
                _USAGE.c.tenant_id == tenant_id, _USAGE.c.day == today, _USAGE.c.own_key.is_(own_key)
            )
        )
    return int(total or 0)


def check_limits(
    scheduler: Scheduler,
    tenant_id: str,
    user_id: str,
    feature: str,
    *,
    throttle: int | None,
    ceiling: int | None,
    own_key: bool = False,
) -> None:
    """429 `ai.ceiling` when the organization used its tokens of the day on the key (`own_key`: its own), 429
    `ai.throttled` when this request passes the person's `throttle` for `feature` in the current ten minutes (it's
    counted either way). `throttle` None: the ceiling only (a setup's turns, counted once when the setup was asked
    for); `ceiling` None: none (an organization's own key, without a ceiling of its own)."""
    if ceiling is not None and tokens_today(scheduler, tenant_id, own_key=own_key) >= ceiling:
        tomorrow = datetime.combine(
            scheduler.clock().astimezone(UTC).date() + timedelta(days=1), datetime.min.time(), tzinfo=UTC
        )
        wait = max(1, int((tomorrow - scheduler.clock()).total_seconds()))
        raise TooManyRequests(
            "the organization used today's AI allowance", code="ai.ceiling", headers={"Retry-After": str(wait)}
        )
    if throttle is not None:
        check_throttle(scheduler, tenant_id, user_id, feature, throttle, WINDOW)


def check_throttle(
    scheduler: Scheduler,
    tenant_id: str,
    user_id: str,
    feature: str,
    limit: int,
    size: timedelta,
    *,
    wait: float | None = None,
) -> None:
    """Count this request against the person's `limit` for `feature` in the current window of `size`, and raise 429
    `ai.throttled`, with `Retry-After`, when it passes the limit; it's counted either way, in a transaction of its
    own. With `wait`, a request that may only read isn't held up by another write that holds SQLite's one write lock:
    after so many seconds it goes on uncounted, unless the requests counted so far are the limit already."""
    now = scheduler.clock()
    window = _window(now, size)
    db = scheduler.db
    dialect = postgresql if db.dialect_name == "postgresql" else sqlite
    insert = dialect.insert(_THROTTLE).values(
        tenant_id=tenant_id, user_id=user_id, feature=feature, window_start=window, count=1
    )
    upsert = insert.on_conflict_do_update(
        index_elements=[_THROTTLE.c.tenant_id, _THROTTLE.c.user_id, _THROTTLE.c.feature, _THROTTLE.c.window_start],
        set_={"count": _THROTTLE.c.count + 1},
    ).returning(_THROTTLE.c.count)
    mine = (_THROTTLE.c.tenant_id == tenant_id, _THROTTLE.c.user_id == user_id, _THROTTLE.c.feature == feature)
    try:
        with db.system_write(wait=wait) as connection:
            count = int(connection.execute(upsert).scalar_one())
            connection.execute(delete(_THROTTLE).where(*mine, _THROTTLE.c.window_start < window))
    except Exception as error:
        if wait is None or not database_busy(error):
            raise
        with db.engine.connect() as connection:
            counted = select(_THROTTLE.c.count).where(*mine, _THROTTLE.c.window_start == window)
            count = int(connection.scalar(counted) or 0) + 1
    if count > limit:
        wait = max(1, int((window + size - now).total_seconds()))
        raise TooManyRequests(
            "too many AI requests in a short time", code="ai.throttled", headers={"Retry-After": str(wait)}
        )
