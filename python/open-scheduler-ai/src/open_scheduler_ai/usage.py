"""Use counts (M9 spec §2.7): requests, tokens as the provider reported them, and errors, per organization, day,
feature and key. No prompt or answer is kept. The use of an organization's own key is its own: the organization sees
it, the instance's admin never does (CLAUDE.md §5: never metered)."""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, date
from typing import cast

from sqlalchemy import Table, select
from sqlalchemy.dialects import postgresql, sqlite

from open_scheduler.service import Scheduler

from .models import AiUsage
from .providers.base import Usage

__all__ = ["MonthUse", "first_month", "record_usage", "tenant_usage", "usage_by_tenant"]

_USAGE = cast("Table", AiUsage.__table__)


@dataclass(frozen=True)
class MonthUse:
    month: str  # YYYY-MM
    feature: str
    requests: int
    input_tokens: int
    output_tokens: int
    errors: int


def record_usage(
    scheduler: Scheduler,
    tenant_id: str,
    feature: str,
    usage: Usage | None,
    *,
    error: bool,
    own_key: bool = False,
    wait: float | None = None,
) -> None:
    """Adds one request (and its tokens, and an error if it failed) to today's count of the key it ran on (`own_key`:
    the organization's own), in a transaction of its own; `wait` as `Database.system_write`'s."""
    day = scheduler.clock().astimezone(UTC).date()
    tokens_in = usage.input_tokens if usage else 0
    tokens_out = usage.output_tokens if usage else 0
    failed = 1 if error else 0
    db = scheduler.db
    dialect = postgresql if db.dialect_name == "postgresql" else sqlite
    insert = dialect.insert(_USAGE).values(
        tenant_id=tenant_id,
        day=day,
        feature=feature,
        own_key=own_key,
        requests=1,
        input_tokens=tokens_in,
        output_tokens=tokens_out,
        errors=failed,
    )
    upsert = insert.on_conflict_do_update(
        index_elements=[_USAGE.c.tenant_id, _USAGE.c.day, _USAGE.c.feature, _USAGE.c.own_key],
        set_={
            "requests": _USAGE.c.requests + 1,
            "input_tokens": _USAGE.c.input_tokens + tokens_in,
            "output_tokens": _USAGE.c.output_tokens + tokens_out,
            "errors": _USAGE.c.errors + failed,
        },
    )
    with db.system_write(wait=wait) as connection:
        connection.execute(upsert)


def first_month(today: date, months: int) -> date:
    """The first day of the month `months - 1` months before `today`'s."""
    index = today.year * 12 + today.month - 1 - (months - 1)
    return date(index // 12, index % 12 + 1, 1)


def _months(scheduler: Scheduler, tenant_id: str | None, months: int) -> list[tuple[str, MonthUse]]:
    """With `tenant_id`, that organization's use on either key; without, every organization's on the instance's."""
    since = first_month(scheduler.clock().astimezone(UTC).date(), months)
    rows: Sequence[AiUsage]
    with scheduler.system_read() as s:
        statement = select(AiUsage).where(AiUsage.day >= since)
        if tenant_id is not None:
            statement = statement.where(AiUsage.tenant_id == tenant_id)
        else:
            statement = statement.where(AiUsage.own_key.is_(False))
        rows = s.scalars(statement).all()
    sums: dict[tuple[str, str, str], list[int]] = {}
    for row in rows:
        key = (row.tenant_id, f"{row.day:%Y-%m}", row.feature)
        found = sums.setdefault(key, [0, 0, 0, 0])
        found[0] += row.requests
        found[1] += row.input_tokens
        found[2] += row.output_tokens
        found[3] += row.errors
    return [
        (tenant, MonthUse(month, feature, *values))
        for (tenant, month, feature), values in sorted(
            sums.items(), key=lambda item: (item[0][0], item[0][1], item[0][2])
        )
    ]


def tenant_usage(scheduler: Scheduler, tenant_id: str, months: int) -> list[MonthUse]:
    """The organization's counts per month and feature, this month and the `months - 1` before it, on either key."""
    return [use for _, use in _months(scheduler, tenant_id, months)]


def usage_by_tenant(scheduler: Scheduler, months: int) -> dict[str, list[MonthUse]]:
    """Every organization's counts on the instance's key, for the instance's admin (spec §2.7); never the use of an
    organization's own key."""
    found: dict[str, list[MonthUse]] = {}
    for tenant, use in _months(scheduler, None, months):
        found.setdefault(tenant, []).append(use)
    return found
