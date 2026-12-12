"""Proposals (M9 spec §5.4; part D plan, decisions 7, 8 and 13): what an assistant proposes is kept for the person for
seven days, read back checked as them now, listed newest first, at most 50, and gone when they discard it, lose the
workspace, or are purged."""

import uuid
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import select

from open_scheduler.hooks import User
from open_scheduler.storage import Database
from open_scheduler_ai.booking.context import booking_context
from open_scheduler_ai.booking.draft import Draft, make_draft
from open_scheduler_ai.models import AiProposal
from open_scheduler_ai.proposals import MAX_OPEN, StoredProposal, link_for, store_booking, store_cancel

from .booking.test_propose import answer
from .booking.world import ANNA, AS_ANNA, BEN, World, world
from .helpers import ADMIN

TUESDAY = ("2026-12-15T09:00", "2026-12-15T11:00")


def rows(w: World) -> list[AiProposal]:
    with w.env.scheduler.db.engine.connect() as connection:  # every tenant's
        found = connection.execute(select(AiProposal.__table__)).all()
    return [AiProposal(**row._mapping) for row in found]  # pyright: ignore[reportPrivateUsage]


def drafted(w: World, pack: str, user: str = ANNA, **given: Any) -> tuple[Draft, Any]:
    with w.env.scheduler.session("acme", User(id=user)) as session:
        context = booking_context(
            session, uuid.UUID(w.workspaces[pack]["id"]), "", private_types=True, now=w.env.clock()
        )
    made = make_draft(answer(**given), context)
    assert isinstance(made, Draft), made
    return made, context


def microscope(w: World, start: str = TUESDAY[0], end: str = TUESDAY[1], **more: Any) -> tuple[Draft, Any]:
    scope = w.resources["equipment"]["Confocal microscope"]
    kind = w.types["equipment"]["Booking"]
    return drafted(
        w, "equipment", booking_type=kind, resources=[{"id": scope, "amount": None}], start=start, end=end, **more
    )


def store(w: World, user: str = ANNA, *, draft: tuple[Draft, Any] | None = None) -> StoredProposal:
    made, context = draft or microscope(w)
    with w.env.scheduler.session("acme", User(id=user)) as session:
        return store_booking(session, w.env.scheduler, made, context)


def get(w: World, proposal: object, *, status: int = 200, headers: dict[str, str] = AS_ANNA) -> Any:
    response = w.env.client.get(f"/v1/plugins/ai/proposals/{proposal}", headers=headers)
    assert response.status_code == status, response.text
    return response.json()


def listed(w: World, headers: dict[str, str] = AS_ANNA) -> list[dict[str, Any]]:
    response = w.env.client.get("/v1/plugins/ai/proposals", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()["items"]


def test_a_booking_proposal_reads_back_as_drafted_and_checked_now(db: Database) -> None:
    with world(db) as w:
        made, context = microscope(w)
        stored = store(w, draft=(made, context))
        assert stored.link is None  # no host link and no environment template
        got = get(w, stored.id)
        assert got.keys() == {
            "id",
            "kind",
            "workspace_id",
            "created_at",
            "expires_at",
            "link",
            "draft",
            "labels",
            "check",
            "booking",
        }
        assert (got["kind"], got["workspace_id"], got["booking"], got["link"]) == (
            "booking",
            w.workspaces["equipment"]["id"],
            None,
            None,
        )
        assert datetime.fromisoformat(got["expires_at"]) - datetime.fromisoformat(got["created_at"]) == timedelta(
            days=7
        )
        draft = got["draft"]
        assert draft["start"] == "2026-12-15T09:00:00+01:00" and draft["end"] == "2026-12-15T11:00:00+01:00"
        assert datetime.fromisoformat(draft["start"]) == made.start
        assert draft["resources"] == [{"resource_id": w.resources["equipment"]["Confocal microscope"]}]  # no amount
        assert (draft["rule"], draft["tentative"], draft["booking_type_id"]) == (None, False, made.booking_type_id)
        assert got["labels"]["resources"] == {w.resources["equipment"]["Confocal microscope"]: "Confocal microscope"}
        assert got["check"]["ok"] is True, got["check"]
        booked = {
            "booking_type_id": made.booking_type_id,
            "start": draft["start"],
            "end": draft["end"],
            "resources": [{"resource_id": w.resources["equipment"]["Confocal microscope"]}],
        }
        saved = w.env.client.post("/v1/bookings", json=booked)  # the admin takes the slot meanwhile
        assert saved.status_code == 201, saved.text
        again = get(w, stored.id)
        assert again["check"]["ok"] is False
        assert "booking.conflict" in [e["code"] for e in again["check"]["errors"]], again["check"]


def test_a_series_and_tentative_draft_keep_their_rule(db: Database) -> None:
    with world(db) as w:
        w.env.clock.at = datetime(2027, 2, 15, 9, 0, tzinfo=UTC)
        weekly = {
            "freq": "weekly",
            "interval": 1,
            "by_day": ["TU"],
            "month_day": None,
            "until": "2027-03-31",
            "count": None,
        }
        made, context = microscope(w, "2027-03-02T09:00", "2027-03-02T11:00", repeat=weekly)
        stored = store(w, draft=(replace(made, tentative=True), context))  # as a tentative type's would be
        draft = get(w, stored.id)["draft"]
        assert (draft["rule"], draft["tentative"]) == ("FREQ=WEEKLY;UNTIL=20270331;BYDAY=TU", True)


def test_losing_the_workspace_loses_the_proposal(db: Database) -> None:
    with world(db) as w:
        stored = store(w)
        w.env.hooks.denied = {"workspace.view"}
        assert get(w, stored.id, status=404)["code"] == "ai.proposal_not_found"
        w.env.hooks.denied = set()
        assert rows(w) == []
        get(w, stored.id, status=404)


def test_losing_the_workspace_takes_the_proposal_off_the_list_too(db: Database) -> None:
    """Review of M9 part D, M6: the list didn't ask again, so its summaries (type and resource names) stayed for up to
    seven days after the person lost the workspace."""
    with world(db) as w:
        store(w)
        assert len(listed(w)) == 1
        w.env.hooks.denied = {"workspace.view"}
        assert listed(w) == []
        w.env.hooks.denied = set()
        assert rows(w) == [] and listed(w) == []


def test_a_cancel_proposal_shows_the_booking_while_it_is_active(db: Database) -> None:
    with world(db) as w:
        made, _ = microscope(w)
        body = {
            "booking_type_id": made.booking_type_id,
            "start": "2026-12-15T09:00:00+01:00",
            "end": "2026-12-15T11:00:00+01:00",
            "resources": [{"resource_id": w.resources["equipment"]["Confocal microscope"]}],
            "description": "Imaging run",
        }
        saved = w.env.client.post("/v1/bookings", json=body, headers=AS_ANNA)
        assert saved.status_code == 201, saved.text
        booking_id = saved.json()["id"]
        with w.env.scheduler.session("acme", User(id=ANNA)) as session:
            stored = store_cancel(session, w.env.scheduler, session.bookings.get(uuid.UUID(booking_id)))
        got = get(w, stored.id)
        assert (got["kind"], got["draft"], got["labels"], got["check"]) == ("cancel", None, None, None)
        shown = got["booking"]
        assert shown["id"] == booking_id and shown["private"] is False
        assert (shown["label"], shown["description"], shown["status"]) == (
            "Booking",
            "Imaging run",
            saved.json()["status"],
        )
        assert shown["resources"] == [
            {"id": w.resources["equipment"]["Confocal microscope"], "name": "Confocal microscope"}
        ]
        assert shown["start"] == "2026-12-15T09:00:00+01:00"
        cancelled = w.env.client.post(f"/v1/bookings/{booking_id}/cancel", json={}, headers=AS_ANNA)
        assert cancelled.status_code == 200, cancelled.text
        assert get(w, stored.id)["booking"] is None  # no longer active


def test_a_private_types_booking_shows_its_label_only_even_to_the_admin(db: Database) -> None:
    with world(db) as w:
        sick = w.types["vacation"]["Sick leave"]
        anna = w.resources["vacation"]["Anna Schmidt"]
        body = {
            "booking_type_id": sick,
            "start": "2026-12-16T00:00:00+01:00",
            "end": "2026-12-17T00:00:00+01:00",
            "resources": [{"resource_id": anna}],
            "description": "Flu",
        }
        saved = w.env.client.post("/v1/bookings", json=body)
        assert saved.status_code == 201, saved.text
        with w.env.scheduler.session("acme", User(id=ADMIN)) as session:
            stored = store_cancel(session, w.env.scheduler, session.bookings.get(uuid.UUID(saved.json()["id"])))
        shown = get(w, stored.id, headers={"X-User": ADMIN})["booking"]
        assert shown.keys() == {"id", "start", "end", "resources", "label", "status", "private"}
        assert shown["private"] is True and shown["label"] == "Away"  # the pack's private label
        assert "Flu" not in str(shown) and "Sick" not in str(shown)


def test_someone_elses_proposal_is_not_found(db: Database) -> None:
    with world(db) as w:
        stored = store(w)
        assert get(w, stored.id, status=404, headers={"X-User": BEN})["code"] == "ai.proposal_not_found"
        get(w, stored.id, status=404, headers={"X-User": ADMIN})
        get(w, stored.id, status=404, headers={"X-User": ANNA, "X-Tenant": "globex"})
        delete = w.env.client.delete(f"/v1/plugins/ai/proposals/{stored.id}", headers={"X-User": BEN})
        assert delete.status_code == 404
        assert listed(w, {"X-User": BEN}) == []
        get(w, stored.id)  # still Anna's


def test_an_expired_proposal_is_gone_and_pruned(db: Database) -> None:
    with world(db) as w:
        stored = store(w)
        w.env.clock.move(days=7, minutes=1)
        get(w, stored.id, status=404)
        assert listed(w) == []
        assert len(rows(w)) == 1
        w.env.clock.move(days=1)
        w.env.scheduler.run_due_jobs()
        assert rows(w) == []


def test_the_list_is_newest_first_and_the_51st_drops_the_oldest(db: Database) -> None:
    with world(db) as w:
        made = microscope(w)
        first = store(w, draft=made)
        for _ in range(MAX_OPEN - 1):
            w.env.clock.move(seconds=1)
            store(w, draft=made)
        assert len(listed(w)) == MAX_OPEN
        w.env.clock.move(seconds=1)
        last = store(w, draft=made)
        items = listed(w)
        assert len(items) == MAX_OPEN and items[0]["id"] == str(last.id)
        assert str(first.id) not in {item["id"] for item in items}
        assert items[0].keys() == {"id", "kind", "workspace_id", "created_at", "expires_at", "summary"}
        assert items[0]["summary"] == "Booking: Confocal microscope"
        response = w.env.client.delete(f"/v1/plugins/ai/proposals/{last.id}", headers=AS_ANNA)
        assert response.status_code == 204
        get(w, last.id, status=404)
        assert w.env.client.delete(f"/v1/plugins/ai/proposals/{last.id}", headers=AS_ANNA).status_code == 404


class Host:
    def share_default(self) -> str:
        return "all"

    def proposal_link(self, tenant_id: str, workspace_id: str, proposal_id: str) -> str | None:
        return f"https://app.example/{tenant_id}/{workspace_id}?proposal={proposal_id}"


def test_the_link_is_the_hosts_else_the_environments_else_none(db: Database) -> None:
    with world(db) as w:
        workspace = w.workspaces["equipment"]["id"]
        some = uuid.uuid4()
        assert link_for(w.env.scheduler, w.env.ai, "acme", workspace, some) is None
        w.env.ai._environ = {"OPEN_SCHEDULER_AI_PROPOSAL_URL": "https://x.example/{organization}/w/{workspace}#p={id}"}  # pyright: ignore[reportPrivateUsage]
        w.env.ai._environment = None  # pyright: ignore[reportPrivateUsage]
        assert link_for(w.env.scheduler, w.env.ai, "a/b c", workspace, some) == (
            f"https://x.example/a%2Fb%20c/w/{workspace}#p={some}"
        )
        w.env.ai.attach(Host())  # type: ignore[arg-type]
        assert link_for(w.env.scheduler, w.env.ai, "acme", workspace, some) == (
            f"https://app.example/acme/{workspace}?proposal={some}"
        )
        stored = store(w)
        assert stored.link == f"https://app.example/acme/{workspace}?proposal={stored.id}"
        assert get(w, stored.id)["link"] == stored.link


def test_purging_a_person_removes_their_proposals(db: Database) -> None:
    with world(db) as w:
        store(w)
        kept = store(w, ADMIN)
        answer_ = w.env.client.delete("/v1/users", params={"id": ANNA})
        assert answer_.status_code in (200, 204), answer_.text
        assert [row.id for row in rows(w)] == [kept.id]
