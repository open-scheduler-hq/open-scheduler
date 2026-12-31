"""Done-when 1 and 3 (M10 spec §1.4, §5.4, §6.4, §9): the emails the app sends for the products' notices, through the
test SMTP server as the app renders them, in English and in German. Each says what happened in the product's words:
Leave's request, its first stage approved, approved and declined (the leave type's name and the dates); Equipment's
"booked for you" (the category); Planning's "planned on" (the project). None says the engine's words (workspace,
resource, booking type: Arbeitsbereich, Ressource, Ressourcentyp, Buchungsart, Buchungstyp; nor English ones in a
German email), in its subject, its text or its HTML; Planning's says no booking or type either (Buchung, Typ, Art).
The words are those of the web's checks (`js/app-web/src/products/equipment/admin-words.ts`,
`js/app-web/test/planning.ts`). A link is an address, not a word, so links are left out of the check."""

import html
import re
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from email import message_from_bytes
from email.message import EmailMessage
from email.policy import default
from typing import Any

import pytest

from open_scheduler.hooks import User
from open_scheduler.schemas import Principal, RoleAssignmentIn
from open_scheduler_app.storage import UserRow, writing

from ..smtp_server import SmtpServer
from .conftest import World
from .test_people_links import Org

LEAVE, EQUIPMENT, PLANNING = "products.leave", "products.equipment", "products.planning"
P = "/plugins/products"

# At a word's start (no letter or digit before it), any case, to the end of its word (admin-words.ts).
_START, _REST = r"(?<![^\W_])", r"[^\W_]*"
ENGINE = {
    "en": ("workspace", "resource", r"booking[\s-]+type"),
    "de": ("arbeitsbereich", "ressourcentyp", "ressource", "buchungsart", "buchungstyp"),
}
ENGINE_WORDS = {
    "en": re.compile(rf"{_START}(?:{'|'.join(ENGINE['en'])}){_REST}", re.IGNORECASE),
    "de": re.compile(rf"{_START}(?:{'|'.join((*ENGINE['de'], *ENGINE['en']))}){_REST}", re.IGNORECASE),
}
BOOKING_WORDS = {  # Planning's own (planning.ts)
    "en": re.compile(rf"{_START}(?:over)?(?:book|type){_REST}", re.IGNORECASE),
    "de": re.compile(
        rf"{_START}(?:(?:über|aus)?(?:ge)?buch{_REST}|typ{_REST}|art(?![^\W_])|(?:over)?book{_REST})", re.IGNORECASE
    ),
}
LINK = re.compile(r"https?://\S+")

WORDS = {  # the products' words in each language (the setup's names) and the dates as the emails write them
    "en": {
        "vacation": "Vacation",
        "march": "Monday, March 1, 2027 – Wednesday, March 3, 2027",
        "april": "Monday, April 5, 2027 – Tuesday, April 6, 2027",
        "december": "Tuesday, December 15, 2026, 10:00 – Tuesday, December 15, 2026, 12:00",
    },
    "de": {
        "vacation": "Urlaub",
        "march": "Montag, 1. März 2027 – Mittwoch, 3. März 2027",
        "april": "Montag, 5. April 2027 – Dienstag, 6. April 2027",
        "december": "Dienstag, 15. Dezember 2026, 10:00 – Dienstag, 15. Dezember 2026, 12:00",
    },
}


@dataclass(frozen=True)
class Email:
    to: str
    subject: str
    text: str  # the plain text part
    shown: str  # the HTML part as it reads: without its tags

    def words(self) -> str:
        """Everything the reader reads, links left out."""
        return LINK.sub(" ", "\n".join((self.subject, self.text, self.shown)))


def _part(message: EmailMessage, kind: str) -> str:
    for part in message.walk():
        if part.get_content_type() == kind:
            return str(part.get_content())
    raise AssertionError(f"no {kind} part")


def emails(smtp: SmtpServer) -> list[Email]:
    found: list[Email] = []
    for received in smtp.received:
        message = message_from_bytes(received.data, policy=default)
        shown = html.unescape(re.sub(r"<[^>]*>", " ", _part(message, "text/html")))
        (to,) = received.rcpt_to
        found.append(Email(to, str(message["Subject"]), _part(message, "text/plain"), shown))
    return found


def said(email: Email, *lines: str) -> str | None:
    """Which of `lines` the email says, in its text and its HTML alike: the first, else None."""
    return next((line for line in lines if line in email.text and line in email.shown), None)


def forbidden(email: Email, language: str, *, planning: bool = False) -> list[str]:
    text = email.words()
    said = ENGINE_WORDS[language].findall(text)
    return [*said, *(BOOKING_WORDS[language].findall(text) if planning else [])]


class Office(Org):
    """Acme in `language`, its members reading it: Ben manages Anna; Hana is Leave's HR; Bob borrows equipment and is
    on the plan. Every person is linked to their account."""

    def __init__(self, world: World, language: str) -> None:
        super().__init__(world, "Acme", "alice@x.example")
        self.language = language
        self.app("PATCH", "/organization", {"language": language}, expect=200)
        self.workspaces: dict[str, str] = {}
        answers: dict[str, dict[str, Any]] = {
            LEAVE: {},
            EQUIPMENT: {"sites": ["Berlin"]},
            PLANNING: {"teams": ["Engineering"], "first_project": "Apollo"},
        }
        for product, given in answers.items():
            made = self.app("POST", f"/products/{product}", {"answers": given}, expect=201)
            self.workspaces[product] = str(made["workspace_id"])
        self.users = {name: self.member(f"{name}@x.example") for name in ("ben", "anna", "hana", "bob")}
        with writing(world.database) as s:
            for user in (self.admin, *self.users.values()):
                found = s.get(UserRow, user.id)
                assert found is not None
                found.locale, found.time_zone = language, "Europe/Berlin"
        self.persons = {"ben": self.person("Ben", "ben@x.example")}
        manager = {"manager": self.persons["ben"]["id"]}
        made = self.lib("POST", f"{P}/people", {"name": "Anna", "fields": {"email": "anna@x.example", **manager}},
                        expect=201)  # fmt: skip
        self.persons["anna"] = made
        self.persons["bob"] = self.person("Bob", "bob@x.example")
        for name in ("ben", "anna", "bob"):
            assert self.user_of(self.persons[name]) == str(self.users[name].id), name
        with world.state.scheduler.session(str(self.id), User(id=str(self.admin.id))) as ss:
            (hr,) = ss.roles.list(external_id=f"product:{LEAVE}:hr").items
            who = Principal(kind="user", id=str(self.users["hana"].id))
            ss.role_assignments.create(
                RoleAssignmentIn(role_id=hr.id, principal=who, workspace_id=uuid.UUID(self.workspaces[LEAVE]))
            )

    def leave_type(self, name: str) -> str:
        found = self.lib("GET", f"/booking-types?workspace_id={self.workspaces[LEAVE]}", expect=200)["items"]
        return next(str(t["id"]) for t in found if t["name"] == name)

    def request(self, start: str, end: str) -> Any:
        body = {
            "booking_type_id": self.leave_type(WORDS[self.language]["vacation"]),
            "resources": [{"resource_id": self.persons["anna"]["id"]}],
            "start": start,
            "end": end,
        }
        return self.lib("POST", "/bookings", body, expect=201, user=self.users["anna"])

    def act(self, booking: Any, what: str, name: str, body: Any = None) -> Any:
        return self.lib("POST", f"/bookings/{booking['id']}/{what}", body or {}, expect=200, user=self.users[name])

    def mail(self) -> None:
        """The notices' deliveries run: each email goes out."""
        for _ in range(3):
            self.world.state.scheduler.run_due_jobs()


@pytest.fixture(params=["en", "de"])
def office(request: pytest.FixtureRequest, mail_world: World) -> Iterator[Office]:
    yield Office(mail_world, str(request.param))


def by_recipient(smtp: SmtpServer, start: int = 0) -> dict[str, list[Email]]:
    found: dict[str, list[Email]] = {}
    for email in emails(smtp)[start:]:
        found.setdefault(email.to, []).append(email)
    return found


def test_leaves_emails_say_what_happened_in_leaves_words(office: Office, smtp: SmtpServer) -> None:
    language, words = office.language, WORDS[office.language]
    vacation = words["vacation"]
    asked = office.request("2027-02-28T23:00:00Z", "2027-03-03T23:00:00Z")  # 1 to 3 March, in Berlin
    office.mail()
    office.act(asked, "approve", "ben")
    office.mail()
    office.act(asked, "approve", "hana")
    office.mail()
    other = office.request("2027-04-04T22:00:00Z", "2027-04-06T22:00:00Z")  # 5 and 6 April
    office.mail()
    office.act(other, "decline", "ben", {"comment": "Offsite"})
    office.mail()
    sent = by_recipient(smtp)
    for found in sent.values():
        for email in found:
            assert forbidden(email, language) == [], (email.subject, email.text)
    if language == "en":
        assert [e.subject for e in sent["ben@x.example"]] == [f"Anna asked for {vacation}"] * 2
        assert [e.subject for e in sent["hana@x.example"]] == [f"Anna asked for {vacation}"]
        assert [e.subject for e in sent["anna@x.example"]] == [
            f"Ben approved the first stage of a {vacation} request for Anna",
            f"{vacation} for Anna approved",
            f"{vacation} for Anna declined",
        ]
    else:
        assert [e.subject for e in sent["ben@x.example"]] == [f"Anna hat beantragt: {vacation}"] * 2
        assert [e.subject for e in sent["hana@x.example"]] == [f"Anna hat beantragt: {vacation}"]
        assert [e.subject for e in sent["anna@x.example"]] == [
            f"Ben hat die erste Stufe eines Antrags auf {vacation} für Anna genehmigt",
            f"{vacation} für Anna genehmigt",
            f"{vacation} für Anna abgelehnt",
        ]
    waits = "Waiting for: HR" if language == "en" else "Wartet auf: Personalabteilung"
    assert [waits in email.text for email in sent["anna@x.example"]] == [True, False, False]  # the first stage's alone
    dates = [words["march"], words["april"]]
    assert [said(e, *dates) for e in sent["ben@x.example"]] == dates
    assert [said(e, *dates) for e in (*sent["hana@x.example"], *sent["anna@x.example"])] == [words["march"]] * 3 + [
        words["april"]
    ]


COMMENT = {"en": "Comment:", "de": "Kommentar:"}


def comment(email: Email, language: str) -> str | None:
    """The comment the email passes on, in its text and its HTML alike; None when it has none."""
    found = re.search(rf"^{COMMENT[language]} ([^\r\n]+)", email.text, re.MULTILINE)
    if found is None:
        assert COMMENT[language] not in email.shown, email.shown
        return None
    assert found.group(0) in email.shown, email.shown
    return found.group(1)


def test_leaves_emails_pass_on_the_comment_given(office: Office, smtp: SmtpServer) -> None:
    """Spec §5.4: an approver's comment reaches the employee (approved, first stage approved, declined), the next
    stage's approver, and a withdrawal's reason the manager; an email for an action without one has no comment line."""
    language = office.language
    asked = office.request("2027-02-28T23:00:00Z", "2027-03-03T23:00:00Z")
    office.mail()
    office.act(asked, "approve", "ben", {"comment": "Fine by me"})
    office.mail()
    office.act(asked, "approve", "hana", {"comment": "Enjoy"})
    office.mail()
    other = office.request("2027-04-04T22:00:00Z", "2027-04-06T22:00:00Z")
    office.mail()
    office.act(other, "decline", "ben", {"comment": "Offsite"})
    office.mail()
    third = office.request("2027-05-02T22:00:00Z", "2027-05-04T22:00:00Z")
    office.mail()
    office.act(third, "cancel", "anna", {"comment": "Plans changed"})
    office.mail()
    sent = by_recipient(smtp)
    for found in sent.values():
        for email in found:
            assert forbidden(email, language) == [], (email.subject, email.text)
    assert [comment(e, language) for e in sent["anna@x.example"]] == ["Fine by me", "Enjoy", "Offsite"]
    assert [comment(e, language) for e in sent["hana@x.example"]] == ["Fine by me"]  # the first stage's, passed on
    assert [comment(e, language) for e in sent["ben@x.example"]] == [None, None, None, "Plans changed"]


def test_a_leave_requests_email_names_whose_leave_it_is(office: Office, smtp: SmtpServer) -> None:
    """Spec §5.4: "Anna asked for 3 days of vacation, 23–27 December": the manager's and HR's emails name Anna."""
    asked = office.request("2027-02-28T23:00:00Z", "2027-03-03T23:00:00Z")
    office.mail()
    office.act(asked, "approve", "ben")
    office.mail()
    sent = by_recipient(smtp)
    for email in (*sent["ben@x.example"], *sent["hana@x.example"]):
        assert "Anna" in f"{email.subject}\n{email.text}" and "Anna" in email.shown, (email.subject, email.text)
    (to_hr,) = sent["hana@x.example"]
    assert "Ben" not in to_hr.subject  # Ben approved the first stage: he didn't ask


def test_a_withdrawals_email_names_whose_leave_it_is(office: Office, smtp: SmtpServer) -> None:
    """Spec §5.4: a request withdrawn tells its approver whose it was, as the request did (a manager may withdraw
    leave too, so the actor wouldn't say it)."""
    vacation = WORDS[office.language]["vacation"]
    asked = office.request("2027-02-28T23:00:00Z", "2027-03-03T23:00:00Z")
    office.mail()
    office.act(asked, "cancel", "anna", {"comment": "Plans changed"})
    office.mail()
    (_, withdrawn) = by_recipient(smtp)["ben@x.example"]
    expected = {"en": f"{vacation} for Anna withdrawn", "de": f"{vacation} für Anna zurückgezogen"}
    assert withdrawn.subject == expected[office.language]
    assert forbidden(withdrawn, office.language) == [], (withdrawn.subject, withdrawn.text)


def test_equipments_and_plannings_emails_use_their_words(office: Office, smtp: SmtpServer) -> None:
    language, words = office.language, WORDS[office.language]
    bob = str(office.users["bob"].id)
    overview = office.lib("GET", f"{P}/equipment", expect=200)
    category = overview["categories"][0]
    item = office.lib(
        "POST", f"{P}/equipment/items", {"category_id": category["resource_type_id"], "name": "Beamer 1"}, expect=201
    )
    booking = {
        "booking_type_id": category["booking_type_id"],
        "resources": [{"resource_id": item["id"]}],
        "start": "2026-12-15T09:00:00Z",
        "end": "2026-12-15T11:00:00Z",
        "booked_for": bob,
    }
    office.lib("POST", "/bookings", booking, expect=201)
    office.mail()
    (lent,) = by_recipient(smtp)["bob@x.example"]
    planned_from = len(smtp.received)
    (apollo,) = [p["booking_type_id"] for p in office.lib("GET", f"{P}/planning", expect=200)["projects"]]
    allocation = {
        "booking_type_id": apollo,
        "resources": [{"resource_id": office.persons["bob"]["id"], "amount": 4}],
        "start": "2027-04-04T22:00:00Z",
        "end": "2027-04-06T22:00:00Z",
        "booked_for": bob,
    }
    office.lib("POST", "/bookings", allocation, expect=201)
    office.mail()
    (planned,) = by_recipient(smtp, planned_from)["bob@x.example"]
    assert forbidden(lent, language) == [], (lent.subject, lent.text)
    assert forbidden(planned, language, planning=True) == [], (planned.subject, planned.text)
    name = category["name"]
    if language == "en":
        assert (lent.subject, planned.subject) == (f"Booked for you: Beamer 1 ({name})", "You’re planned on Apollo")
    else:
        assert (lent.subject, planned.subject) == (
            f"Für Sie gebucht: Beamer 1 ({name})",
            "Sie sind für Apollo eingeplant",
        )
    assert (said(lent, words["december"]), said(planned, words["april"])) == (words["december"], words["april"])


def test_the_check_finds_the_words() -> None:
    """The check itself, so a pattern that finds nothing can't pass the tests above."""
    german = Email("x", "Ihr Arbeitsbereich", "Die Buchungsart und der workspace", "Eine Ressource")
    assert forbidden(german, "de") == ["Arbeitsbereich", "Buchungsart", "workspace", "Ressource"]
    english = Email("x", "Your booking type", "Resources", "https://x.example/workspaces/1")
    assert forbidden(english, "en") == ["booking type", "Resources"]
    assert forbidden(Email("x", "Eine Buchung, gebucht", "Typ", "Art"), "de", planning=True) == [
        "Buchung", "gebucht", "Typ", "Art",
    ]  # fmt: skip
