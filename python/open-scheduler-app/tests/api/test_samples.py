"""The sample organization (M10 spec §8.3): one per installation, made by someone who may create organizations, with
every offered product and its sample data; the others see who to ask, never its id, unless they're its members."""

import threading
import uuid
from collections.abc import Iterator, Mapping
from decimal import Decimal
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import select

from open_scheduler.storage import Database
from open_scheduler_app import samples
from open_scheduler_app.org_settings import OrganizationSettings, organization_settings, store_settings
from open_scheduler_app.storage import (
    MembershipRow,
    OrganizationRow,
    ProductRow,
    SessionRow,
    SettingRow,
    reading,
    writing,
)

from ..conftest import FakeClock, Secrets
from ..product_plugin import Shelf, desk
from .conftest import World, make_world, problem
from .test_tokens import as_token, make_token

LEAVE = "products.leave"  # the built-in products plugin's, offered beside the test's
BUILT_IN = {LEAVE: True, "products.equipment": True, "products.planning": True, "products.gantt": True}
PATH = "/api/app/v1/sample-organization"
NOBODY = {"id": None, "member": False, "admins": [], "may_create": False, "offered": True, "incomplete": False}


class Flaky:
    """A product `setup` that fails the first `failures` times."""

    def __init__(self, failures: int) -> None:
        self.failures = failures

    def __call__(self, session: Any, workspace: Any, answers: Mapping[str, Any]) -> None:
        if self.failures:
            self.failures -= 1
            raise RuntimeError("the product's setup failed")


def world_with(
    plugins: list[object], database: Database, clock: FakeClock, tmp_path: Path, mp: pytest.MonkeyPatch, sec: Secrets
) -> Any:
    return make_world(database, clock, tmp_path / "data", mp, sec, plugins=plugins)


@pytest.fixture
def world(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, secrets: Secrets
) -> Iterator[World]:
    with world_with([Shelf(desk())], database, clock, tmp_path, monkeypatch, secrets) as made:
        yield made


class Place:
    """Alice, an instance admin, in Acme (its basics: Germany, Bavaria, Berlin's time); Bob, who may create
    organizations too; Carol, who may not."""

    def __init__(self, world: World) -> None:
        self.world = world
        self.alice = world.user("alice@x.example", "Alice", instance_admin=True)
        self.bob = world.user("bob@x.example", "Bob", instance_admin=True)
        self.carol = world.user("carol@x.example", "Carol")
        self.acme = world.organization("Acme", self.alice)
        world.state.scheduler.bootstrap_owner(str(self.acme), str(self.alice.id))
        with writing(world.database) as s:
            row = s.get(OrganizationRow, self.acme)
            assert row is not None
            store_settings(row, OrganizationSettings(country="DE", region="BY", time_zone="Europe/Berlin"))
            for user in (self.bob, self.carol):
                s.add(MembershipRow(organization_id=self.acme, user_id=user.id, joined_at=world.clock.now()))

    def call(self, user: Any, method: str, body: Any = None) -> Any:
        self.session = self.world.sign_in(user, self.acme)
        return self.world.call(method, PATH, body, session=self.session)

    def make(self, user: Any = None, language: str = "en") -> uuid.UUID:
        made = self.call(user or self.alice, "POST", {"language": language})
        assert made.status_code == 201, made.text
        return uuid.UUID(made.json()["id"])

    def products(self, organization: uuid.UUID) -> dict[str, bool]:
        with reading(self.world.database) as s:
            rows = s.scalars(select(ProductRow).where(ProductRow.organization_id == organization))
            return {row.product_id: row.enabled for row in rows}

    def setting(self) -> Any:
        with reading(self.world.database) as s:
            found = s.get(SettingRow, samples.KEY)
            return found.value if found is not None else None


@pytest.fixture
def place(world: World) -> Place:
    return Place(world)


def test_the_sample_is_made_with_every_product_and_the_callers_basics(place: Place) -> None:
    assert place.call(place.alice, "GET").json() == {**NOBODY, "may_create": True}
    made = place.call(place.alice, "POST", {"language": "de"})
    assert made.status_code == 201, made.text
    sample = uuid.UUID(made.json()["id"])
    assert made.json() == {
        "id": str(sample),
        "member": True,
        "admins": [],
        "may_create": True,
        "offered": True,
        "incomplete": False,
    }
    with reading(place.world.database) as s:
        row = s.get(OrganizationRow, sample)
        assert row is not None and row.name == "Beispielfirma"
        basics = organization_settings(row)
        session = s.get(SessionRow, place.session.row_id)
        assert session is not None and session.organization_id == sample  # switched to it
    assert (basics.country, basics.region, basics.time_zone, basics.language) == ("DE", "BY", "Europe/Berlin", "de")
    assert place.products(sample) == {"shelf.desk": True, **BUILT_IN}
    assert place.world.state.scheduler.owner_ids(str(sample)) == {str(place.alice.id)}
    assert place.setting() == {"organization_id": str(sample)}


def test_there_is_one_sample_and_others_learn_whom_to_ask(place: Place) -> None:
    sample = place.make()
    problem(place.call(place.bob, "POST", {"language": "en"}), 409, "sample.exists")
    assert place.call(place.bob, "GET").json() == {
        "id": None,  # of no use to someone who can't open it
        "member": False,
        "admins": ["Alice"],
        "may_create": True,
        "offered": True,
        "incomplete": False,
    }
    with reading(place.world.database) as s:
        assert s.get(MembershipRow, (sample, place.bob.id)) is None  # nobody is added


def test_someone_who_may_not_create_organizations_sees_nothing_of_it(place: Place) -> None:
    sample = place.make()
    assert place.call(place.carol, "GET").json() == NOBODY
    problem(place.call(place.carol, "POST", {"language": "en"}), 403, "organization.creation_refused")
    with writing(place.world.database) as s:
        s.add(MembershipRow(organization_id=sample, user_id=place.carol.id, joined_at=place.world.clock.now()))
    assert place.call(place.carol, "GET").json() == {**NOBODY, "id": str(sample), "member": True}


def test_everyone_may_make_it_when_the_installation_lets_everyone_create_organizations(place: Place) -> None:
    place.world.settings("instance", {"organization_creation": "everyone"})
    assert place.call(place.carol, "GET").json()["may_create"] is True
    sample = place.make(place.carol)
    assert place.world.state.scheduler.owner_ids(str(sample)) == {str(place.carol.id)}


def test_without_products_there_is_no_sample(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, secrets: Secrets
) -> None:
    data = tmp_path / "data"
    with make_world(database, clock, data, monkeypatch, secrets, DISABLED_PLUGINS="products") as world:
        place = Place(world)
        assert place.call(place.alice, "GET").json() == {**NOBODY, "may_create": True, "offered": False}
        problem(place.call(place.alice, "POST", {"language": "en"}), 409, "sample.no_products")
        assert place.setting() is None


def test_deleting_the_sample_lets_someone_make_another(place: Place) -> None:
    sample = place.make()
    session = place.world.sign_in(place.alice, sample)
    deleted = place.world.call(
        "DELETE", f"/api/app/v1/organizations/{sample}", {"name": "Sample company"}, session=session
    )
    assert deleted.status_code == 204, deleted.text
    assert place.setting() is None
    assert place.call(place.alice, "GET").json()["id"] is None
    assert place.make() != sample


def test_a_setting_naming_a_gone_organization_reads_as_none(place: Place) -> None:
    place.world.settings(samples.KEY, {"organization_id": str(uuid.uuid4())})
    assert place.call(place.alice, "GET").json()["id"] is None
    place.make()


def test_a_product_that_failed_is_added_when_its_admin_asks_again(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, secrets: Secrets
) -> None:
    plugin = Shelf(desk(), desk(id="shelf.bench", setup=Flaky(1)))
    with world_with([plugin], database, clock, tmp_path, monkeypatch, secrets) as world:
        place = Place(world)
        made = place.call(place.alice, "POST", {"language": "en"})
        assert made.status_code == 201, made.text
        assert made.json()["incomplete"] is True  # said, so the panel offers to finish it
        sample = uuid.UUID(made.json()["id"])
        assert place.products(sample) == {"shelf.desk": True, **BUILT_IN}  # the bench failed; the desk stays
        assert place.call(place.alice, "GET").json()["incomplete"] is True
        again = place.call(place.alice, "POST", {"language": "en"})
        assert again.status_code == 200, again.text
        assert again.json()["id"] == str(sample)
        assert again.json()["incomplete"] is False
        assert place.products(sample) == {"shelf.desk": True, "shelf.bench": True, **BUILT_IN}


def test_an_owner_role_that_failed_is_given_when_its_maker_asks_again(
    place: Place, monkeypatch: pytest.MonkeyPatch
) -> None:
    real = place.world.state.scheduler.bootstrap_owner
    calls: list[str] = []

    def flaky(tenant_id: str, user_id: str, **options: Any) -> Any:
        calls.append(tenant_id)
        if len(calls) == 1:
            raise RuntimeError("the library failed")
        return real(tenant_id, user_id, **options)

    monkeypatch.setattr(place.world.state.scheduler, "bootstrap_owner", flaky)
    with pytest.raises(RuntimeError):
        place.call(place.alice, "POST", {"language": "en"})
    sample = uuid.UUID(place.setting()["organization_id"])
    assert place.world.state.scheduler.owner_ids(str(sample)) == set()
    found = place.call(place.alice, "GET").json()
    assert (found["member"], found["incomplete"]) == (True, True)  # its maker is offered to finish it
    problem(place.call(place.bob, "POST", {"language": "en"}), 409, "sample.exists")  # not Bob: he isn't its member
    again = place.call(place.alice, "POST", {"language": "en"})
    assert again.status_code == 200, again.text
    assert place.world.state.scheduler.owner_ids(str(sample)) == {str(place.alice.id)}
    assert place.products(sample) == {"shelf.desk": True, **BUILT_IN}


def test_a_member_who_isnt_its_admin_cant_add_its_products(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, secrets: Secrets
) -> None:
    plugin = Shelf(desk(), desk(id="shelf.bench", setup=Flaky(1)))
    with world_with([plugin], database, clock, tmp_path, monkeypatch, secrets) as world:
        place = Place(world)
        sample = place.make()  # the bench failed: it's missing
        with writing(place.world.database) as s:
            s.add(MembershipRow(organization_id=sample, user_id=place.bob.id, joined_at=place.world.clock.now()))
        problem(place.call(place.bob, "POST", {"language": "en"}), 403, "forbidden")
        assert place.products(sample) == {"shelf.desk": True, **BUILT_IN}
        # With nothing missing, asking again changes nothing, whoever asks.
        assert place.call(place.alice, "POST", {"language": "en"}).status_code == 200
        assert place.call(place.bob, "POST", {"language": "en"}).status_code == 200


def test_two_at_once_make_one_sample(place: Place) -> None:
    barrier = threading.Barrier(2)
    outcomes: list[Any] = []

    def make(user: Any) -> None:
        barrier.wait()
        try:
            outcomes.append(samples.make_sample(place.world.state, user.id, place.acme, None, "en").id)
        except Exception as error:
            outcomes.append(error)

    threads = [threading.Thread(target=make, args=(user,)) for user in (place.alice, place.bob)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    made = [outcome for outcome in outcomes if isinstance(outcome, uuid.UUID)]
    refused = [outcome for outcome in outcomes if not isinstance(outcome, uuid.UUID)]
    assert len(made) == 1 and len(refused) == 1, outcomes
    assert getattr(refused[0], "code", None) == "sample.exists"
    with reading(place.world.database) as s:
        assert len(s.scalars(select(OrganizationRow)).all()) == 2  # Acme and the one sample


def test_an_api_token_cant(place: Place) -> None:
    """A signed-in session only: an integration has no use for it."""
    token = make_token(place.world, place.world.sign_in(place.alice, place.acme))
    for method, body in (("GET", None), ("POST", {"language": "en"})):
        problem(as_token(place.world, method, PATH, token, body), 403, "token.session_required")
    assert place.setting() is None


def test_asking_again_adds_only_what_is_missing(place: Place, caplog: pytest.LogCaptureFixture) -> None:
    """A product the library has but the app lost the row of (a crash between the two writes) gets its row back; a
    product that is there is left alone, without an error logged."""
    sample = place.make()
    with writing(place.world.database) as s:
        row = s.get(ProductRow, (sample, "shelf.desk"))
        assert row is not None
        s.delete(row)
    assert place.call(place.alice, "GET").json()["incomplete"] is True
    caplog.clear()
    again = place.call(place.alice, "POST", {"language": "en"})
    assert again.status_code == 200, again.text
    assert again.json()["incomplete"] is False
    assert place.products(sample) == {"shelf.desk": True, **BUILT_IN}
    assert [record.getMessage() for record in caplog.records if record.levelname == "ERROR"] == []


def test_the_sample_has_people(place: Place) -> None:
    """Made with Acme's basics, the sample organization has People and its first location (M10 spec §8.3)."""
    sample = place.make()
    answer = place.world.call("GET", "/api/v1/plugins/products/directory", session=place.session, organization=sample)
    assert answer.json()["ready"] is True, answer.text


def test_the_samples_budgets_are_their_planned_hours(place: Place) -> None:
    """Resource planning's budgets in the sample organization count what their people and open roles are planned for:
    each project's `used` is its planned hours, the sum of its people's and open roles'; an open role counts its
    working days only, not round the clock (Bavaria, January 1 to 28 2027: 20 weekdays, New Year's Day and Epiphany
    off, so 18 days of 8 hours)."""
    sample = place.make()

    def get(path: str) -> Any:
        answer = place.world.call("GET", f"/api/v1{path}", session=place.session, organization=sample)
        assert answer.status_code == 200, answer.text
        return answer.json()

    plan = get("/plugins/products/planning")
    developer = next(role["id"] for role in plan["roles"] if role["name"] == "Developer")
    planned: dict[str, Decimal] = {}
    for project in plan["projects"]:
        window = f"from=2026-11-01&to=2027-03-01&step=month&project={project['booking_type_id']}"
        hours = get(f"/plugins/products/planning/hours?{window}")
        (balance,) = get(f"/quotas/{project['budget']['quota_id']}/balances")["items"]
        rows = {r["resource_id"]: sum((Decimal(str(h)) for h in r["hours"]), Decimal(0)) for r in hours["people"]}
        (own,) = hours["projects"]
        total = sum((Decimal(str(h)) for h in own["hours"]), Decimal(0))
        assert Decimal(str(balance["used"])) == total == sum(rows.values(), Decimal(0)), project["name"]
        planned |= {project["name"]: rows.get(developer, Decimal(0))}
    assert planned["Data migration"] == 144
