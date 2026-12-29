"""`AppHooks` finds and names people and groups for `principals` fields (M8 spec §2.1):
members by part of their name or by their exact email, never by part of an email; groups by name; the organization's
only; disabled members not found; the answers carry names, never an email."""

import uuid
from datetime import UTC, datetime

from open_scheduler.hooks import FoundPrincipal, PrincipalSearch
from open_scheduler.storage import Database
from open_scheduler_app.hooks import INSTANCE_TENANT, AppHooks
from open_scheduler_app.organizations import add_member
from open_scheduler_app.storage import GroupRow, UserRow, writing

from .conftest import FakeClock
from .helpers import make_organization, make_user


def make_group(database: Database, organization_id: uuid.UUID, name: str) -> uuid.UUID:
    with writing(database) as s:
        group = GroupRow(id=uuid.uuid4(), organization_id=organization_id, name=name, created_at=datetime.now(UTC))
        s.add(group)
    return group.id


def world(database: Database, clock: FakeClock) -> dict[str, uuid.UUID]:
    alice = make_user(database, clock, "alice.adams@acme.example", "Alice Adams")
    bob = make_user(database, clock, "bob@acme.example", "Bob Brown")
    gone = make_user(database, clock, "gone@acme.example", "Alina Gone")
    outsider = make_user(database, clock, "alba@other.example", "Alba Other")
    acme = make_organization(database, clock, "Acme", alice).id
    other = make_organization(database, clock, "Other", outsider).id
    with writing(database) as s:
        add_member(s, acme, bob.id, clock=clock)
        add_member(s, acme, gone.id, clock=clock)
        stored = s.get(UserRow, gone.id)
        assert stored is not None
        stored.disabled_at = clock.now()
    imaging = make_group(database, acme, "Imaging")
    theirs = make_group(database, other, "Imaging elsewhere")
    return {"alice": alice.id, "bob": bob.id, "acme": acme, "other": other, "imaging": imaging, "theirs": theirs}


def test_the_app_answers_the_search_hook(database: Database) -> None:
    assert isinstance(AppHooks(database), PrincipalSearch)


def test_members_by_part_of_the_name_or_the_exact_email(database: Database, clock: FakeClock) -> None:
    w = world(database, clock)
    hooks = AppHooks(database)
    tenant = str(w["acme"])
    assert hooks.search_principals(tenant, "al", ["user"], 20) == [
        FoundPrincipal("user", str(w["alice"]), "Alice Adams")  # not Alina (disabled), not Alba (another org)
    ]
    assert hooks.search_principals(tenant, "BOB@acme.example", ["user"], 20) == [
        FoundPrincipal("user", str(w["bob"]), "Bob Brown")
    ]
    assert hooks.search_principals(tenant, "acme.example", ["user"], 20) == []  # never part of an email
    assert hooks.search_principals(tenant, "adams@acme", ["user"], 20) == []


def test_groups_by_name_and_the_kinds_and_limit(database: Database, clock: FakeClock) -> None:
    w = world(database, clock)
    hooks = AppHooks(database)
    tenant = str(w["acme"])
    assert hooks.search_principals(tenant, "imag", ["group"], 20) == [
        FoundPrincipal("group", str(w["imaging"]), "Imaging")
    ]
    both = hooks.search_principals(tenant, "a", ["user", "group"], 20)
    assert {p.kind for p in both} == {"user", "group"}
    assert len(hooks.search_principals(tenant, "a", ["user", "group"], 1)) == 1
    assert hooks.search_principals(tenant, "imag", ["user"], 20) == []
    assert hooks.search_principals(INSTANCE_TENANT, "al", ["user", "group"], 20) == []


def test_found_people_and_groups_come_by_name_whatever_their_case_and_accents(
    database: Database, clock: FakeClock
) -> None:
    owner = make_user(database, clock, "owner@x.example", "Zoe Lab")
    acme = make_organization(database, clock, "Acme", owner)
    for number, name in enumerate(["Ömer Lab", "oskar lab", "Omar Lab"]):
        user = make_user(database, clock, f"user{number}@x.example", name)
        with writing(database) as s:
            add_member(s, acme.id, user.id, clock=clock)
    for name in ("ultra lab", "Übung lab", "Alpha lab"):
        make_group(database, acme.id, name)
    found = AppHooks(database).search_principals(str(acme.id), "lab", ["user", "group"], 20)
    if database.dialect_name == "sqlite":  # PostgreSQL's collation may stand elsewhere: `C` has Ä after Z
        people, groups = ["Omar Lab", "Ömer Lab", "oskar lab", "Zoe Lab"], ["Alpha lab", "Übung lab", "ultra lab"]
        assert [p.name for p in found] == [*people, *groups]
    assert len(found) == 7


def test_get_groups_names_the_organizations_only(database: Database, clock: FakeClock) -> None:
    w = world(database, clock)
    hooks = AppHooks(database)
    wanted = [str(w["imaging"]), str(w["theirs"]), "not-a-uuid", str(uuid.uuid4())]
    assert hooks.get_groups(str(w["acme"]), wanted) == {str(w["imaging"]): "Imaging"}
    assert hooks.get_groups(INSTANCE_TENANT, wanted) == {}


def test_names_are_found_whatever_their_letters_case(database: Database, clock: FakeClock) -> None:
    """Non-ASCII capitals too, on SQLite as on PostgreSQL: SQLite's own lower() folds ASCII
    only."""
    w = world(database, clock)
    ozlem = make_user(database, clock, "ozlem@acme.example", "Özlem Ünal")
    with writing(database) as s:
        add_member(s, w["acme"], ozlem.id, clock=clock)
    doctors = make_group(database, w["acme"], "Ärzte")
    hooks = AppHooks(database)
    tenant = str(w["acme"])
    for query in ("Öz", "öz", "ÜN", "ünal"):
        assert hooks.search_principals(tenant, query, ["user"], 20) == [
            FoundPrincipal("user", str(ozlem.id), "Özlem Ünal")
        ], query
    for query in ("Är", "är", "ÄRZTE"):
        assert hooks.search_principals(tenant, query, ["group"], 20) == [
            FoundPrincipal("group", str(doctors), "Ärzte")
        ], query
