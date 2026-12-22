"""Done-when 10 (M10 spec §1.4, §8.3), "Samples apart": a real organization with all three products and data of its
own makes "Try it with sample data". The sample organization gets the samples; the real one gets no row in any table,
the library's, its plugins' or the app's; deleting the sample organization leaves every row of the real one as it was.

A row is the real organization's when its `tenant_id` (the library and its plugins) or its `organization_id` (the
app) is the real organization's id. Sign-ins aren't the organization's data: a session moves to the sample by design
(§8.3), and each request of these tests signs in anew, so `osa_session` is left out."""

import uuid
from typing import Any

from sqlalchemy import Table, select

from open_scheduler.storage import Base as LibraryBase
from open_scheduler_app.storage.models import Base as AppBase

from .conftest import World
from .test_products_off import ANSWERS, PLANNING, Company

APP = "/api/app/v1"
SIGN_INS = {"osa_session"}


def _whose(table: Table, organization: uuid.UUID) -> Any:
    """The condition that picks the organization's rows of `table`; None for a table without such a column."""
    if "tenant_id" in table.c:
        return table.c.tenant_id == str(organization)
    if "organization_id" in table.c:
        return table.c.organization_id == organization
    return None


def rows_of(world: World, organization: uuid.UUID) -> dict[str, list[str]]:
    """Every row of the organization, by table, each as the text of its values, in order: a table without one is
    left out."""
    found: dict[str, list[str]] = {}
    tables = [*LibraryBase.metadata.sorted_tables, *AppBase.metadata.sorted_tables]
    with world.database.engine.connect() as connection:
        for table in tables:
            whose = _whose(table, organization)
            if whose is None or table.name in SIGN_INS:
                continue
            rows = sorted(repr(tuple(row)) for row in connection.execute(select(table).where(whose)))
            if rows:
                found[table.name] = rows
    return found


def counts(rows: dict[str, list[str]]) -> dict[str, int]:
    return {table: len(found) for table, found in rows.items()}


def names(company: Company, organization: uuid.UUID, path: str, key: str = "items") -> set[str]:
    session = company.world.sign_in(company.admin, organization)
    answer = company.world.call("GET", f"/api/v1{path}", session=session, organization=organization)
    assert answer.status_code == 200, answer.text
    return {str(item["name"]) for item in answer.json()[key]}


def test_the_sample_organization_makes_no_row_in_the_real_one_and_goes_without_touching_it(world: World) -> None:
    world.settings("instance", {"organization_creation": "everyone"})  # so Acme's admin may make the sample
    acme = Company(world)
    world.state.scheduler.run_due_jobs()
    before = rows_of(world, acme.id)
    assert {"os_booking", "os_resource", "osp_products_location", "osa_product"} <= before.keys(), sorted(
        counts(before).items()
    )

    made = world.call(
        "POST", f"{APP}/sample-organization", {"language": "en"}, session=world.sign_in(acme.admin, acme.id)
    )
    assert made.status_code == 201, made.text
    sample = uuid.UUID(made.json()["id"])
    world.state.scheduler.run_due_jobs()
    assert rows_of(world, acme.id) == before, (counts(before), counts(rows_of(world, acme.id)))

    # The samples are in the sample organization, and none of them in the real one, by name.
    sample_people = names(acme, sample, "/plugins/products/people")
    planning = acme.workspaces[PLANNING]
    sample_projects = names(acme, sample, "/plugins/products/planning", "projects")
    assert len(sample_people) >= 8 and len(sample_projects) == 3
    assert names(acme, acme.id, "/resources?limit=500") & sample_people == set()
    assert names(acme, acme.id, f"/booking-types?workspace_id={planning}&limit=500") & sample_projects == set()
    assert len(rows_of(world, sample)) > len(ANSWERS)

    session = world.sign_in(acme.admin, sample)
    deleted = world.call("DELETE", f"{APP}/organizations/{sample}", {"name": "Sample company"}, session=session)
    assert deleted.status_code == 204, deleted.text
    world.state.scheduler.run_due_jobs()
    assert rows_of(world, sample) == {}
    assert rows_of(world, acme.id) == before, (counts(before), counts(rows_of(world, acme.id)))
