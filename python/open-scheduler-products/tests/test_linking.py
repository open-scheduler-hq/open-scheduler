"""Linking people to accounts (M10 spec §4.2, §12): a person whose Email is a verified member's is that account, in
either order; an answer the host doesn't confirm never links; a second match is recorded, not applied; people
managers link and unlink by hand; an account leaving unlinks."""

from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import select

from open_scheduler.hooks import User
from open_scheduler.plugins import queue
from open_scheduler.service import SchedulerSession
from open_scheduler.storage import Database
from open_scheduler.storage.models import Job
from open_scheduler_products.linking import request_link, request_unlink
from open_scheduler_products.models import LinkConflictRow

from .helpers import OWNER
from .people_helpers import PEOPLE, Place, place_at


@pytest.fixture
def place(db: Database) -> Iterator[Place]:
    with place_at(db) as made:
        made.directory()
        made.grant("hr", "products.people_manage")
        yield made


def person_type_id(place: Place) -> str:
    return place.call("GET", "/resource-types", status=200, params={"external_id": "products.person"})["items"][0]["id"]


def user_of(place: Place, person: Any) -> str | None:
    return place.call("GET", f"/resources/{person['id']}", status=200)["user_id"]


def test_import_first_then_the_account_links(place: Place) -> None:
    anna = place.person("Anna", email="anna@x.example")
    place.run_jobs()
    assert user_of(place, anna) is None
    place.hooks.verified["anna@x.example"] = "u-anna"  # the account verified the email: the app asks to link it
    with place.session() as session, session.write():
        request_link(session, "u-anna", " Anna@X.example")
    place.run_jobs()
    assert user_of(place, anna) == "u-anna"


def test_a_queued_link_is_asked_again_when_it_runs(place: Place) -> None:
    """The job links only while the host still answers the email with that account (M10 spec §4.2)."""
    anna = place.person("Anna", email="anna@x.example")
    place.run_jobs()
    for verified in (None, "u-anna"):  # no account has the email now; another account has it
        if verified is not None:
            place.hooks.verified["anna@x.example"] = verified
        with place.session() as session, session.write():
            request_link(session, "u-cara", "anna@x.example")
        place.run_jobs()
        assert user_of(place, anna) is None, verified
    with place.session() as session, session.write():
        request_link(session, "u-anna", "anna@x.example")
    place.run_jobs()
    assert user_of(place, anna) == "u-anna"


def test_an_email_matches_by_its_local_part_in_any_case_and_its_domain_under_idna_2008(place: Place) -> None:
    """`ß` stays a letter of its own in a domain (IDNA 2008, as the app compares domains): `x@strasse.de` isn't the
    account `x@straße.de`, which casefolding the whole address made it; a domain's A-label is its U-label."""
    cases = [  # the person's Email, the account's verified email, whether they're one
        ("x@strasse.de", "x@straße.de", False),
        ("x@straße.de", "x@strasse.de", False),
        ("Y@STRASSE.de", "y@strasse.de", True),
        ("z@Straße.de", "z@xn--strae-oqa.de", True),
    ]
    for number, (stored, verified, same) in enumerate(cases):
        user = f"u-{number}"
        person = place.person(f"P{number}", email=stored)
        place.run_jobs()
        place.hooks.verified[verified.lower()] = user
        place.hooks.known.add(user)
        with place.session() as session, session.write():
            request_link(session, user, verified)
        place.run_jobs()
        assert (user_of(place, person) == user) is same, (stored, verified)


def test_account_first_then_the_email_links(place: Place) -> None:
    place.hooks.verified["anna@x.example"] = "u-anna"
    anna = place.person("Anna", email=" Anna@X.example ")
    place.run_jobs()
    assert user_of(place, anna) == "u-anna"
    assert place.hooks.asked == ["Anna@X.example"]


def test_an_email_set_through_the_core_api_links(place: Place) -> None:
    place.hooks.verified["anna@x.example"] = "u-anna"
    body = {"resource_type_id": person_type_id(place), "name": "Anna"}
    anna = place.call("POST", "/resources", body, status=201)
    place.run_jobs()
    assert user_of(place, anna) is None
    place.call("PATCH", f"/resources/{anna['id']}", {"fields": {"email": "anna@x.example"}}, status=200)
    place.run_jobs()
    assert user_of(place, anna) == "u-anna"


def test_an_unverified_or_unknown_account_never_links(place: Place) -> None:
    place.hooks.verified["ghost@x.example"] = "u-ghost"  # get_user doesn't know it (Review Focus 1)
    ghost = place.person("Ghost", email="ghost@x.example")
    nobody = place.person("Nobody", email="nobody@x.example")
    place.run_jobs()
    assert (user_of(place, ghost), user_of(place, nobody)) == (None, None)
    with place.session() as session, session.write():
        request_link(session, "u-ghost", "ghost@x.example")
    place.run_jobs()
    assert user_of(place, ghost) is None


def test_a_second_match_is_recorded_not_applied(place: Place) -> None:
    place.hooks.verified["anna@x.example"] = "u-anna"
    place.hooks.verified["anna.old@x.example"] = "u-anna"
    anna = place.person("Anna", email="anna@x.example")
    place.run_jobs()
    again = place.person("Anna (old)", email="anna.old@x.example")
    place.run_jobs()
    assert user_of(place, again) is None
    seen = place.call("GET", f"{PEOPLE}/{again['id']}", status=200, user="hr")
    assert seen["link_conflict_user_id"] == "u-anna"
    assert place.call("GET", f"{PEOPLE}/{again['id']}", status=200, user="member")["link_conflict_user_id"] is None
    assert user_of(place, anna) == "u-anna"
    room = place.call("POST", "/resource-types", {"name": "Room"}, status=201)
    place.call("POST", "/resources", {"resource_type_id": room["id"], "name": "Desk", "user_id": "u-ben"}, status=201)
    place.hooks.verified["ben@x.example"] = "u-ben"
    ben = place.person("Ben", email="ben@x.example")
    place.run_jobs()
    assert user_of(place, ben) is None
    with place.session() as session, session.read() as s:
        conflicts = {(str(r.resource_id), r.user_id) for r in s.scalars(select(LinkConflictRow))}
    assert conflicts == {(again["id"], "u-anna"), (ben["id"], "u-ben")}


def test_changing_the_email_keeps_the_link(place: Place) -> None:
    place.hooks.verified["anna@x.example"] = "u-anna"
    anna = place.person("Anna", email="anna@x.example")
    place.run_jobs()
    place.call("PATCH", f"{PEOPLE}/{anna['id']}", {"fields": {"email": "anna@y.example"}}, status=200)
    place.run_jobs()
    assert user_of(place, anna) == "u-anna"


def test_unlinking_when_the_account_leaves(place: Place) -> None:
    place.hooks.verified["anna@x.example"] = "u-anna"
    place.hooks.verified["anna.old@x.example"] = "u-anna"
    anna = place.person("Anna", email="anna@x.example")
    place.run_jobs()
    place.person("Anna (old)", email="anna.old@x.example")
    place.run_jobs()
    place.hooks.known.discard("u-anna")  # the account left: the host no longer knows it
    with place.session() as session, session.write():
        request_unlink(session, "u-anna")
    place.run_jobs()
    assert user_of(place, anna) is None
    with place.session() as session, session.read() as s:
        assert list(s.scalars(select(LinkConflictRow))) == []


def test_manual_link_and_unlink(place: Place) -> None:
    anna = place.person("Anna")
    ben = place.person("Ben")
    link = f"{PEOPLE}/{anna['id']}/link"
    place.call("POST", link, {"user_id": "u-anna"}, status=403, user="member")
    place.call("POST", link, {"user_id": "u-nobody"}, status=403, user="member")  # no hint whether it exists
    unknown = place.call("POST", link, {"user_id": "u-nobody"}, status=422, user="hr")
    assert unknown["code"] == "products.unknown_account"
    assert place.call("POST", link, {"user_id": "u-anna"}, status=200, user="hr")["user_id"] == "u-anna"
    taken = place.call("POST", f"{PEOPLE}/{ben['id']}/link", {"user_id": "u-anna"}, status=409, user="hr")
    assert taken["code"] == "products.account_linked"
    place.call("POST", f"{PEOPLE}/{anna['id']}/unlink", status=403, user="member")
    assert place.call("POST", f"{PEOPLE}/{anna['id']}/unlink", status=200, user="hr")["user_id"] is None


def test_the_nightly_check_links_who_it_can(place: Place) -> None:
    anna = place.person("Anna", email="anna@x.example")
    place.run_jobs()
    place.hooks.verified["anna@x.example"] = "u-anna"  # verified later, and the app didn't say
    with place.scheduler.session("acme", User(id=OWNER)) as session, session.write() as s:
        queue(s, "products.people_check", {})
    place.run_jobs()
    assert user_of(place, anna) == "u-anna"


def test_jobs_without_a_match_do_nothing(place: Place) -> None:
    anna = place.person("Anna", email="anna@x.example")
    with place.session() as session, session.write():
        request_link(session, "u-anna", "nobody@x.example")
        request_unlink(session, "u-cara")
    run = place.scheduler.run_due_jobs()
    assert (run.done, run.retried, run.failed) == (run.done, 0, 0) and run.done >= 2
    assert user_of(place, anna) is None


def test_a_conflict_goes_when_the_email_changes(place: Place) -> None:
    place.hooks.verified["anna@x.example"] = "u-anna"
    place.hooks.verified["ben@x.example"] = "u-anna"
    place.person("Anna", email="anna@x.example")
    place.run_jobs()
    ben = place.person("Ben", email="ben@x.example")
    place.run_jobs()
    assert place.call("GET", f"{PEOPLE}/{ben['id']}", status=200)["link_conflict_user_id"] == "u-anna"
    place.call("PATCH", f"{PEOPLE}/{ben['id']}", {"fields": {"email": "other@x.example"}}, status=200)
    place.run_jobs()
    assert place.call("GET", f"{PEOPLE}/{ben['id']}", status=200)["link_conflict_user_id"] is None


def test_a_late_unlink_leaves_a_rejoined_member_linked(place: Place) -> None:
    place.hooks.verified["anna@x.example"] = "u-anna"
    anna = place.person("Anna", email="anna@x.example")
    place.run_jobs()
    with place.session() as session, session.write():
        request_unlink(session, "u-anna")  # queued when she left; she is a member again when it runs
    place.run_jobs()
    assert user_of(place, anna) == "u-anna"


def test_purging_an_account_unlinks_its_person(place: Place) -> None:
    place.hooks.verified["anna@x.example"] = "u-anna"
    anna = place.person("Anna", email="anna@x.example")
    place.run_jobs()
    place.hooks.known.discard("u-anna")
    place.scheduler.purge_user("acme", "u-anna")
    place.run_jobs()
    assert user_of(place, anna) is None


def test_a_dry_run_purge_queues_nothing(place: Place) -> None:
    before = len(unlink_jobs(place))
    with place.session() as session, pytest.raises(DryRunDone), session.write(dry_run=True):
        session.purge_user("u-anna")
        raise DryRunDone
    assert len(unlink_jobs(place)) == before
    place.scheduler.purge_user("acme", "u-anna")
    assert len(unlink_jobs(place)) == before + 1


def test_a_purge_without_a_directory_queues_nothing(db: Database) -> None:
    with place_at(db) as fresh:
        fresh.scheduler.purge_user("acme", "u-anna")
        assert unlink_jobs(fresh) == []


class DryRunDone(Exception):
    pass


def unlink_jobs(place: Place) -> list[Job]:
    with place.scheduler.db.session("any") as s:
        return list(s.scalars(select(Job).where(Job.kind == "products.unlink_account")))


def test_a_manager_sees_when_the_emails_differ(place: Place) -> None:
    place.hooks.verified["anna@x.example"] = "u-anna"
    anna = place.person("Anna", email="anna@x.example")
    place.run_jobs()
    page = f"{PEOPLE}/{anna['id']}"
    assert place.call("GET", page, status=200, user="hr")["email_differs"] is False
    changed = place.call("PATCH", page, {"fields": {"email": "anna@y.example"}}, status=200, user="hr")
    assert changed["email_differs"] is True  # the save's own answer says so (Review Focus 6)
    assert place.call("GET", page, status=200, user="hr")["email_differs"] is True
    listed = place.call("GET", PEOPLE, status=200, user="hr")["items"]
    assert [item["email_differs"] for item in listed] == [None]


def test_an_unverified_email_differs_only_when_the_addresses_do(place: Place) -> None:
    """Whoever joined by a link passed on is linked unverified: it's their address all the same (review of batch 12)."""
    place.hooks.unverified["anna@x.example"] = "u-anna"
    anna = place.person("Anna", email="Anna@x.example")
    page = f"{PEOPLE}/{anna['id']}"
    place.call("POST", f"{page}/link", {"user_id": "u-anna"}, status=200, user="hr")

    def said() -> tuple[object, object]:
        found = place.call("GET", page, status=200, user="hr")
        return found["email_differs"], found["email_unverified"]

    assert said() == (False, True)
    place.call("PATCH", page, {"fields": {"email": "anna@y.example"}}, status=200, user="hr")
    assert said() == (True, False)
    place.hooks.verified["anna@y.example"] = "u-anna"
    assert said() == (False, False)
    assert place.call("GET", page, status=200, user="u-anna")["email_unverified"] is None


@pytest.mark.parametrize("answer", [None, "raises"])
def test_a_host_that_cant_compare_emails_says_that_they_differ(
    place: Place, monkeypatch: pytest.MonkeyPatch, answer: str | None
) -> None:
    def compare(tenant_id: str, user_id: str, email: str) -> object:
        if answer == "raises":
            raise RuntimeError("the host's table is gone")
        return answer

    monkeypatch.setattr(place.hooks, "member_has_email", compare)
    anna = place.person("Anna", email="anna@x.example")
    page = f"{PEOPLE}/{anna['id']}"
    place.call("POST", f"{page}/link", {"user_id": "u-anna"}, status=200, user="hr")
    found = place.call("GET", page, status=200, user="hr")
    assert (found["email_differs"], found["email_unverified"]) == (True, None)


def test_a_disabled_accounts_email_isnt_compared(place: Place) -> None:
    """Hosts find no disabled account by its email: that isn't another email, and nothing the manager could mend."""
    place.hooks.verified["anna@x.example"] = "u-anna"
    anna = place.person("Anna", email="anna@x.example")
    place.run_jobs()
    page = f"{PEOPLE}/{anna['id']}"
    assert place.call("GET", page, status=200, user="hr")["email_differs"] is False
    del place.hooks.verified["anna@x.example"]
    place.hooks.known.discard("u-anna")
    found = place.call("GET", page, status=200, user="hr")
    assert (found["user_id"], found["email_differs"], found["email_unverified"]) == ("u-anna", None, None)


def test_others_see_no_email_difference(place: Place) -> None:
    place.grant("planner", "products.people_manage_planning")
    place.hooks.verified["anna@x.example"] = "u-anna"
    anna = place.person("Anna", email="anna@x.example")
    place.run_jobs()
    place.call("PATCH", f"{PEOPLE}/{anna['id']}", {"fields": {"email": "anna@y.example"}}, status=200)
    for user in ("planner", "member", "u-anna"):
        assert place.call("GET", f"{PEOPLE}/{anna['id']}", status=200, user=user)["email_differs"] is None
    place.hooks.asked.clear()
    ben = place.person("Ben")  # neither linked nor with an Email: nothing to compare, the host isn't asked
    assert place.call("GET", f"{PEOPLE}/{ben['id']}", status=200)["email_differs"] is None
    assert place.hooks.asked == []


def test_no_email_difference_without_the_hook(place: Place, monkeypatch: pytest.MonkeyPatch) -> None:
    anna = place.person("Anna", email="anna@x.example")
    place.call("POST", f"{PEOPLE}/{anna['id']}/link", {"user_id": "u-anna"}, status=200, user="hr")
    # a host without the hook (deleting the method wouldn't do: a protocol's isinstance answer is cached per class)
    monkeypatch.setattr(SchedulerSession, "finds_members", lambda self: False)  # pyright: ignore[reportUnknownLambdaType]
    place.hooks.asked.clear()
    assert place.call("GET", f"{PEOPLE}/{anna['id']}", status=200, user="hr")["email_differs"] is None
    assert place.hooks.asked == []
