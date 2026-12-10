"""Removing a person removes what the plugin keeps of them (M9 spec §2.8; the part A review, finding 12): their
throttle counts, their name on the organization's settings, and their setups (part B). Other people's, and other
organizations', stay."""

from sqlalchemy import select

from open_scheduler.storage import Database
from open_scheduler_ai.limits import check_limits
from open_scheduler_ai.models import AiSetting, AiSetup, AiThrottle
from open_scheduler_ai.settings import OrganizationChange, update_organization
from open_scheduler_ai.testing import FakeProvider

from .helpers import call, client_for, own_key


def test_purging_a_person_removes_their_counts_and_their_name(db: Database) -> None:
    with client_for(db) as env:
        for tenant, user in (("acme", "bob"), ("acme", "carol"), ("globex", "bob")):
            check_limits(env.scheduler, tenant, user, "booking", throttle=20, ceiling=2_000_000)
        update_organization(env.scheduler, env.ai, "acme", OrganizationChange(mode="off"), by="bob")
        answer = env.client.delete("/v1/users", params={"id": "bob"})
        assert answer.status_code in (200, 204), answer.text
        with env.scheduler.system_read() as s:
            left = {(row.tenant_id, row.user_id) for row in s.scalars(select(AiThrottle))}
        assert left == {("acme", "carol"), ("globex", "bob")}
        with db.session("acme") as s:
            assert s.scalars(select(AiSetting.updated_by)).one() is None


def test_purging_a_person_removes_their_setups(db: Database) -> None:
    with client_for(db, fake=FakeProvider(replies=[{"template": {}, "summary": "s"}])) as env:
        env.hooks.admins |= {"bob", "carol"}
        mine: dict[tuple[str, str], str] = {}
        for tenant, user in (("acme", "bob"), ("acme", "carol"), ("globex", "bob")):
            headers = {"X-Tenant": tenant, "X-User": user}
            call(env.client, "PUT", "/settings", own_key(), status=200, headers=headers)
            made = call(env.client, "POST", "/setup", {"description": "A lab"}, status=202, headers=headers)
            mine[(tenant, user)] = made["id"]
        answer = env.client.delete("/v1/users", params={"id": "bob"})
        assert answer.status_code in (200, 204), answer.text
        with env.scheduler.db.engine.connect() as connection:  # every tenant's
            kept = {str(found) for found in connection.scalars(select(AiSetup.__table__.c.id))}
        assert kept == {mine[("acme", "carol")], mine[("globex", "bob")]}
