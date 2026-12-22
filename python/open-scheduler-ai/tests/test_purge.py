"""Removing a person removes what the plugin keeps of them (M9 spec §2.8): their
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
            env.scheduler.run_due_jobs()  # an organization's setups run one at a time
        answer = env.client.delete("/v1/users", params={"id": "bob"})
        assert answer.status_code in (200, 204), answer.text
        with env.scheduler.db.engine.connect() as connection:  # every tenant's
            kept = {str(found) for found in connection.scalars(select(AiSetup.__table__.c.id))}
        assert kept == {mine[("acme", "carol")], mine[("globex", "bob")]}


def test_deleting_an_organization_removes_every_row_of_it_and_keeps_the_others(db: Database) -> None:
    """M10 spec §3.14: the same people and settings in two organizations; deleting one leaves the other's whole, and
    the instance's settings."""
    from sqlalchemy import func

    from open_scheduler_ai.models import AiInstance, AiProposal, AiUsage

    tables = (AiSetting, AiSetup, AiThrottle, AiProposal, AiUsage)

    def rows(tenant: str) -> dict[str, int]:
        with db.engine.connect() as connection:
            return {
                model.__tablename__: connection.scalar(
                    select(func.count()).select_from(model).where(model.tenant_id == tenant)
                )
                or 0
                for model in tables
            }

    with client_for(
        db, fake=FakeProvider(replies=[{"template": {}, "summary": "s"}, {"template": {}, "summary": "s"}])
    ) as env:
        env.hooks.admins |= {"bob"}
        for tenant in ("acme", "globex"):
            headers = {"X-Tenant": tenant, "X-User": "bob"}
            call(env.client, "PUT", "/settings", own_key(), status=200, headers=headers)
            call(env.client, "POST", "/setup", {"description": "A lab"}, status=202, headers=headers)
            check_limits(env.scheduler, tenant, "bob", "booking", throttle=20, ceiling=2_000_000)
        before = rows("globex")
        with db.engine.connect() as connection:
            instance = connection.scalar(select(func.count()).select_from(AiInstance))
        assert all(rows("acme")[name] for name in ("osp_ai_setting", "osp_ai_setup", "osp_ai_throttle"))
        report = env.scheduler.delete_tenant("acme")
        assert rows("acme") == dict.fromkeys(rows("acme"), 0)
        assert rows("globex") == before
        assert report.plugins["ai"] >= 3
        with db.engine.connect() as connection:  # the instance's settings are of no tenant
            assert connection.scalar(select(func.count()).select_from(AiInstance)) == instance
