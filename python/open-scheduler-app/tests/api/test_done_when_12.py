"""Done-when 12 (M7 spec §1.4; part E plan, Task 8): emails, end to end, through the test SMTP server. An emailed
invitation is accepted through its link's code; Bob's booking request emails Alice, an approver who reads German, in
German with the booking's link and `List-Unsubscribe`; once Alice switches that email off, the next request reaches
her inbox only."""

import re
import uuid
from dataclasses import dataclass
from decimal import Decimal
from email import message_from_bytes
from email.policy import default
from typing import Any

from open_scheduler.hooks import User
from open_scheduler.schemas import (
    BookingTypeIn,
    NodeIn,
    Principal,
    ResourceIn,
    ResourceTypeIn,
    RoleAssignmentIn,
    WorkspaceIn,
)
from open_scheduler_app.storage import MembershipRow, UserRow, reading, writing

from ..helpers import LOCAL, PASSWORD
from ..smtp_server import SmtpServer
from .conftest import World, email_text

APP = "/api/app/v1"


def test_an_emailed_invitation_is_accepted_through_its_link(mail_world: World, smtp: SmtpServer) -> None:
    alice = mail_world.user("alice@x.example", "Alice")
    acme = mail_world.organization("Acme", alice)
    mail_world.state.scheduler.bootstrap_owner(str(acme), str(alice.id))
    session = mail_world.sign_in(alice, acme)
    body = {"email": "dave@x.example", "groups": [], "roles": []}
    made = mail_world.call("POST", f"{APP}/organization/invitations", body, session=session, organization=acme)
    assert made.status_code == 201, made.text
    assert mail_world.state.scheduler.run_due_jobs().done >= 1
    [received] = smtp.received
    assert received.rcpt_to == ("dave@x.example",)
    found = re.search(rf"{re.escape(LOCAL)}/invitation#code=([A-Za-z0-9_-]+)", email_text(received.data))
    assert found is not None
    signed_up = mail_world.call(
        "POST",
        f"{APP}/auth/sign-up",
        {"email": "dave@x.example", "password": PASSWORD, "name": "Dave", "invitation": found.group(1)},
    )
    assert signed_up.status_code == 200, signed_up.text
    with reading(mail_world.database) as s:
        dave = s.query(UserRow).filter(UserRow.email == "dave@x.example").one()
        assert s.get(MembershipRow, (acme, dave.id)) is not None


@dataclass
class Office:
    world: World
    acme: uuid.UUID
    alice: UserRow  # the owner, who approves; reads German
    bob: UserRow  # a member, who books his own leave
    leave: uuid.UUID  # needs approval
    bobs_row: uuid.UUID  # Bob's resource

    def request(self, day: int) -> str:
        body = {
            "booking_type_id": str(self.leave),
            "start": f"2027-01-{11 + day:02d}T09:00:00Z",
            "end": f"2027-01-{11 + day:02d}T17:00:00Z",
            "resources": [{"resource_id": str(self.bobs_row), "amount": None}],
            "booked_for": str(self.bob.id),
        }
        session = self.world.sessions.get(self.bob.id) or self.world.sign_in(self.bob, self.acme)
        made = self.world.call("POST", "/api/v1/bookings", body, session=session, organization=self.acme)
        assert made.status_code == 201, made.text
        booking: dict[str, Any] = made.json()["booking"] if "booking" in made.json() else made.json()
        assert booking["status"] == "requested", booking
        return booking["id"]

    def as_alice(self, method: str, path: str, body: Any = None) -> Any:
        session = self.world.sessions.get(self.alice.id) or self.world.sign_in(self.alice, self.acme)
        return self.world.call(method, path, body, session=session, organization=self.acme)


def office_in(world: World) -> Office:
    alice = world.user("alice@x.example", "Alice")
    bob = world.user("bob@x.example", "Bob")
    with writing(world.database) as s:
        row = s.get(UserRow, alice.id)
        assert row is not None
        row.locale = "de"
    acme = world.organization("Acme", alice)
    with writing(world.database) as s:
        s.add(MembershipRow(organization_id=acme, user_id=bob.id, joined_at=world.clock.now()))
    scheduler = world.state.scheduler
    scheduler.bootstrap_owner(str(acme), str(alice.id))
    with scheduler.session(str(acme), User(id=str(alice.id), display_name="Alice")) as s:
        team = s.workspaces.create(WorkspaceIn(name="Team"))
        person = s.resource_types.create(ResourceTypeIn(name="Person", default_capacity=Decimal(1)))
        bobs_row = s.resources.create(
            ResourceIn(resource_type_id=person.id, name="Bob", capacity=Decimal(1), user_id=str(bob.id))
        )
        s.nodes.create(team.id, NodeIn(resource_id=bobs_row.id))
        leave = s.booking_types.create(BookingTypeIn(workspace_id=team.id, name="Leave", approval="required"))
        member = next(role for role in s.roles.presets() if str(role.preset) == "member")
        principal = Principal(kind="user", id=str(bob.id))
        s.role_assignments.create(RoleAssignmentIn(role_id=member.id, principal=principal, workspace_id=team.id))
    return Office(world, acme, alice, bob, leave.id, bobs_row.id)


def test_a_request_emails_the_approver_in_german_until_she_switches_it_off(mail_world: World, smtp: SmtpServer) -> None:
    office = office_in(mail_world)
    first = office.request(day=0)
    mail_world.state.scheduler.run_due_jobs()
    [received] = smtp.received
    message = message_from_bytes(received.data, policy=default)
    assert received.rcpt_to == ("alice@x.example",)
    assert message["Subject"] == "Eine Buchung wartet auf Ihre Genehmigung"
    assert message["List-Unsubscribe"] == f"<{LOCAL}/o/{office.acme}/settings/notifications>"
    text = email_text(received.data)
    assert f"{LOCAL}/o/{office.acme}/bookings/{first}" in text
    assert "Wann:" in text and "Leave" in text

    switched = office.as_alice(
        "PUT",
        f"{APP}/me/notifications",
        {"settings": [{"kind": "booking.requested", "channel": "email.email", "enabled": False}]},
    )
    assert switched.status_code == 200, switched.text
    second = office.request(day=1)
    mail_world.state.scheduler.run_due_jobs()
    assert len(smtp.received) == 1  # no new email
    inbox = office.as_alice("GET", "/api/v1/notices")
    assert inbox.status_code == 200, inbox.text
    subjects = [item.get("subject_id") for item in inbox.json()["items"] if item["kind"] == "booking.requested"]
    assert set(subjects) == {first, second}
