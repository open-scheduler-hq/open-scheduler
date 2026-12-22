"""People in the app (M10 spec §4.1, §4.2, §8.1): the company basics set People up; an account is linked to the
person whose Email is its verified one after each event that makes it a verified member (an email verified by its
holder, an emailed invitation accepted, a confirmed email change, an instance admin's change), and unlinked when it
leaves. Verifying a member's email, or confirming a member's new email, needs the account's holder signed in (the
owner's decision, 2026-12-20): a click proves the mailbox, not the account."""

from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest

from open_scheduler.storage import Database
from open_scheduler_app import people
from open_scheduler_app.storage import MembershipRow, UserRow, reading, writing

from ..conftest import FakeClock, Secrets
from ..helpers import PASSWORD
from .conftest import ORG, World, fragment_code, make_world, problem

APP, LIB = "/api/app/v1", "/api/v1"
BASICS = {"country": "DE", "region": "BY", "time_zone": "Europe/Berlin"}


class Org:
    """An organization whose admin is its library owner, signed in."""

    def __init__(self, world: World, name: str, email: str, *, basics: bool = True) -> None:
        self.world = world
        self.admin = world.user(email, name)
        self.id = world.organization(name, self.admin)
        world.state.scheduler.bootstrap_owner(str(self.id), str(self.admin.id))
        if basics:
            self.app("PATCH", "/organization", BASICS, expect=200)

    def app(self, method: str, path: str, body: Any = None, *, expect: int, user: UserRow | None = None) -> Any:
        return self._call(method, f"{APP}{path}", body, expect, user)

    def lib(self, method: str, path: str, body: Any = None, *, expect: int, user: UserRow | None = None) -> Any:
        return self._call(method, f"{LIB}{path}", body, expect, user)

    def _call(self, method: str, path: str, body: Any, expect: int, user: UserRow | None) -> Any:
        who = user or self.admin
        session = self.world.sessions.get(who.id) or self.world.sign_in(who, self.id)
        answer = self.world.call(method, path, body, session=session, organization=self.id)
        assert answer.status_code == expect, answer.text
        return answer.json() if answer.content else None

    def member(self, email: str, *, verified: bool = True) -> UserRow:
        user = self.world.user(email, verified=verified)
        with writing(self.world.database) as s:
            s.add(MembershipRow(organization_id=self.id, user_id=user.id, joined_at=self.world.clock.now()))
        return user

    def ready(self) -> bool:
        return bool(self.lib("GET", "/plugins/products/directory", expect=200)["ready"])

    def person(self, name: str, email: str) -> Any:
        """A person; the jobs due now run after it (the nightly check among them), so a link seen later is the
        event's."""
        made = self.lib("POST", "/plugins/products/people", {"name": name, "fields": {"email": email}}, expect=201)
        self.world.state.scheduler.run_due_jobs()
        return made

    def user_of(self, person: Any) -> str | None:
        self.world.state.scheduler.run_due_jobs()
        return self.lib("GET", f"/resources/{person['id']}", expect=200)["user_id"]


def verify_code(world: World, user: UserRow) -> str:
    session = world.sessions.get(user.id) or world.sign_in(user)
    answer = world.call("POST", f"{APP}/me/verify-email", session=session)
    assert answer.status_code == 202, answer.text
    sent = [m for m in world.outbox.sent if m.kind == "verify_email" and m.to == user.email]
    return fragment_code(sent[-1].values["link"])


def verified(world: World, user: UserRow) -> bool:
    with reading(world.database) as s:
        found = s.get(UserRow, user.id)
        assert found is not None
        return found.email_verified_at is not None


def test_basics_set_people_up(world: World) -> None:
    acme = Org(world, "Acme", "alice@x.example")
    assert acme.ready()
    [location] = acme.lib("GET", "/plugins/products/locations", expect=200)["items"]
    assert location["name"] == "Main office"


def test_people_wait_for_a_time_zone(world: World) -> None:
    acme = Org(world, "Acme", "alice@x.example", basics=False)
    acme.app("PATCH", "/organization", {"require_2fa": "off"}, expect=200)
    assert not acme.ready()
    acme.app("PATCH", "/organization", {"time_zone": "Europe/Berlin"}, expect=200)
    assert acme.ready()


def test_verifying_links_in_every_organization(world: World) -> None:
    acme, beta = Org(world, "Acme", "alice@x.example"), Org(world, "Beta", "bert@x.example")
    pia = acme.member("pia@x.example", verified=False)
    with writing(world.database) as s:
        s.add(MembershipRow(organization_id=beta.id, user_id=pia.id, joined_at=world.clock.now()))
    in_acme, in_beta = acme.person("Pia", "pia@x.example"), beta.person("Pia", "pia@x.example")
    uma = acme.member("uma@x.example", verified=False)
    in_acme_uma = acme.person("Uma", "uma@x.example")
    code = verify_code(world, pia)
    answer = world.call("POST", f"{APP}/auth/verify-email", {"code": code}, session=world.sessions[pia.id])
    assert answer.status_code == 200, answer.text
    assert acme.user_of(in_acme) == str(pia.id)
    assert beta.user_of(in_beta) == str(pia.id)
    assert acme.user_of(in_acme_uma) is None
    assert not verified(world, uma)


def test_verifying_a_member_needs_its_holder(world: World) -> None:
    acme = Org(world, "Acme", "alice@x.example")
    pia = acme.member("pia@x.example", verified=False)
    person = acme.person("Pia", "pia@x.example")
    code = verify_code(world, pia)
    problem(world.call("POST", f"{APP}/auth/verify-email", {"code": code}), 403, "verification.sign_in_required")
    assert not verified(world, pia)
    assert acme.user_of(person) is None
    answer = world.call("POST", f"{APP}/auth/verify-email", {"code": code}, session=world.sessions[pia.id])
    assert answer.status_code == 200, answer.text
    assert acme.user_of(person) == str(pia.id)


def test_an_account_in_no_organization_verifies_only_signed_in_too(world: World) -> None:
    """A click proves the mailbox, not the account: whoever made the account may not be the address's owner."""
    loner = world.user("loner@x.example", verified=False)
    code = verify_code(world, loner)
    problem(world.call("POST", f"{APP}/auth/verify-email", {"code": code}), 403, "verification.sign_in_required")
    assert not verified(world, loner)
    session = world.sign_in(loner)
    assert world.call("POST", f"{APP}/auth/verify-email", {"code": code}, session=session).status_code == 200
    assert verified(world, loner)


def test_confirming_a_members_new_email_needs_its_holder(world: World) -> None:
    acme = Org(world, "Acme", "alice@x.example")
    pia = acme.member("pia.old@x.example")
    person = acme.person("Pia", "pia@x.example")
    session = world.sessions.get(pia.id) or world.sign_in(pia)
    assert world.call("PATCH", f"{APP}/me", {"email": "pia@x.example"}, session=session).status_code == 200
    sent = [m for m in world.outbox.sent if m.kind == "change_email" and m.to == "pia@x.example"]
    code = fragment_code(sent[-1].values["link"])
    problem(world.call("POST", f"{APP}/auth/verify-email", {"code": code}), 403, "verification.sign_in_required")
    answer = world.call("POST", f"{APP}/auth/verify-email", {"code": code}, session=session)
    assert answer.status_code == 200, answer.text
    assert acme.user_of(person) == str(pia.id)


def test_accepting_an_emailed_invitation_links(world: World) -> None:
    acme = Org(world, "Acme", "alice@x.example")
    person = acme.person("Pia", "pia@x.example")
    acme.app("POST", "/organization/invitations", {"email": "pia@x.example"}, expect=201)
    code = fragment_code(world.outbox.last("invitation").values["link"])
    pia = world.user("pia@x.example", verified=False)
    session = world.sign_in(pia)
    answer = world.call("POST", f"{APP}/invitations/accept", {"code": code}, session=session)
    assert answer.status_code == 200, answer.text
    assert acme.user_of(person) == str(pia.id)


def test_an_instance_admin_verifying_links(world: World) -> None:
    acme = Org(world, "Acme", "alice@x.example")
    pia = acme.member("pia@x.example", verified=False)
    person = acme.person("Pia", "pia@x.example")
    root = world.user("root@x.example", instance_admin=True)
    answer = world.call(
        "PATCH", f"{APP}/instance/users/{pia.id}", {"email_verified": True}, session=world.sign_in(root)
    )
    assert answer.status_code == 200, answer.text
    assert acme.user_of(person) == str(pia.id)


def test_an_instance_admin_making_an_owner_links(world: World) -> None:
    acme = Org(world, "Acme", "alice@x.example")
    person = acme.person("Pia", "pia@x.example")
    pia = world.user("pia@x.example")
    root = world.user("root@x.example", instance_admin=True)
    answer = world.call(
        "POST", f"{APP}/instance/organizations/{acme.id}/owner", {"user_id": str(pia.id)}, session=world.sign_in(root)
    )
    assert answer.status_code == 200, answer.text
    assert acme.user_of(person) == str(pia.id)


def test_removing_a_member_unlinks_them(world: World) -> None:
    acme = Org(world, "Acme", "alice@x.example")
    pia = acme.member("pia@x.example")
    person = acme.person("Pia", "pia@x.example")
    assert acme.user_of(person) == str(pia.id)  # the plugin asked the app's hook
    acme.app("DELETE", f"/organization/members/{pia.id}", expect=204)
    assert acme.user_of(person) is None


def test_the_first_run_sets_people_up(world: World) -> None:
    code = world.state.started.setup_code
    body = {"name": "Ada Admin", "email": "ada@x.example", "password": PASSWORD, "organization": "Acme", **BASICS}
    done = world.call("POST", f"{APP}/setup", {**body, "code": code})
    assert done.status_code == 200, done.text
    acme = world.client.get(f"{APP}/session").json()["current_organization"]
    answer = world.client.get(f"{LIB}/plugins/products/directory", headers={ORG: acme})
    assert answer.json()["ready"] is True, answer.text


def test_without_the_plugin_nothing_happens(
    database: Database, clock: FakeClock, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, secrets: Secrets
) -> None:
    with make_world(database, clock, tmp_path / "data", monkeypatch, secrets, DISABLED_PLUGINS="products") as world:
        acme = Org(world, "Acme", "alice@x.example")  # the basics are stored: 200
        pia = acme.member("pia@x.example", verified=False)
        code = verify_code(world, pia)
        answer = world.call("POST", f"{APP}/auth/verify-email", {"code": code}, session=world.sessions[pia.id])
        assert answer.status_code == 200, answer.text


def test_a_handed_invitation_links_only_when_verified(world: World) -> None:
    """A handed code proves nothing of the address (M7 spec decision 19): no link until its holder, signed in, verifies
    the email."""
    acme = Org(world, "Acme", "alice@x.example")
    person = acme.person("Pia", "pia@x.example")
    invitation = acme.app("POST", "/organization/invitations", {"email": "pia@x.example"}, expect=201)
    code = fragment_code(acme.app("POST", f"/organization/invitations/{invitation['id']}/link", expect=200)["link"])
    pia = world.user("pia@x.example", verified=False)
    session = world.sign_in(pia)
    answer = world.call("POST", f"{APP}/invitations/accept", {"code": code}, session=session)
    assert answer.status_code == 200, answer.text
    assert acme.user_of(person) is None
    verifying = verify_code(world, pia)
    answer = world.call("POST", f"{APP}/auth/verify-email", {"code": verifying}, session=session)
    assert answer.status_code == 200, answer.text
    assert acme.user_of(person) == str(pia.id)


def test_a_link_that_fails_leaves_the_verification_done(
    world: World, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """Linking comes after the write that verified the email: if it fails, the verification stands and is answered
    (the nightly check links later), and the failure is logged."""
    acme = Org(world, "Acme", "alice@x.example")
    pia = acme.member("pia@x.example", verified=False)
    code = verify_code(world, pia)

    def broken(*_: object) -> None:
        raise RuntimeError("the plugin broke")

    monkeypatch.setattr(people, "request_link", broken)
    answer = world.call("POST", f"{APP}/auth/verify-email", {"code": code}, session=world.sessions[pia.id])
    assert answer.status_code == 200, answer.text
    assert verified(world, pia)
    assert "couldn't ask People to link" in caplog.text


def test_a_first_run_whose_people_setup_fails_still_finishes(
    world: World, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    def broken(*_: object) -> None:
        raise RuntimeError("the plugin broke")

    monkeypatch.setattr(people, "ensure_directory", broken)
    body = {"name": "Ada Admin", "email": "ada@x.example", "password": PASSWORD, "organization": "Acme", **BASICS}
    done = world.call("POST", f"{APP}/setup", {**body, "code": world.state.started.setup_code})
    assert done.status_code == 200, done.text
    assert world.client.get(f"{APP}/status").json()["setup_required"] is False
    assert "couldn't set People up" in caplog.text


# --- done-when 7 (M10 spec §1.4): a verified account that isn't a member is never linked -----------------------------


def nightly(world: World, org: Org) -> None:
    """A day on, the jobs due run, People's nightly check among them (it links who it can): seen to have run."""
    before = org.lib("GET", "/plugins/products/people/check", expect=200)["ran_at"]
    world.clock.advance(timedelta(days=1, hours=1))
    world.state.scheduler.run_due_jobs()
    ran = org.lib("GET", "/plugins/products/people/check", expect=200)["ran_at"]
    assert ran is not None and ran != before


def test_an_import_doesnt_link_a_verified_account_that_isnt_a_member(world: World) -> None:
    """The import asks the app's hook, which answers members only: Olga's verified account is Beta's member, not
    Acme's, so Acme's Olga stays unlinked, through the import and the nightly check; Pia, a verified member, in the
    same file, is linked."""
    acme, beta = Org(world, "Acme", "alice@x.example"), Org(world, "Beta", "bert@x.example")
    olga = beta.member("olga@x.example")
    pia = acme.member("pia@x.example")
    csv = "name,field.email\nOlga,olga@x.example\nPia,pia@x.example\n"
    assert acme.lib("POST", "/plugins/products/people/import", {"csv": csv}, expect=200)["applied"] is True
    people = {p["name"]: p for p in acme.lib("GET", "/plugins/products/people", expect=200)["items"]}
    assert acme.user_of(people["Pia"]) == str(pia.id)
    assert acme.user_of(people["Olga"]) is None
    nightly(world, acme)
    assert acme.user_of(people["Olga"]) is None
    assert beta.user_of(beta.person("Olga", "olga@x.example")) == str(olga.id)  # where she is a member


def test_verifying_doesnt_link_where_the_account_isnt_a_member(world: World) -> None:
    """Olga, Beta's member, verifies her email after Acme and Beta each made a person with it: Beta's is linked,
    Acme's isn't, then or after the nightly check."""
    acme, beta = Org(world, "Acme", "alice@x.example"), Org(world, "Beta", "bert@x.example")
    in_acme, in_beta = acme.person("Olga", "olga@x.example"), beta.person("Olga", "olga@x.example")
    olga = beta.member("olga@x.example", verified=False)
    code = verify_code(world, olga)
    answer = world.call("POST", f"{APP}/auth/verify-email", {"code": code}, session=world.sessions[olga.id])
    assert answer.status_code == 200, answer.text
    assert verified(world, olga)
    assert beta.user_of(in_beta) == str(olga.id)
    assert acme.user_of(in_acme) is None
    nightly(world, acme)
    assert acme.user_of(in_acme) is None
