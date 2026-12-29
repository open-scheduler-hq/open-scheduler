"""AI workspace setup (M9 spec §3.1–3.4): a setup row per description, its turns as jobs,
each answer checked as applying would check it, repaired with the errors at most twice; nothing is made."""

import contextlib
import copy
import json
import logging
import re
import sqlite3
import threading
import time
import uuid
from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import update
from sqlalchemy.exc import IntegrityError

from open_scheduler.hooks import User
from open_scheduler.service import jobs
from open_scheduler.service.plugin_jobs import queue
from open_scheduler.storage import Database
from open_scheduler_ai.models import RUNNING_SQL, AiSetup
from open_scheduler_ai.providers import Completion, ProviderError, ProviderSettings
from open_scheduler_ai.providers.openai import OpenAIProvider
from open_scheduler_ai.setup.turns import RUNNING
from open_scheduler_ai.testing import FakeProvider

from ..helpers import ADMIN, Env, call, client_for, hold_for, hurry, own_key
from ..providers.wire import KEY as WIRE_KEY
from ..providers.wire import Wire, exchange, ok

LAB: dict[str, Any] = json.loads(
    (Path(__file__).parents[3] / "open-scheduler" / "tests" / "templates" / "lab.json").read_text()
)
DESCRIPTION = "A lab with three microscopes"


def lab(**changes: Any) -> dict[str, Any]:
    document = copy.deepcopy(LAB)
    document.pop("bookings", None)
    document.update(changes)
    return document


def answer(template: dict[str, Any] | None = None, summary: str = "A lab.") -> dict[str, Any]:
    return {"template": lab() if template is None else template, "summary": summary}


BAD = answer(lab(resources=[{"ref": "m1", "type": {"$ref": "nowhere"}, "name": "M"}], tree=[]))


def start(env: Env, *, samples: bool = False, status: int = 202, headers: dict[str, str] | None = None) -> str:
    body = {"description": DESCRIPTION, "locale": "en", "samples": samples}
    made = call(env.client, "POST", "/setup", body, status=status, headers=headers)
    return made["id"] if status == 202 else ""


def got(env: Env, setup_id: str, *, status: int = 200, headers: dict[str, str] | None = None) -> dict[str, Any]:
    return call(env.client, "GET", f"/setup/{setup_id}", status=status, headers=headers)


def ready(env: Env) -> None:
    call(env.client, "PUT", "/settings", own_key(), status=200)


def workspaces(env: Env) -> list[Any]:
    return env.client.get("/v1/workspaces").json()["items"]


def requests(env: Env) -> list[Completion]:
    return env.made.fake.requests


def test_a_valid_answer_is_done_with_its_preview_and_nothing_made(db: Database) -> None:
    with client_for(db, fake=FakeProvider(replies=[answer()])) as env:
        ready(env)
        setup_id = start(env)
        assert got(env, setup_id)["state"] == "queued"
        env.scheduler.run_due_jobs()
        found = got(env, setup_id)
        assert (found["state"], found["turn"], found["summary"]) == ("done", 1, "A lab.")
        assert found["template"] == lab() and found["usage"] == {"input_tokens": 10, "output_tokens": 5}
        assert found["warnings"] == [] and found.get("errors") is None
        assert workspaces(env) == []  # the dry run kept nothing
        [request] = requests(env)
        assert DESCRIPTION in request.messages[0].text and request.stream


def test_a_nul_in_the_description_is_refused_and_one_in_the_summary_dropped(db: Database) -> None:
    """PostgreSQL can't store a NUL in text, so the description's is a 422 (on every
    database), and the model's summary is stored without one."""
    reply = {**answer(), "summary": "A\x00 lab."}
    with client_for(db, fake=FakeProvider(replies=[reply])) as env:
        ready(env)
        refused = call(env.client, "POST", "/setup", {"description": "A lab\x00 with microscopes"}, status=422)
        assert [(e["path"][-1], e["params"].get("reason")) for e in refused["errors"]] == [
            ("description", "nul_character")
        ]
        setup_id = start(env)
        env.scheduler.run_due_jobs()
        found = got(env, setup_id)
        assert (found["state"], found["summary"]) == ("done", "A lab.")


def test_a_repair_sends_the_answer_and_its_errors_and_usage_adds_up(db: Database) -> None:
    with client_for(db, fake=FakeProvider(replies=[BAD, BAD, answer()])) as env:
        ready(env)
        setup_id = start(env)
        env.scheduler.run_due_jobs()
        found = got(env, setup_id)
        assert (found["state"], found["turn"]) == ("done", 3)
        assert found["usage"] == {"input_tokens": 30, "output_tokens": 15}
        repair = requests(env)[1]
        assert [m.role for m in repair.messages] == ["user", "assistant", "user"]
        assert json.loads(repair.messages[1].text) == BAD
        assert "unknown_ref" in repair.messages[2].text


def test_three_failed_turns_fail_with_the_last_errors_and_the_draft(db: Database) -> None:
    with client_for(db, fake=FakeProvider(replies=[BAD])) as env:
        ready(env)
        setup_id = start(env)
        env.scheduler.run_due_jobs()
        found = got(env, setup_id)
        assert (found["state"], found["turn"]) == ("failed", 3) and len(requests(env)) == 3
        assert found["template_draft"] == BAD["template"] and found.get("template") is None
        assert [(e["path"], e["params"].get("reason")) for e in found["errors"]] == [
            (["template", "resources", 0, "type"], "unknown_ref")
        ]


@pytest.mark.parametrize("code", ["ai.timeout", "ai.too_long", "ai.refused", "ai.key_refused"])
def test_a_provider_failure_other_than_a_bad_answer_is_final(db: Database, code: str) -> None:
    with client_for(db, fake=FakeProvider(replies=[ProviderError(code, "details")])) as env:
        ready(env)
        setup_id = start(env)
        env.scheduler.run_due_jobs()
        found = got(env, setup_id)
        assert (found["state"], found["turn"], len(requests(env))) == ("failed", 1, 1)
        assert [e["code"] for e in found["errors"]] == [code]


def test_an_answer_that_isnt_json_is_repaired(db: Database) -> None:
    with client_for(db, fake=FakeProvider(replies=[ProviderError("ai.bad_answer", "prose"), answer()])) as env:
        ready(env)
        setup_id = start(env)
        env.scheduler.run_due_jobs()
        assert (got(env, setup_id)["state"], got(env, setup_id)["turn"]) == ("done", 2)
        repair = requests(env)[1]
        assert [m.role for m in repair.messages] == ["user"]
        assert "wasn't one JSON object" in repair.messages[0].text


def test_prose_through_a_real_compatible_adapter_is_repaired(db: Database) -> None:
    """A local model that answers prose: the real adapter's `ai.bad_answer`, then a repair."""
    prose = exchange("openai_completion")
    prose["choices"][0]["message"]["content"] = "Here is a template for your lab with three microscopes."
    valid = exchange("openai_completion")
    valid["choices"][0]["message"]["content"] = json.dumps(answer())
    wire = Wire(ok(prose), ok(valid))

    def factory(settings: ProviderSettings) -> OpenAIProvider:
        given = ProviderSettings(kind="openai_compatible", model="llama3.3", base_url="http://ollama.internal:11434/v1")
        return OpenAIProvider(given, allow_private=True, environ={}, network=wire.network)

    with client_for(db, {"OPEN_SCHEDULER_AI_PRIVATE_NETWORKS": "true"}, factory=factory) as env:
        ready(env)
        setup_id = start(env)
        env.scheduler.run_due_jobs()
        found = got(env, setup_id)
        assert (found["state"], found["turn"]) == ("done", 2)
        assert len(wire.requests) == 2 and "wasn't one JSON object" in wire.body(1)["messages"][1]["content"]
        assert WIRE_KEY not in json.dumps(found)


def test_ids_in_an_answer_are_repaired_and_never_match_the_organizations_records(db: Database) -> None:
    with_ids = lab()
    with_ids["resource_types"] = [{**with_ids["resource_types"][0], "external_id": "products.instrument"}]
    with client_for(db, fake=FakeProvider(replies=[answer(with_ids), answer()])) as env:
        env.client.post("/v1/resource-types", json={"name": "Microscope", "external_id": "products.instrument"})
        ready(env)
        setup_id = start(env)
        env.scheduler.run_due_jobs()
        found = got(env, setup_id)
        assert (found["state"], found["turn"]) == ("done", 2)
        repair = requests(env)[1].messages[2].text
        assert "ai_ids" in repair and '"resource_types", 0, "external_id"' in repair.replace("'", '"')
        assert "external_id" not in json.dumps(found["template"])
        for request in requests(env):
            assert "products.instrument" not in request.system


def test_without_samples_an_answers_bookings_are_dropped(db: Database) -> None:
    with client_for(db, fake=FakeProvider(replies=[answer(copy.deepcopy(LAB))])) as env:
        ready(env)
        setup_id = start(env, samples=False)
        env.scheduler.run_due_jobs()
        found = got(env, setup_id)
        assert found["state"] == "done" and "bookings" not in found["template"]


def test_with_samples_the_dry_run_makes_them_and_a_rejected_one_is_a_warning(db: Database) -> None:
    document = copy.deepcopy(LAB)
    late = {"$relative": {"anchor": "week", "days": 40, "time": "10:00"}}  # past the 14-day notice
    document["bookings"].append(
        {
            **document["bookings"][0],
            "start": late,
            "end": late | {"$relative": {"anchor": "week", "days": 40, "time": "12:00"}},
        }
    )
    with client_for(db, fake=FakeProvider(replies=[answer(document)])) as env:
        ready(env)
        setup_id = start(env, samples=True)
        env.scheduler.run_due_jobs()
        found = got(env, setup_id)
        assert found["state"] == "done" and len(found["template"]["bookings"]) == 3
        assert [(w["path"], w["left_out"]) for w in found["warnings"]] == [(["template", "bookings", 2], True)]
        assert workspaces(env) == []


def test_a_person_who_lost_tenant_admin_spends_nothing(db: Database) -> None:
    with client_for(db, fake=FakeProvider(replies=[answer()])) as env:
        ready(env)
        setup_id = start(env)
        env.hooks.denied.add("tenant.admin")
        env.scheduler.run_due_jobs()
        env.hooks.denied.clear()
        found = got(env, setup_id)
        assert (found["state"], [e["code"] for e in found["errors"]], requests(env)) == ("failed", ["forbidden"], [])


def test_a_permission_the_template_needs_fails_at_once(db: Database) -> None:
    """The dry run asks as the person: assigning roles needs `role.assign`, which the person lacks."""
    with client_for(db, fake=FakeProvider(replies=[answer()])) as env:
        ready(env)
        setup_id = start(env)
        env.hooks.denied.add("role.assign")
        env.scheduler.run_due_jobs()
        found = got(env, setup_id)
        assert (found["state"], found["turn"], len(requests(env))) == ("failed", 1, 1)
        assert [e["code"] for e in found["errors"]] == ["forbidden"]


def test_the_ceiling_stops_a_repair_after_counting_the_first_turn(db: Database) -> None:
    with client_for(db, fake=FakeProvider(replies=[BAD, answer()])) as env:
        call(env.client, "PUT", "/settings", own_key(ceiling=15), status=200)
        setup_id = start(env)
        env.scheduler.run_due_jobs()
        found = got(env, setup_id)
        assert (found["state"], found["turn"], len(requests(env))) == ("failed", 2, 1)
        assert [e["code"] for e in found["errors"]] == ["ai.ceiling"]
        assert found["usage"] == {"input_tokens": 10, "output_tokens": 5}
        [month] = call(env.client, "GET", "/usage", status=200)["months"]
        assert (month["feature"], month["input_tokens"], month["output_tokens"]) == ("setup", 10, 5)


def test_the_sixth_setup_in_ten_minutes_is_throttled_whatever_the_repairs(db: Database) -> None:
    with client_for(db, fake=FakeProvider(replies=[BAD, BAD, answer()])) as env:
        ready(env)
        for _ in range(5):
            start(env)
            env.scheduler.run_due_jobs()  # 3 turns each: repairs don't count against the throttle
        response = env.client.post("/v1/plugins/ai/setup", json={"description": DESCRIPTION, "locale": "en"})
        assert (response.status_code, response.json()["code"]) == (429, "ai.throttled")


def test_an_organization_has_one_setup_at_a_time(db: Database) -> None:
    """Turns run earliest first, two at once in the whole instance: an organization that queued setups by the dozen
    held everyone else's back. While one of its setups is queued or running, another is 409 `ai.setup_busy`,
    counted against nothing; another organization's isn't held up."""
    with client_for(db, fake=FakeProvider(replies=[answer()])) as env:
        ready(env)
        first = start(env)
        env.hooks.admins.add("oscar")  # a second admin of the same organization
        for who in (ADMIN, "oscar"):
            busy = env.client.post("/v1/plugins/ai/setup", json={"description": DESCRIPTION}, headers={"X-User": who})
            assert (busy.status_code, busy.json()["code"]) == (409, "ai.setup_busy")
        call(env.client, "PUT", "/settings", own_key(), status=200, headers={"X-Tenant": "globex"})
        theirs = start(env, headers={"X-Tenant": "globex"})
        env.scheduler.run_due_jobs()
        assert (
            got(env, first)["state"] == "done" and got(env, theirs, headers={"X-Tenant": "globex"})["state"] == "done"
        )
        second = start(env)  # the first is done: the next may start
        call(env.client, "DELETE", f"/setup/{second}", status=204)
        start(env)  # a cancelled one holds nothing up
        for _ in range(3):
            start(env, status=409)
        env.scheduler.run_due_jobs()
        start(env)  # 409s weren't counted: this is the person's fourth of five


def test_two_setups_of_one_organization_at_the_same_moment_make_one(db: Database) -> None:
    """The check and the insert race: the database holds one queued or running setup per organization."""
    assert set(re.findall(r"'(\w+)'", RUNNING_SQL)) == RUNNING
    with client_for(db, fake=FakeProvider(replies=[answer()])) as env:
        ready(env)
        start(env)
        with pytest.raises(IntegrityError), env.scheduler.db.session("acme") as s, s.begin():
            now = env.clock()
            s.add(
                AiSetup(
                    id=uuid.uuid4(),
                    tenant_id="acme",
                    user_id=ADMIN,
                    description="d",
                    locale="en",
                    state="repairing",
                    turn=2,
                    created_at=now,
                    updated_at=now,
                )
            )


def test_a_setup_cancelled_mid_turn_writes_nothing(db: Database) -> None:
    state: dict[str, str] = {}

    def cancel(request: Completion) -> dict[str, Any]:
        call(env.client, "DELETE", f"/setup/{state['id']}", status=204)
        return answer()

    with client_for(db, fake=FakeProvider(replies=[cancel])) as env:
        ready(env)
        state["id"] = start(env)
        env.scheduler.run_due_jobs()
        got(env, state["id"], status=404)


def test_running_a_turns_job_again_changes_nothing(db: Database) -> None:
    with client_for(db, fake=FakeProvider(replies=[answer()])) as env:
        ready(env)
        setup_id = start(env)
        env.scheduler.run_due_jobs()
        before = got(env, setup_id)
        with env.scheduler.session("acme", User(id=ADMIN)) as session, session.write() as s:
            queue(s, "ai.setup_turn", {"setup": setup_id, "turn": 1})
        env.scheduler.run_due_jobs()
        assert got(env, setup_id) == before and len(requests(env)) == 1


@pytest.mark.parametrize("state", ["writing", "checking"])
def test_a_worker_that_died_mid_turn_fails_the_setup_two_minutes_after_the_next_claim(db: Database, state: str) -> None:
    """The job's lease ran out with the row still as the turn left it: nothing is asked again, and once a thread that
    still held an answer would have kept it, the setup ends, and the organization can start another."""
    with client_for(db, fake=FakeProvider(replies=[answer()])) as env:
        ready(env)
        setup_id = start(env)
        [claimed] = jobs.claim(env.scheduler.db, env.clock(), limit=1, kinds=env.scheduler.kinds)
        with env.scheduler.db.session("acme") as s, s.begin():
            s.execute(update(AiSetup).where(AiSetup.id == uuid.UUID(claimed.payload["setup"])).values(state=state))
        env.clock.move(minutes=6)
        env.scheduler.run_due_jobs()
        assert got(env, setup_id)["state"] == state
        env.clock.move(minutes=2)
        env.scheduler.run_due_jobs()
        found = got(env, setup_id)
        assert (found["state"], [e["code"] for e in found["errors"]], requests(env)) == ("failed", ["ai.timeout"], [])
        start(env)


def test_a_turn_that_went_on_meanwhile_is_left_alone_again(db: Database) -> None:
    """Its thread kept the answer after the lease ran out, and checks it now."""
    with client_for(db, fake=FakeProvider(replies=[answer()])) as env:
        ready(env)
        setup_id = start(env)

        def now(state: str) -> None:
            with env.scheduler.db.session("acme") as s, s.begin():
                s.execute(update(AiSetup).where(AiSetup.id == uuid.UUID(setup_id)).values(state=state))

        jobs.claim(env.scheduler.db, env.clock(), limit=1, kinds=env.scheduler.kinds)
        now("writing")
        env.clock.move(minutes=6)
        env.scheduler.run_due_jobs()
        now("checking")
        env.clock.move(minutes=2)
        env.scheduler.run_due_jobs()
        assert got(env, setup_id)["state"] == "checking"
        env.clock.move(minutes=2)
        env.scheduler.run_due_jobs()
        assert got(env, setup_id)["state"] == "failed"


def test_an_answer_is_kept_though_the_jobs_lease_ran_out_meanwhile(
    db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The model may take three of the lease's five minutes, and an import that began meanwhile the rest of them. The
    job is claimed again as soon as the database is free, before the thread with the answer tries again."""
    holders: list[threading.Thread] = []
    free, tries = threading.Event(), threading.Event()

    def meanwhile(request: Completion) -> dict[str, Any]:
        holders.append(hold_for(db, 20, free))
        return answer()

    class Pause:
        """Between two tries to write, the thread with the answer waits until it may go on."""

        def total_seconds(self) -> float:
            tries.wait(20)
            return 0

    with client_for(db, fake=FakeProvider(replies=[meanwhile])) as env:
        ready(env)
        setup_id = start(env)
        hurry(db, monkeypatch)
        [claimed] = jobs.claim(env.scheduler.db, env.clock(), limit=1, kinds=env.scheduler.kinds)
        outcomes: list[str] = []
        first = threading.Thread(target=lambda: outcomes.append(jobs.run(env.scheduler, claimed)))
        monkeypatch.setattr(jobs, "RECORD_AGAIN", Pause())
        first.start()
        while not holders:
            time.sleep(0.01)
        env.clock.move(minutes=5, seconds=1)
        time.sleep(0.3)  # its first try is refused
        free.set()
        holders[0].join()
        env.scheduler.run_due_jobs()
        assert (got(env, setup_id)["state"], len(requests(env))) == ("writing", 1)
        tries.set()
        first.join(20)
        assert outcomes == ["lost"]  # its job was done by the later claim
        found = got(env, setup_id)
        assert (found["state"], found["summary"], len(requests(env))) == ("done", "A lab.", 1)
        env.clock.move(minutes=10)
        env.scheduler.run_due_jobs()
        assert got(env, setup_id) == found


def test_two_turns_at_most_run_at_once_whatever_the_organizations(db: Database) -> None:
    """However many organizations describe a workspace at once, two of the worker's four threads stay free for email
    and webhooks."""
    tenants = ("acme", "globex", "initech")
    with client_for(db, fake=FakeProvider(replies=[answer()] * 3)) as env:
        for tenant in tenants:
            call(env.client, "PUT", "/settings", own_key(), status=200, headers={"X-Tenant": tenant})
        made = {tenant: start(env, headers={"X-Tenant": tenant}) for tenant in tenants}
        scheduler = env.scheduler
        held = jobs.claim(scheduler.db, env.clock(), limit=4, kinds={"ai.setup_turn"}, limits=scheduler.job_limits)
        assert [job.tenant_id for job in held] == ["acme", "globex"]
        for job in held:
            jobs.run(scheduler, job)
        scheduler.run_due_jobs()  # the third had only to wait
        states = [got(env, made[tenant], headers={"X-Tenant": tenant})["state"] for tenant in tenants]
        assert states == ["done"] * 3


def test_a_setup_is_its_creators_own(db: Database) -> None:
    with client_for(db, fake=FakeProvider(replies=[answer()])) as env:
        ready(env)
        setup_id = start(env)
        env.hooks.admins.add("oscar")
        got(env, setup_id, status=404, headers={"X-User": "oscar"})
        call(env.client, "DELETE", f"/setup/{setup_id}", status=404, headers={"X-User": "oscar"})
        got(env, setup_id, status=404, headers={"X-Tenant": "globex"})
        call(env.client, "DELETE", f"/setup/{setup_id}", status=404, headers={"X-Tenant": "globex"})
        assert got(env, setup_id)["state"] == "queued"
        response = env.client.get("/v1/plugins/ai/setup/not-a-uuid")
        assert response.status_code in (404, 422)


def test_setup_needs_tenant_admin_and_ai_on(db: Database) -> None:
    with client_for(db, fake=FakeProvider(replies=[answer()])) as env:
        problem = env.client.post("/v1/plugins/ai/setup", json={"description": DESCRIPTION})
        assert (problem.status_code, problem.json()["code"]) == (409, "ai.not_configured")
        call(env.client, "PUT", "/settings", own_key(setup_on=False), status=200)
        problem = env.client.post("/v1/plugins/ai/setup", json={"description": DESCRIPTION})
        assert (problem.status_code, problem.json()["code"]) == (409, "ai.not_configured")
        ready(env)
        start(env, status=403, headers={"X-User": "bob"})
        for body in ({"description": ""}, {"description": "x" * 4001}, {"description": "d", "locale": "x y"}):
            assert env.client.post("/v1/plugins/ai/setup", json=body).status_code == 422


def test_nothing_of_the_organization_reaches_the_model(db: Database) -> None:
    with client_for(db, fake=FakeProvider(replies=[BAD, answer()])) as env:
        env.client.post("/v1/workspaces", json={"name": "Secret Lab"})
        kind = env.client.post("/v1/resource-types", json={"name": "Person"}).json()
        env.client.post("/v1/resources", json={"name": "Dr. Example", "resource_type_id": kind["id"]})
        ready(env)
        start(env)
        env.scheduler.run_due_jobs()
        assert len(requests(env)) == 2
        for request in requests(env):
            text = request.system + "".join(m.text for m in request.messages)
            assert "Secret Lab" not in text and "Dr. Example" not in text


def test_the_log_names_the_feature_and_tokens_never_the_texts(db: Database, caplog: pytest.LogCaptureFixture) -> None:
    with client_for(db, fake=FakeProvider(replies=[answer(summary="A secret summary.")])) as env:
        ready(env)
        with caplog.at_level(logging.INFO, logger="open_scheduler_ai"):
            start(env)
            env.scheduler.run_due_jobs()
        lines = [r.getMessage() for r in caplog.records if r.name.startswith("open_scheduler_ai")]
        assert any("feature=setup" in line and "input_tokens=10" in line for line in lines)
        assert not any(DESCRIPTION in line or "A secret summary." in line for line in lines)


def test_a_failed_turn_logs_the_providers_message_for_the_admin(db: Database, caplog: pytest.LogCaptureFixture) -> None:
    """Decision 20: the provider's own message goes to the server's log, cut, never to the row."""
    failure = ProviderError("ai.provider_error", "max_tokens: 32000 > 8192, the model's limit " + "x" * 400)
    with client_for(db, fake=FakeProvider(replies=[failure])) as env:
        ready(env)
        with caplog.at_level(logging.WARNING, logger="open_scheduler_ai"):
            setup_id = start(env)
            env.scheduler.run_due_jobs()
        warnings = [r.getMessage() for r in caplog.records if r.levelno == logging.WARNING]
        assert any("32000 > 8192" in line for line in warnings)
        assert all(len(line) < 500 for line in warnings)
        assert "8192" not in json.dumps(got(env, setup_id))


# --- a busy database --------------------------------------------------------------------------------------------------


def test_a_turn_the_database_is_too_busy_to_begin_runs_a_minute_later(
    db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    with client_for(db, fake=FakeProvider(replies=[answer()])) as env:
        ready(env)
        setup_id = start(env)
        [claimed] = jobs.claim(env.scheduler.db, env.clock(), limit=1, kinds=env.scheduler.kinds)
        hurry(db, monkeypatch)
        holder = hold_for(db, 1.0)
        assert jobs.run(env.scheduler, claimed) == "retried"
        holder.join()
        assert (got(env, setup_id)["state"], requests(env)) == ("queued", [])
        env.clock.move(minutes=1)
        env.scheduler.run_due_jobs()
        assert (got(env, setup_id)["state"], len(requests(env))) == ("done", 1)


def test_an_answer_somebody_paid_for_waits_until_the_database_is_free(
    db: Database, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """A large import began while the model wrote: the answer is checked and kept once it ends."""
    holders: list[threading.Thread] = []

    def meanwhile(request: Completion) -> dict[str, Any]:
        holders.append(hold_for(db, 0.6))
        return answer()

    with client_for(db, fake=FakeProvider(replies=[meanwhile])) as env:
        ready(env)
        setup_id = start(env)
        hurry(db, monkeypatch)
        env.scheduler.run_due_jobs()
        holders[0].join()
        found = got(env, setup_id)
        assert (found["state"], found["summary"], len(requests(env))) == ("done", "A lab.", 1)
        assert "Traceback" not in caplog.text


def test_an_answer_the_database_stays_too_busy_for_ends_the_setup_and_isnt_asked_for_twice(
    db: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Otherwise it would stay "writing", and the organization couldn't start another for a day."""
    holders: list[threading.Thread] = []
    free = threading.Event()

    def meanwhile(request: Completion) -> dict[str, Any]:
        holders.append(hold_for(db, 20, free))
        monkeypatch.setattr(jobs, "RECORD_FOR", timedelta(milliseconds=100))
        return answer()

    with client_for(db, fake=FakeProvider(replies=[meanwhile])) as env:
        ready(env)
        setup_id = start(env)
        hurry(db, monkeypatch)
        with contextlib.suppress(sqlite3.OperationalError):  # nor can the job's own outcome be recorded: its lease ends
            env.scheduler.run_due_jobs()
        free.set()
        holders[0].join()
        for minutes in (6, 2):
            env.clock.move(minutes=minutes)
            env.scheduler.run_due_jobs()
        found = got(env, setup_id)
        assert (found["state"], [e["code"] for e in found["errors"]]) == ("failed", ["ai.timeout"])
        assert len(requests(env)) == 1
