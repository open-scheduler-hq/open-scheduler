"""The app as the host of booking links (M10 spec §6.5): visitors without an account reach Equipment while the
organization has it on, known by the address a trusted proxy gives; their emails go as the app's, apart from an
account's own; and a link's QR code is drawn without its code standing in an address."""

import re
from collections.abc import Generator
from contextlib import contextmanager
from datetime import timedelta
from typing import Any

import pytest
from sqlalchemy import select

import open_scheduler.storage.db as storage
from open_scheduler.hooks import VisitorHost
from open_scheduler.service import jobs
from open_scheduler_app.hooks import AppHooks
from open_scheduler_app.mail.plugin import SEND
from open_scheduler_app.outbox import JobOutbox, OutgoingEmail
from open_scheduler_app.storage import EmailRow, reading, writing
from open_scheduler_app.totp import qr_svg

from ..helpers import PASSWORD
from ..smtp_server import SmtpServer
from .conftest import World, email_text, problem
from .test_people_links import Org

EQUIPMENT = "products.equipment"
P = "/plugins/products"
PUBLIC = "/api/v1/plugins/products/visitors"
QR = "/api/app/v1/qr.svg"
TEXTS = {"title": "Booking approved: Red room", "lines": "At: Acme"}
WHEN = {"start": "2026-12-15T09:00:00Z", "end": "2026-12-15T10:00:00Z"}


class Reception(Org):
    """Acme with Equipment and a room with a booking link."""

    def __init__(self, world: World) -> None:
        super().__init__(world, "Acme", "alice@x.example")
        made = self.app("POST", f"/products/{EQUIPMENT}", {"answers": {"sites": ["Berlin"]}}, expect=201)
        self.workspace = str(made["workspace_id"])
        world.state.scheduler.run_due_jobs()
        kinds = self.lib("GET", f"{P}/equipment", expect=200)["categories"]
        kind = next(c["resource_type_id"] for c in kinds if c["preset"] == "room")
        body = {"category_id": kind, "name": "Blue room"}
        self.room = self.lib("POST", f"{P}/equipment/items", body, expect=201)["id"]
        made = self.lib("POST", f"{P}/equipment/links", {"kind": "item", "target_id": self.room}, expect=201)
        self.url: str = made["url"]
        self.code = self.secret(self.url)

    def secret(self, url: str) -> str:
        """The code in the address: no log line may hold it."""
        code = url.rpartition("=")[2]
        self.world.secrets.secret(code)
        return code

    def visitor(self, path: str, body: Any, *, address: str = "192.0.2.7", headers: Any = None) -> Any:
        return self.world.call("POST", f"{PUBLIC}{path}", body, address=address, headers=headers)

    def bookings(self) -> list[Any]:
        week = "from=2026-12-14T00:00:00Z&to=2026-12-20T00:00:00Z"
        found: list[Any] = self.lib("GET", f"/bookings?workspace_id={self.workspace}&{week}", expect=200)["items"]
        return found

    def ask(self, email: str = "vera@visitor.example", **kw: Any) -> Any:
        body = {"link": self.code, "item_id": self.room, "name": "Vera Visitor", "email": email, **WHEN}
        return self.visitor("/ask", body, **kw)


def test_the_app_answers_the_hook(world: World) -> None:
    assert isinstance(AppHooks(world.database), VisitorHost)
    acme = Reception(world)
    assert acme.url == f"{world.state.settings.public_url}/book#link={acme.code}"
    listed = acme.lib("GET", f"{P}/equipment/links", expect=200)
    assert (listed["offered"], listed["email_ready"]) == (True, False)  # no SMTP here


def test_links_work_while_the_organization_has_equipment_on(world: World) -> None:
    acme = Reception(world)
    shown = acme.visitor("/link", {"link": acme.code})
    assert shown.status_code == 200, shown.text
    assert shown.json()["organization"] == "Acme"
    acme.app("PATCH", f"/products/{EQUIPMENT}", {"enabled": False}, expect=200)
    problem(acme.visitor("/link", {"link": acme.code}), 404, "products.link_gone")
    acme.app("PATCH", f"/products/{EQUIPMENT}", {"enabled": True}, expect=200)
    assert acme.visitor("/link", {"link": acme.code}).status_code == 200


def test_a_client_is_the_address_the_proxy_gives_never_a_header(world: World) -> None:
    acme = Reception(world)
    for n in range(10):
        # another header each time: whoever sends it, it isn't the address
        answer = acme.ask(f"v{n}@visitor.example", headers={"X-Forwarded-For": f"198.51.100.{n}"})
        assert answer.status_code in (202, 409), answer.text
        if answer.status_code == 202:
            acme.secret(answer.json()["visit"])
            [asked] = [b for b in acme.bookings() if b["status"] == "requested"]
            acme.lib("POST", f"/bookings/{asked['id']}/decline", expect=200)
    refused = problem(acme.ask("v10@visitor.example", headers={"X-Forwarded-For": "198.51.100.99"}), 429,
                      "products.visit_too_many")  # fmt: skip
    assert refused["params"] == {"of": "client"}
    other = acme.ask("v10@visitor.example", address="192.0.2.8")
    assert other.status_code == 202, other.text
    acme.secret(other.json()["visit"])


def test_what_is_stored_of_a_client_tells_no_address(world: World) -> None:
    from open_scheduler_app.secrets import SecretBox

    box = world.state.box
    assert box.keyed_hash("visitor|192.0.2.7") == box.keyed_hash("visitor|192.0.2.7")
    assert box.keyed_hash("visitor|192.0.2.7") != SecretBox(b"k" * 32).keyed_hash("visitor|192.0.2.7")


def test_a_visitor_still_sees_cancels_and_deletes_while_equipment_is_off(world: World) -> None:
    acme = Reception(world)
    visit = {"visit": acme.secret(acme.ask().json()["visit"])}
    acme.app("PATCH", f"/products/{EQUIPMENT}", {"enabled": False}, expect=200)
    shown = acme.visitor("/visit", visit)
    assert (shown.status_code, shown.json()["organization"], shown.json()["book"]) == (200, "Acme", None), shown.text
    assert acme.visitor("/visit/cancel", visit).json()["state"] == "cancelled"
    problem(acme.ask(), 404, "products.link_gone")
    assert acme.visitor("/visit/forget", visit).status_code == 200
    problem(acme.visitor("/visit", visit), 404, "products.visit_gone")


def visit_code(acme: Reception, smtp: SmtpServer) -> tuple[str, str]:
    """The code of the last email's address, and the email's text."""
    text = email_text(smtp.received[-1].data)
    [found] = set(re.findall(rf"{re.escape(acme.world.state.settings.public_url)}/visit#visit=([A-Za-z0-9_-]+)", text))
    return acme.secret(f"={found}"), text


def test_a_visitor_confirms_by_email_and_hears_the_decision(mail_world: World, smtp: SmtpServer) -> None:
    acme = Reception(mail_world)
    scheduler = mail_world.state.scheduler
    scheduler.run_due_jobs()
    before = len(smtp.received)
    answer = acme.ask()
    assert (answer.status_code, answer.json()) == (202, {"next": "email", "visit": None})
    scheduler.run_due_jobs()
    scheduler.run_due_jobs()  # the plugin's job queues the app's
    assert len(smtp.received) == before + 1
    code, text = visit_code(acme, smtp)
    assert "Confirm your booking request: Blue room" in text and "Vera" not in text
    assert "You get this email because this address was given for a booking." in text
    confirmed = acme.visitor("/visit/confirm", {"visit": code})
    assert confirmed.status_code == 200 and confirmed.json()["state"] == "requested", confirmed.text
    [booking] = acme.bookings()
    acme.lib("POST", f"/bookings/{booking['id']}/approve", {"comment": "Key at the desk"}, expect=200)
    for _ in range(3):
        scheduler.run_due_jobs()
    found = [text for r in smtp.received if "Booking approved: Blue room" in (text := email_text(r.data))]
    assert len(found) == 1 and "Key at the desk" in found[0]


def test_an_email_still_waiting_goes_with_the_visitors_data(mail_world: World, smtp: SmtpServer) -> None:
    acme = Reception(mail_world)
    scheduler = mail_world.state.scheduler
    codes: dict[str, str] = {}
    for name in ("vera", "max"):
        acme.ask(f"{name}@visitor.example")
        for _ in range(3):
            scheduler.run_due_jobs()
        codes[name], _ = visit_code(acme, smtp)
    assert acme.visitor("/visit/confirm", {"visit": codes["vera"]}).status_code == 200
    [booking] = acme.bookings()
    before = len(smtp.received)
    smtp.behavior.rcpt_reply = "451 4.3.0 try again later"
    acme.lib("POST", f"/bookings/{booking['id']}/approve", expect=200)
    mail_world.state.outbox.send(OutgoingEmail("visitor", "max@visitor.example", TEXTS, "en", about="max"))
    scheduler.run_due_jobs()

    def waiting() -> int:
        with reading(mail_world.database) as s:
            return len(s.scalars(select(EmailRow).where(EmailRow.kind == "visitor")).all())

    assert waiting() == 2
    assert acme.visitor("/visit/forget", {"visit": codes["vera"]}).status_code == 200
    assert waiting() == 1  # somebody else's stays
    smtp.behavior.rcpt_reply = None
    mail_world.clock.advance(timedelta(minutes=2))
    scheduler.run_due_jobs()
    sent = [to for received in smtp.received[before:] for to in received.rcpt_to]
    assert [to for to in sent if to.endswith("@visitor.example")] == ["max@visitor.example"]  # Alice has a notice, too


@contextmanager
def held_during(world: World, monkeypatch: pytest.MonkeyPatch, step: str) -> Generator[None]:
    """Another write, such as a large import, holds SQLite's one write lock whenever the outbox does `step`."""
    if world.database.dialect_name != "sqlite":
        pytest.skip("SQLite only: PostgreSQL's writes wait for the same rows alone")
    real = getattr(JobOutbox, step)

    def held(*args: Any, **options: Any) -> Any:
        with writing(world.database):
            return real(*args, **options)

    with monkeypatch.context() as patched:
        patched.setattr(storage, "_SQLITE_BUSY_TIMEOUT_MS", 50)
        patched.setattr(JobOutbox, step, held)
        yield


def emails_waiting(world: World) -> int:
    with reading(world.database) as s:
        return len(s.scalars(select(EmailRow).where(EmailRow.kind == "visitor")).all())


@pytest.mark.parametrize("step", ["_store", "_queue"])
def test_a_visitors_email_goes_later_when_the_database_is_busy(
    mail_world: World, smtp: SmtpServer, monkeypatch: pytest.MonkeyPatch, step: str
) -> None:
    acme = Reception(mail_world)
    scheduler = mail_world.state.scheduler
    scheduler.run_due_jobs()
    assert acme.ask().status_code == 202
    with held_during(mail_world, monkeypatch, step):
        scheduler.run_due_jobs()
        scheduler.run_due_jobs()
    assert [r for r in smtp.received if "vera@visitor.example" in r.rcpt_to] == []
    for _ in range(4):
        mail_world.clock.advance(timedelta(minutes=2))
        scheduler.run_due_jobs()
    assert len([r for r in smtp.received if "vera@visitor.example" in r.rcpt_to]) == 1
    visit_code(acme, smtp)
    assert emails_waiting(mail_world) == 0


def test_a_visitors_data_stays_while_their_emails_cant_be_taken_back(
    mail_world: World, smtp: SmtpServer, monkeypatch: pytest.MonkeyPatch
) -> None:
    """ "Delete my data" doesn't say that it's done while an email to them could still go."""
    acme = Reception(mail_world)
    scheduler = mail_world.state.scheduler
    acme.ask()
    for _ in range(3):
        scheduler.run_due_jobs()
    code, _ = visit_code(acme, smtp)
    assert acme.visitor("/visit/confirm", {"visit": code}).status_code == 200
    [booking] = acme.bookings()
    smtp.behavior.rcpt_reply = "451 4.3.0 try again later"
    acme.lib("POST", f"/bookings/{booking['id']}/approve", expect=200)
    scheduler.run_due_jobs()
    assert emails_waiting(mail_world) == 1
    with held_during(mail_world, monkeypatch, "withdraw"):
        refused = acme.visitor("/visit/forget", {"visit": code})
    problem(refused, 503, "database.busy")
    shown = acme.visitor("/visit", {"visit": code}).json()
    assert (shown["state"], shown["name"], emails_waiting(mail_world)) == ("confirmed", "Vera Visitor", 1)
    assert acme.visitor("/visit/forget", {"visit": code}).json() == {"stays": False, "later": 0}
    assert emails_waiting(mail_world) == 0
    smtp.behavior.rcpt_reply = None
    before = len(smtp.received)
    mail_world.clock.advance(timedelta(minutes=5))
    scheduler.run_due_jobs()
    assert [r for r in smtp.received[before:] if "vera@visitor.example" in r.rcpt_to] == []


@pytest.mark.parametrize("by_admin", [False, True])
def test_an_email_queued_while_the_visitor_is_forgotten_doesnt_reach_them(
    mail_world: World, smtp: SmtpServer, monkeypatch: pytest.MonkeyPatch, by_admin: bool
) -> None:
    """The approval's job queues its email after the others were taken back and before the data is gone. The job that
    sends it is due before ours that takes it back, so the request does that itself."""
    acme = Reception(mail_world)
    scheduler = mail_world.state.scheduler
    acme.ask()
    for _ in range(3):
        scheduler.run_due_jobs()
    code, _ = visit_code(acme, smtp)
    assert acme.visitor("/visit/confirm", {"visit": code}).status_code == 200
    [booking] = acme.bookings()
    scheduler.run_due_jobs()
    acme.lib("POST", f"/bookings/{booking['id']}/approve", expect=200)
    withdraw, queued = JobOutbox.withdraw, list[int]()

    def then_an_email_comes(*args: Any, **options: Any) -> None:
        withdraw(*args, **options)
        if queued:
            return
        others = {name: kind for name, kind in scheduler.kinds.items() if name != SEND}
        while claimed := jobs.claim(
            scheduler.db, scheduler.clock(), limit=1, kinds=others, limits=scheduler.job_limits
        ):
            for job in claimed:
                jobs.run(scheduler, job)
        queued.append(emails_waiting(mail_world))

    monkeypatch.setattr(JobOutbox, "withdraw", then_an_email_comes)
    before = len(smtp.received)
    if by_admin:
        done = acme.lib("DELETE", f"{P}/equipment/visitors/{booking['id']}", expect=200)
    else:
        done = acme.visitor("/visit/forget", {"visit": code}).json()
    assert (done, queued) == ({"stays": False, "later": 0}, [1])
    assert emails_waiting(mail_world) == 0
    scheduler.run_due_jobs()
    assert [r for r in smtp.received[before:] if "vera@visitor.example" in r.rcpt_to] == []


@pytest.mark.parametrize("step", ["_store", "_queue"])
def test_any_other_email_a_busy_database_refuses_undoes_nothing(
    mail_world: World, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture, step: str
) -> None:
    """A reset or an invitation is answered as ever: its email is logged as not queued."""
    mail_world.user("vera@visitor.example", "Vera", password=PASSWORD)
    with held_during(mail_world, monkeypatch, step):
        asked = {"email": "vera@visitor.example"}
        answer = mail_world.call("POST", "/api/app/v1/auth/forgot-password", asked)
    assert answer.status_code == 202, answer.text
    assert "an email (reset_password) couldn't be queued" in caplog.text


def test_a_strangers_asks_use_up_nobodys_password_reset(mail_world: World, smtp: SmtpServer) -> None:
    acme = Reception(mail_world)
    mail_world.user("vera@visitor.example", "Vera", password=PASSWORD)
    for _ in range(5):
        assert acme.ask().status_code == 202
    for _ in range(3):
        mail_world.state.scheduler.run_due_jobs()
    visit_code(acme, smtp)
    for received in smtp.received:
        for found in re.findall(r"#visit=([A-Za-z0-9_-]+)", email_text(received.data)):
            mail_world.secrets.secret(found)
    before = len(smtp.received)
    answer = mail_world.call("POST", "/api/app/v1/auth/forgot-password", {"email": "vera@visitor.example"})
    assert answer.status_code == 202, answer.text
    mail_world.state.scheduler.run_due_jobs()
    assert len(smtp.received) == before + 1


def test_a_links_qr_code_holds_its_address(world: World) -> None:
    acme = Reception(world)
    session = world.sign_in(acme.admin, acme.id)
    answer = world.call("POST", QR, {"path": f"book#link={acme.code}"}, session=session, organization=acme.id)
    assert answer.status_code == 200, answer.text
    assert answer.text == qr_svg(acme.url)
    assert answer.headers["content-type"].startswith("image/svg+xml")
    assert answer.headers["cache-control"] == "no-store"
    assert answer.headers["content-security-policy"] == "sandbox"
    assert world.call("POST", QR, {"path": f"book#link={acme.code}"}).status_code == 401


@pytest.mark.parametrize(
    "path",
    [
        "",
        "sign-in",
        "book#link=short",
        "/book#link=" + "a" * 22,
        "book#link=" + "a" * 23,
        "book#link=" + "a" * 21 + "&",
        "book#link=" + "a" * 22 + "\n",
        "visit#visit=" + "a" * 22,
        "https://evil.example/book#link=" + "a" * 22,
    ],
)
def test_only_a_booking_links_address_is_drawn(world: World, path: str) -> None:
    acme = Org(world, "Acme", "alice@x.example")
    acme.app("POST", "/qr.svg", {"path": path}, expect=422)
