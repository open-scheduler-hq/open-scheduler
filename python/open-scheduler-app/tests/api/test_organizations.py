"""Organizations and their people (M7 spec §6.2, §6.5; part C plan, decision 15)."""

import pytest
from sqlalchemy import func, select

from open_scheduler_app.organizations import add_member
from open_scheduler_app.sessions import SessionStarted
from open_scheduler_app.storage import OrganizationRow, reading, writing

from .conftest import World, problem


def organizations(world: World) -> int:
    with reading(world.database) as s:
        return s.scalar(select(func.count()).select_from(OrganizationRow)) or 0


def test_only_instance_admins_create_organizations_by_default(world: World) -> None:
    plain = world.sign_in(world.user("plain@x.example"))
    problem(
        world.call("POST", "/api/app/v1/organizations", {"name": "Mine"}, session=plain),
        403,
        "organization.creation_refused",
    )
    admin = world.user("admin@x.example", "Admin", instance_admin=True)
    session = world.sign_in(admin)
    made = world.call("POST", "/api/app/v1/organizations", {"name": "Acme"}, session=session)
    assert made.status_code == 201, made.text
    acme = made.json()["id"]
    assert made.json()["name"] == "Acme"
    assert [
        item["id"] for item in world.call("GET", "/api/app/v1/session", session=session).json()["organizations"]
    ] == [acme]
    workspace = world.call("POST", "/api/v1/workspaces", {"name": "Lab"}, session=session, organization=acme)  # type: ignore[arg-type]
    assert workspace.status_code == 201, workspace.text  # the owner role, through bootstrap_owner


def test_everyone_creates_organizations_when_the_instance_says_so(world: World) -> None:
    world.settings("instance", {"organization_creation": "everyone"})
    session = world.sign_in(world.user("plain@x.example"))
    assert world.call("POST", "/api/app/v1/organizations", {"name": "Mine"}, session=session).status_code == 201
    problem(world.call("POST", "/api/app/v1/organizations", {"name": " "}, session=session), 422, "validation_failed")


def test_the_session_says_whether_its_user_may_create_an_organization(world: World) -> None:
    """The welcome page offers the form only to those who may (part F plan, decision 6)."""
    plain = world.sign_in(world.user("plain@x.example"))
    admin = world.sign_in(world.user("admin@x.example", instance_admin=True))

    def may(session: SessionStarted) -> bool:
        return world.call("GET", "/api/app/v1/session", session=session).json()["may_create_organization"]

    assert may(plain) is False and may(admin) is True
    world.settings("instance", {"organization_creation": "everyone"})
    assert may(plain) is True


def test_a_failed_bootstrap_leaves_no_organization(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    session = world.sign_in(world.user("admin@x.example", instance_admin=True))

    def failing(*args: object, **kwargs: object) -> None:
        raise RuntimeError("the library failed")

    monkeypatch.setattr(world.state.scheduler, "bootstrap_owner", failing)
    with pytest.raises(RuntimeError):
        world.call("POST", "/api/app/v1/organizations", {"name": "Acme"}, session=session)
    assert organizations(world) == 0


def test_people_of_the_organization(world: World) -> None:
    alice = world.user("alice@x.example", "Alice")
    acme = world.organization("Acme", alice)
    names = ["Bob", "Bo_b", "100% Carol", "Dave"]
    people = [world.user(f"{name.replace(' ', '').replace('%', 'p')}@x.example", name) for name in names]
    with writing(world.database) as s:
        for person in people:
            add_member(s, acme, person.id, clock=world.clock)
    outsider = world.user("outsider@x.example", "Bob Outside")
    world.organization("Globex", outsider)
    session = world.sign_in(alice, acme)

    def found(**params: str) -> list[str]:
        response = world.client.get("/api/app/v1/organization/people", params=params)
        assert response.status_code == 200, response.text
        return sorted(item["display_name"] for item in response.json()["items"])

    assert found() == sorted(["Alice", *names])
    assert found(q="bo") == ["Bo_b", "Bob"]
    assert found(q="_") == ["Bo_b"]
    assert found(q="%") == ["100% Carol"]
    page = world.client.get("/api/app/v1/organization/people", params={"limit": "2"}).json()
    assert len(page["items"]) == 2 and page["next_cursor"]
    rest = world.client.get("/api/app/v1/organization/people", params={"limit": "10", "cursor": page["next_cursor"]})
    assert len(rest.json()["items"]) == 3 and rest.json()["next_cursor"] is None
    assert set(page["items"][0]) == {"id", "display_name"}  # no emails
    problem(world.client.get("/api/app/v1/organization/people", params={"cursor": "x"}), 422, "cursor.invalid")
    world.sign_in(world.user("loner@x.example"))
    problem(world.client.get("/api/app/v1/organization/people"), 403, "organization.none")
    assert session
