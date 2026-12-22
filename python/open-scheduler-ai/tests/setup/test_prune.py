"""Setups are kept for a while, then pruned: every quarter hour, rows that ended more than an
hour ago and rows created more than a day ago go, for every tenant that has any, workspaces or not."""

import uuid
from datetime import timedelta

from sqlalchemy import select

from open_scheduler.storage import Database
from open_scheduler_ai.models import AiSetup
from open_scheduler_ai.testing import FakeProvider

from ..helpers import ADMIN, Env, call, client_for, own_key
from .test_setup import answer, start, workspaces


def left(env: Env) -> set[str]:
    with env.scheduler.db.engine.connect() as connection:  # every tenant's
        return {str(found) for found in connection.scalars(select(AiSetup.__table__.c.id))}


def test_an_hour_after_it_ends_a_setup_is_gone(db: Database) -> None:
    with client_for(db, fake=FakeProvider(replies=[answer()])) as env:
        call(env.client, "PUT", "/settings", own_key(), status=200)
        early = start(env)
        env.scheduler.run_due_jobs()
        env.clock.move(minutes=2)
        late = start(env)
        env.scheduler.run_due_jobs()
        env.clock.move(minutes=59)  # `early` ended 61 minutes ago, `late` 59
        env.scheduler.run_due_jobs()
        assert left(env) == {late}
        assert early not in left(env) and workspaces(env) == []  # a tenant without workspaces is pruned too


def test_a_day_after_it_was_made_a_setup_that_never_ended_is_gone(db: Database) -> None:
    with client_for(db, fake=FakeProvider()) as env:
        now = env.clock()
        rows = {  # an organization has one setup queued or running at a time
            "stuck": ("acme", now - timedelta(hours=25)),
            "recent": ("globex", now - timedelta(hours=23)),
        }
        ids: dict[str, uuid.UUID] = {}
        for name, (tenant, made) in rows.items():
            with db.session(tenant) as s, s.begin():
                row = AiSetup(
                    id=uuid.uuid4(),
                    tenant_id=tenant,
                    user_id=ADMIN,
                    groups=[],
                    description=name,
                    locale="en",
                    samples=False,
                    state="writing",
                    turn=1,
                    history=[],
                    input_tokens=0,
                    output_tokens=0,
                    created_at=made,
                    updated_at=made,
                )
                s.add(row)
                ids[name] = row.id
        env.scheduler.run_due_jobs()
        assert left(env) == {str(ids["recent"])}
