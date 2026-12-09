"""`AppHooks.tenant_locale` (M8 part C plan, decision 14): the library writes a tenant's texts, such as a carry-over
grant's note, in its organization's language; none chosen, the instance tenant and unknown ids leave it to the
engine's `OPEN_SCHEDULER_LOCALE`."""

import uuid
from dataclasses import replace

from open_scheduler.hooks import TenantLocale
from open_scheduler.storage import Database
from open_scheduler_app.hooks import INSTANCE_TENANT, AppHooks
from open_scheduler_app.org_settings import organization_settings, store_settings
from open_scheduler_app.storage import OrganizationRow, writing

from .conftest import FakeClock
from .helpers import make_organization, make_user


def test_the_organizations_language_is_the_tenants(database: Database, clock: FakeClock) -> None:
    alice = make_user(database, clock, "alice@acme.example", "Alice")
    acme = make_organization(database, clock, "Acme", alice).id
    hooks = AppHooks(database)
    assert isinstance(hooks, TenantLocale)
    assert hooks.tenant_locale(str(acme)) is None  # none chosen
    with writing(database) as s:
        row = s.get(OrganizationRow, acme)
        assert row is not None
        store_settings(row, replace(organization_settings(row), language="de"))
    assert hooks.tenant_locale(str(acme)) == "de"
    assert hooks.tenant_locale(INSTANCE_TENANT) is None
    assert hooks.tenant_locale(str(uuid.uuid4())) is None
