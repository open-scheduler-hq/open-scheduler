"""`DELETE /v1/users?id=` (M6 spec §2.5): a tenant admin makes the host forget a user, through its optional
`forget_user` (`UserRecords`, §2.7)."""

from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text

from open_scheduler.api import create_app, scheduler_of
from open_scheduler.hooks import User
from open_scheduler.schemas import Principal, RoleAssignmentIn
from open_scheduler.storage import Database

from .build import error_items, problem
from .conftest import HeaderHooks


class Records(HeaderHooks):
    """A host that remembers users: `forget_user` says whether it knew them, reading its own table on the scheduler's
    engine."""

    def __init__(self, database: Database | None = None) -> None:
        super().__init__()
        self.known: set[tuple[str, str]] = {("acme", "bob"), ("globex", "bob"), ("acme", "team/lead")}
        self.forgotten: list[tuple[str, str]] = []
        self.database = database

    def forget_user(self, tenant_id: str, user_id: str) -> bool:
        if self.database is not None:
            with self.database.engine.connect() as connection:
                connection.execute(text("SELECT 1"))
        self.forgotten.append((tenant_id, user_id))
        if (tenant_id, user_id) not in self.known:
            return False
        self.known.discard((tenant_id, user_id))
        return True


@pytest.fixture
def records() -> Records:
    return Records()


@pytest.fixture
def client(db: Database, records: Records) -> Iterator[TestClient]:
    app = create_app(db, records, load_entry_points=False, run_jobs=False)
    with TestClient(app, headers={"X-User": "alice"}) as c:
        yield c


def test_a_known_user_is_forgotten_and_a_second_time_is_not_found(client: TestClient, records: Records) -> None:
    assert client.delete("/v1/users", params={"id": "bob"}).status_code == 204
    problem(client.delete("/v1/users", params={"id": "bob"}), 404, "user.not_found")
    assert records.forgotten == [("acme", "bob"), ("acme", "bob")]
    assert ("globex", "bob") in records.known  # the other tenant's Bob stays


def test_the_callers_tenant_is_the_one_asked(client: TestClient, records: Records) -> None:
    assert client.delete("/v1/users", params={"id": "bob"}, headers={"X-Tenant": "globex"}).status_code == 204
    assert records.forgotten == [("globex", "bob")]
    assert ("acme", "bob") in records.known


def test_an_id_with_a_slash_reaches_the_host_whole(client: TestClient, records: Records) -> None:
    assert client.delete("/v1/users", params={"id": "team/lead"}).status_code == 204
    assert records.forgotten == [("acme", "team/lead")]


def test_only_tenant_admins_may_forget_users(client: TestClient, records: Records) -> None:
    records.deny = {"tenant.admin"}
    problem(client.delete("/v1/users", params={"id": "bob"}), 403, "forbidden")
    assert records.forgotten == []
    [check] = [c for c in records.checks if c.action == "tenant.admin"]
    assert check.target is None and check.workspace_id is None


@pytest.mark.parametrize(
    "params",
    [{}, {"id": ""}, {"id": "x" * 256}, {"id": "bo\x00b"}],
    ids=["missing", "empty", "256-characters", "nul"],
)
def test_an_id_that_cant_be_a_user_is_refused(client: TestClient, records: Records, params: dict[str, str]) -> None:
    [(code, path)] = error_items(client.delete("/v1/users", params=params))
    assert path == ["id"]
    assert code in {"value.invalid", "value.missing"} or code.startswith("value.")
    assert records.forgotten == []


def test_without_forget_user_every_user_is_not_found(db: Database) -> None:
    app = create_app(db, HeaderHooks(), load_entry_points=False, run_jobs=False)
    with TestClient(app, headers={"X-User": "alice"}) as c:
        problem(c.delete("/v1/users", params={"id": "bob"}), 404, "user.not_found")


def test_the_host_is_asked_after_the_authorizing_read_gave_its_connection_back(db: Database) -> None:
    one = Database(create_engine(db.engine.url, pool_size=1, max_overflow=0, pool_timeout=1))
    records = Records(one)
    app = create_app(one, records, load_entry_points=False, run_jobs=False)
    with TestClient(app, headers={"X-User": "alice"}) as c:
        assert c.delete("/v1/users", params={"id": "bob"}).status_code == 204
    one.engine.dispose()


# --- purging (M7 spec §3.6) ----------------------------------------------------------------------------------------


def give(client: TestClient, preset: str, user: str) -> None:
    """A tenant-wide preset role for `user` in acme, made as the library."""
    scheduler = scheduler_of(client.app)  # pyright: ignore[reportArgumentType]
    with scheduler.session("acme", User(id="setup")) as s:
        role = next(r for r in s.roles.presets() if r.preset == preset)
        s.role_assignments.create(RoleAssignmentIn(role_id=role.id, principal=Principal(kind="user", id=user)))


def assigned(client: TestClient) -> list[str | None]:
    page = client.get("/v1/role-assignments", params={"tenant_wide": "true"}).json()
    return sorted(a["principal"]["id"] for a in page["items"])


def test_a_user_the_host_doesnt_know_is_purged_and_then_not_found(client: TestClient, records: Records) -> None:
    give(client, "owner", "alice")
    give(client, "viewer", "carol")
    assert client.delete("/v1/users", params={"id": "carol"}).status_code == 204
    assert assigned(client) == ["alice"]
    assert records.forgotten == [("acme", "carol")]
    problem(client.delete("/v1/users", params={"id": "carol"}), 404, "user.not_found")


def test_the_last_admin_is_refused_before_anything_goes(client: TestClient, records: Records) -> None:
    give(client, "owner", "bob")
    problem(client.delete("/v1/users", params={"id": "bob"}), 409, "role_assignment.last_admin")
    assert assigned(client) == ["bob"]
    assert records.forgotten == []


def test_an_assignment_the_caller_may_not_unassign_is_refused_before_anything_goes(
    client: TestClient, records: Records
) -> None:
    give(client, "owner", "alice")
    give(client, "viewer", "bob")
    records.refuse = lambda check: check.action == "role.assign"
    problem(client.delete("/v1/users", params={"id": "bob"}), 403, "forbidden")
    assert assigned(client) == ["alice", "bob"]
    assert records.forgotten == []


def test_a_library_id_is_refused(client: TestClient, records: Records) -> None:
    for id in ("open-scheduler", "plugin:ics"):
        assert error_items(client.delete("/v1/users", params={"id": id})) == [("value.invalid", ["id"])]
    assert records.forgotten == []


def test_an_admin_removing_themselves_is_asked_once(client: TestClient, records: Records) -> None:
    """The review's I2: purging Alice takes her owner role, so a second `tenant.admin` check after the purge would be
    refused, with the purge already done and the host never asked. The route asks once, before anything goes."""
    give(client, "owner", "alice")
    give(client, "owner", "dana")
    asked: list[str] = []

    def refuse(check: object) -> bool:
        if getattr(check, "action", None) != "tenant.admin":
            return False
        asked.append("tenant.admin")
        return len(asked) > 1  # as a host would once Alice holds no admin role

    records.refuse = refuse
    assert client.delete("/v1/users", params={"id": "alice"}).status_code == 204
    assert asked == ["tenant.admin"]
    records.refuse = lambda check: False
    assert assigned(client) == ["dana"]
    assert records.forgotten == [("acme", "alice")]
