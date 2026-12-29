"""`JwtHooks` (M6 spec §2.1, §2.4–§2.8): a service-mode engine's hooks, from a bearer JWT. The token is checked once
per request and the result kept on it; a refusal's reason goes into the 401's challenge; a stream ends when the
token stops passing; groups map to permissions through a `RoleMap`; users seen go into `KnownUsers`, and only then
are the user lookups there."""

import base64
import time
from collections.abc import Sequence
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import Any

import jwt
import pytest
from fastapi.testclient import TestClient
from hypothesis import HealthCheck, given
from hypothesis import settings as hypothesis_settings
from hypothesis import strategies as st
from jwt.algorithms import RSAAlgorithm
from starlette.requests import Request

from open_scheduler.api import create_app
from open_scheduler.data_out.ics_plugin import IcsPlugin
from open_scheduler.hooks import (
    AuthCheck,
    BindScheduler,
    Challenge,
    Claims,
    ClaimsHook,
    Credential,
    CredentialHook,
    CredentialsExpiry,
    LastKnownGroups,
    User,
    UserBatchLookup,
    UserLookup,
    UserRecords,
)
from open_scheduler.identity import (
    JwtHooks,
    JwtSettings,
    KeyCandidate,
    KeysUnavailable,
    KnownUsers,
    RoleMap,
    StaticKeys,
)
from open_scheduler.service import Scheduler
from open_scheduler.storage import Database

from .conftest import Clock, Keys, pem
from .test_token_properties import HEADERS, PAYLOADS, part

ISSUER = "https://login.example.com"
AUDIENCE = "open-scheduler"


def settings(**given: Any) -> JwtSettings:
    values: dict[str, Any] = {"issuer": ISSUER, "audience": (AUDIENCE,), "public_keys": ("unused",), **given}
    return JwtSettings(**values)


def token(keys: Keys, **given: Any) -> str:
    now = int(time.time())
    claims: dict[str, Any] = {"iss": ISSUER, "aud": AUDIENCE, "sub": "alice", "iat": now, "exp": now + 300, **given}
    return jwt.encode({k: v for k, v in claims.items() if v is not ...}, keys.rsa, algorithm="RS256")


def request(authorization: str | None = None) -> Request:
    headers = [] if authorization is None else [(b"authorization", authorization.encode("latin-1"))]
    return Request({"type": "http", "method": "GET", "path": "/v1/me", "headers": headers})


class Counting:
    """A key ring over the test key that counts the lookups."""

    def __init__(self, keys: Keys) -> None:
        self.inner = StaticKeys([pem(keys.rsa)])
        self.asked = 0

    def candidates(self, kid: str | None, alg: str) -> Sequence[KeyCandidate]:
        self.asked += 1
        return self.inner.candidates(kid, alg)

    def note_failure(self, kid: str | None) -> None:
        self.inner.note_failure(kid)


class Unavailable:
    """A key ring whose keys couldn't be fetched."""

    def candidates(self, kid: str | None, alg: str) -> Sequence[KeyCandidate]:
        raise KeysUnavailable("the JWKS couldn't be fetched")

    def note_failure(self, kid: str | None) -> None:
        pass


@pytest.fixture
def hooks(keys: Keys) -> JwtHooks:
    return JwtHooks(settings(), keys=Counting(keys))


# --- once per request -------------------------------------------------------------------------------------------------


def test_a_token_is_checked_once_per_request(keys: Keys) -> None:
    ring = Counting(keys)
    hooks = JwtHooks(settings(tenant="acme"), keys=ring)
    asked = request(f"Bearer {token(keys, name='Alice', groups=['staff'])}")
    assert hooks.get_current_user(asked) == User(id="alice", display_name="Alice", groups=("staff",))
    assert hooks.get_tenant_id(asked) == "acme"
    assert hooks.challenge(asked) == 'Bearer realm="open-scheduler"'
    assert hooks.credentials_expire_at(asked) is not None
    assert hooks.get_current_user(asked) is not None
    assert ring.asked == 1
    assert hooks.get_current_user(request(f"Bearer {token(keys)}")) is not None  # another request: checked again
    assert ring.asked == 2


def test_the_tenant_comes_from_the_token_claim(keys: Keys) -> None:
    hooks = JwtHooks(settings(tenant_claim="org"), keys=Counting(keys))
    asked = request(f"Bearer {token(keys, org='globex')}")
    assert hooks.get_current_user(asked) is not None
    assert hooks.get_tenant_id(asked) == "globex"
    assert hooks.get_current_user(request(f"Bearer {token(keys)}")) is None  # no tenant: refused


def test_a_refusal_leaves_no_user_and_says_why(hooks: JwtHooks, keys: Keys) -> None:
    expired = request(f"Bearer {token(keys, iat=int(time.time()) - 900, exp=int(time.time()) - 600)}")
    assert hooks.get_current_user(expired) is None
    assert hooks.challenge(expired) == (
        'Bearer realm="open-scheduler", error="invalid_token", error_description="the token has expired"'
    )
    assert hooks.credentials_expire_at(expired) is None
    assert hooks.get_current_user(request("Bearer a.b.c")) is None


def test_without_a_token_the_challenge_names_the_realm_alone(hooks: JwtHooks) -> None:
    for asked in (request(), request("Basic YWxpY2U6c2VjcmV0")):
        assert hooks.get_current_user(asked) is None
        assert hooks.challenge(asked) == 'Bearer realm="open-scheduler"'
        assert hooks.credentials_expire_at(asked) is None


def test_credentials_expire_at_the_tokens_exp_plus_the_leeway(keys: Keys) -> None:
    hooks = JwtHooks(settings(leeway=timedelta(seconds=45)), keys=Counting(keys))
    expires = int(time.time()) + 120
    asked = request(f"Bearer {token(keys, exp=expires)}")
    assert hooks.get_current_user(asked) is not None
    assert hooks.credentials_expire_at(asked) == datetime.fromtimestamp(expires, UTC) + timedelta(seconds=45)


def test_unavailable_keys_answer_503_with_retry_after(db: Database, keys: Keys) -> None:
    app = create_app(db, JwtHooks(settings(), keys=Unavailable()), load_entry_points=False, run_jobs=False)
    answer = TestClient(app).get("/v1/me", headers={"Authorization": f"Bearer {token(keys)}"})
    assert answer.status_code == 503
    assert answer.headers["Retry-After"] == "30"
    assert answer.json()["code"] == "identity.keys_unavailable"
    anonymous = TestClient(app).get("/v1/me")  # no token: no keys needed
    assert anonymous.status_code == 401
    assert anonymous.headers["WWW-Authenticate"] == 'Bearer realm="open-scheduler"'


def test_the_api_names_the_reason_in_the_401(db: Database, keys: Keys) -> None:
    app = create_app(db, JwtHooks(settings(), keys=Counting(keys)), load_entry_points=False, run_jobs=False)
    wrong = TestClient(app).get("/v1/me", headers={"Authorization": f"Bearer {token(keys, aud='another-app')}"})
    assert wrong.status_code == 401
    assert wrong.headers["WWW-Authenticate"] == (
        'Bearer realm="open-scheduler", error="invalid_token", error_description="the token is for another audience"'
    )
    assert TestClient(app).get("/v1/me", headers={"Authorization": f"Bearer {token(keys)}"}).status_code == 200


# --- decisions --------------------------------------------------------------------------------------------------------


def test_authorize_is_decide_without_roles_and_the_maps_with(db: Database, keys: Keys) -> None:
    ann = User(id="ann", groups=("admins",))
    check = AuthCheck(tenant_id="acme", user=ann, action="tenant.admin", target=None)
    plain = JwtHooks(settings(), keys=Counting(keys))
    assert plain.authorize(check) is False
    assert plain.authorize(replace(check, permissions=frozenset({"tenant.admin"}))) is True
    mapped = JwtHooks(settings(), roles=RoleMap({"admins": "owner"}), keys=Counting(keys))
    assert mapped.authorize(check) is False  # not bound yet
    create_app(db, mapped, load_entry_points=False, run_jobs=False)  # binds it
    assert mapped.authorize(check) is True


# --- users seen -------------------------------------------------------------------------------------------------------


def test_the_user_lookups_are_there_only_with_users(db: Database, keys: Keys) -> None:
    without = JwtHooks(settings(), keys=Counting(keys))
    with_users = JwtHooks(settings(), users=KnownUsers(db), keys=Counting(keys))
    for hooks in (without, with_users):
        assert isinstance(hooks, JwtHooks)
        assert isinstance(hooks, Challenge) and isinstance(hooks, CredentialsExpiry)
        assert isinstance(hooks, BindScheduler)
    assert not isinstance(without, UserLookup | UserBatchLookup | UserRecords)
    assert isinstance(with_users, UserLookup) and isinstance(with_users, UserBatchLookup)
    assert isinstance(with_users, UserRecords)
    for hooks, listed in ((without, False), (with_users, True)):
        app = create_app(db, hooks, plugins=[IcsPlugin()], load_entry_points=False, run_jobs=False)
        plugins = TestClient(app).get("/v1/plugins", headers={"Authorization": f"Bearer {token(keys)}"}).json()
        assert ("ics" in {plugin["name"] for plugin in plugins}) is listed


def test_every_accepted_token_records_its_user_with_iat(db: Database, keys: Keys, clock: Clock) -> None:
    users = KnownUsers(db, clock=clock.now)
    hooks = JwtHooks(settings(tenant="acme"), users=users, keys=Counting(keys))
    issued = int(time.time()) - 60
    assert hooks.get_current_user(request(f"Bearer {token(keys, iat=issued, name='Alice', groups=['staff'])}"))
    assert users.get("acme", "alice") == User(id="alice", display_name="Alice", groups=("staff",))
    assert isinstance(hooks, UserLookup) and isinstance(hooks, UserBatchLookup) and isinstance(hooks, UserRecords)
    assert hooks.get_user("acme", "alice") == users.get("acme", "alice")
    assert hooks.get_users("acme", ["alice", "bob"]) == {"alice": users.get("acme", "alice")}
    older = issued - 3600
    clock.advance(600)
    hooks.get_current_user(request(f"Bearer {token(keys, iat=older, name='Old Alice')}"))
    assert hooks.get_user("acme", "alice") == User(id="alice", display_name="Alice", groups=("staff",))
    assert datetime.fromtimestamp(issued, UTC) > datetime.fromtimestamp(older, UTC)
    assert hooks.forget_user("acme", "alice") is True
    assert hooks.get_user("acme", "alice") is None
    assert hooks.forget_user("acme", "alice") is False


class Watching(KnownUsers):
    """`KnownUsers` that also keeps the users it was asked to record."""

    def __init__(self, db: Database) -> None:
        super().__init__(db)
        self.recorded: list[str] = []

    def record(self, tenant_id: str, user: User, *, issued_at: Any) -> None:
        self.recorded.append(user.id)
        super().record(tenant_id, user, issued_at=issued_at)


@hypothesis_settings(
    max_examples=150, deadline=None, suppress_health_check=[HealthCheck.too_slow, HealthCheck.function_scoped_fixture]
)
@given(header=HEADERS, payload=PAYLOADS)
def test_any_token_gives_a_user_or_none_and_records_only_accepted_ones(
    db: Database, keys: Keys, header: object, payload: object
) -> None:
    users = Watching(db)
    hooks = JwtHooks(
        JwtSettings(issuer="https://login.example.com", audience=("app",), public_keys=("unused",)),
        users=users,
        keys=StaticKeys([pem(keys.rsa)]),
    )
    signing = f"{part(header)}.{part(payload)}"
    signature = RSAAlgorithm(RSAAlgorithm.SHA256).sign(signing.encode(), keys.rsa)
    asked = request(f"Bearer {signing}.{base64.urlsafe_b64encode(signature).decode().rstrip('=')}")
    found = hooks.get_current_user(asked)
    assert found is None or isinstance(found, User)
    assert users.recorded == ([] if found is None else [found.id])
    assert hooks.challenge(asked).startswith('Bearer realm="open-scheduler"')  # nothing else a request asks raises
    assert hooks.get_tenant_id(asked) == "default"
    expires = hooks.credentials_expire_at(asked)
    assert (expires is None) == (found is None)


@hypothesis_settings(max_examples=100, deadline=None)
@given(value=st.text(max_size=60))
def test_any_authorization_header_gives_a_user_or_none(keys: Keys, value: str) -> None:
    hooks = JwtHooks(settings(), keys=StaticKeys([pem(keys.rsa)]))
    try:
        asked = request(value)
    except UnicodeEncodeError:
        return  # not a header a client can send
    assert hooks.get_current_user(asked) is None
    assert hooks.challenge(asked).startswith('Bearer realm="open-scheduler"')


# --- edge cases -------------------------------------------------------------------------------------------------------

NEVER = 253402300799  # 9999-12-31T23:59:59Z: .NET's DateTime.MaxValue, for tokens that never expire


def test_a_token_that_never_expires_ends_its_streams_at_the_latest_time_there_is(keys: Keys) -> None:
    hooks = JwtHooks(settings(), keys=StaticKeys([pem(keys.rsa)]))
    asked = request(f"Bearer {token(keys, exp=NEVER)}")
    assert hooks.get_current_user(asked) is not None
    assert hooks.credentials_expire_at(asked) == datetime.max.replace(tzinfo=UTC)


class Stricter(JwtHooks):
    """A host's own rule on top: nobody deletes bookings."""

    def authorize(self, check: AuthCheck) -> bool:
        return check.action != "booking.delete" and super().authorize(check)


def test_a_subclass_given_users_has_the_user_lookups_and_its_own_rules(db: Database, keys: Keys) -> None:
    with_users = Stricter(settings(), keys=StaticKeys([pem(keys.rsa)]), users=KnownUsers(db))
    assert isinstance(with_users, Stricter)
    assert type(with_users).__name__ == "Stricter"
    assert isinstance(with_users, UserLookup | UserBatchLookup | UserRecords)
    assert type(Stricter(settings(), keys=StaticKeys([pem(keys.rsa)]), users=KnownUsers(db))) is type(with_users)
    without = Stricter(settings(), keys=StaticKeys([pem(keys.rsa)]))
    assert type(without) is Stricter
    assert not isinstance(without, UserLookup | UserBatchLookup | UserRecords)
    app = create_app(db, with_users, plugins=[IcsPlugin()], load_entry_points=False, run_jobs=False)
    plugins = TestClient(app).get("/v1/plugins", headers={"Authorization": f"Bearer {token(keys)}"}).json()
    assert "ics" in {plugin["name"] for plugin in plugins}


class OwnDirectory(JwtHooks):
    """A host with a directory of its own, which knows people better than their tokens do."""

    def get_user(self, tenant_id: str, user_id: str) -> User | None:
        return User(id=user_id, groups=("today",)) if user_id == "alice" else None


def test_the_groups_last_known_come_from_the_tokens_unless_a_host_looks_people_up_itself(
    db: Database, keys: Keys, clock: Clock
) -> None:
    users = KnownUsers(db, clock=clock.now)
    users.record("acme", User(id="alice", groups=("staff",)), issued_at=None)
    users.record("acme", User(id="bob", groups=("staff",)), issued_at=None)
    clock.advance(48 * 3600)
    ring = StaticKeys([pem(keys.rsa)])
    plain = JwtHooks(settings(), keys=ring, users=users)
    assert isinstance(plain, UserLookup) and isinstance(plain, LastKnownGroups)
    assert plain.get_user("acme", "alice") == User(id="alice")  # too old for a right
    assert plain.last_known_groups("acme", "alice") == ("staff",)
    assert plain.last_known_groups("acme", "carol") is None
    own = OwnDirectory(settings(), keys=ring, users=users)
    assert isinstance(own, LastKnownGroups)
    assert own.last_known_groups("acme", "alice") == ("today",)
    assert own.last_known_groups("acme", "bob") is None
    assert not isinstance(JwtHooks(settings(), keys=ring), LastKnownGroups)


class Secrets:
    """A host's own key ring: the current secret and the one before, while tokens signed with it are still in use."""

    def __init__(self, *secrets: bytes) -> None:
        self.keys = [KeyCandidate(secret, None, None) for secret in secrets]

    def candidates(self, kid: str | None, alg: str) -> Sequence[KeyCandidate]:
        return self.keys

    def note_failure(self, kid: str | None) -> None:
        pass


def test_a_hosts_own_key_ring_needs_no_key_setting(keys: Keys) -> None:
    current, previous = b"c" * 32, b"p" * 32
    custom = JwtSettings(issuer="acme", audience=(AUDIENCE,), custom_keys=True, algorithms=("HS256",))
    hooks = JwtHooks(custom, keys=Secrets(current, previous))
    assert "keys=custom" in repr(hooks)
    claims = {"iss": "acme", "aud": AUDIENCE, "sub": "alice", "exp": int(time.time()) + 60}
    for secret in (current, previous):
        assert hooks.get_current_user(request(f"Bearer {jwt.encode(claims, secret, algorithm='HS256')}")) is not None
    assert hooks.get_current_user(request(f"Bearer {jwt.encode(claims, b'x' * 32, algorithm='HS256')}")) is None
    with pytest.raises(ValueError, match="custom_keys=True needs a key ring"):
        JwtHooks(custom)


def test_the_credential_is_a_bearer_token_only_when_one_was_checked(keys: Keys) -> None:
    """The MCP route takes bearer credentials only."""
    hooks = JwtHooks(settings(tenant="acme"), keys=Counting(keys))
    assert isinstance(hooks, CredentialHook)
    assert hooks.request_credential(request(f"Bearer {token(keys)}")) == Credential("bearer", read_only=False)
    assert hooks.request_credential(request()) == Credential("other")
    assert hooks.request_credential(request("Bearer a.b.c")) == Credential("other")


# --- the verified claims, for a host's own rule (experimental) --------------------------------------------------------


def test_request_claims_are_a_checked_tokens_and_empty_otherwise(hooks: JwtHooks, keys: Keys) -> None:
    """An unverified claim never appears: not a refused token's, whatever it says."""
    assert isinstance(hooks, ClaimsHook)
    assert hooks.request_claims(request(f"Bearer {token(keys, level=3)}"))["level"] == 3
    assert hooks.request_claims(request()) == {}
    expired = token(keys, level=3, iat=int(time.time()) - 900, exp=int(time.time()) - 600)
    head, _, signature = token(keys, level=3).split(".")
    forged = (
        f"{head}.{part({'iss': ISSUER, 'aud': AUDIENCE, 'sub': 'alice', 'exp': 4102444800, 'level': 9})}.{signature}"
    )
    for refused in (expired, forged, "a.b.c"):
        assert hooks.request_claims(request(f"Bearer {refused}")) == {}


def level_hooks(keys: Keys) -> tuple[JwtHooks, list[AuthCheck]]:
    """Hooks with a host's rule on a claim of its own, only people of level 3 and up create workspaces; and the checks
    they were asked."""
    checks: list[AuthCheck] = []

    class LevelHooks(JwtHooks):
        def authorize(self, check: AuthCheck) -> bool:
            checks.append(check)
            if check.action != "tenant.admin":
                return True
            level = check.claims.get("level")
            return isinstance(level, int) and level >= 3

    return LevelHooks(settings(), keys=Counting(keys)), checks


def test_a_hosts_authorize_reads_the_claims_and_no_answer_or_log_shows_them(
    db: Database, keys: Keys, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level("DEBUG")
    hooks, checks = level_hooks(keys)
    secret = "R&D-band-E7"
    with TestClient(create_app(db, hooks, load_entry_points=False, run_jobs=False)) as client:

        def create(name: str, **given: Any) -> Any:
            sent = {"Authorization": f"Bearer {token(keys, band=secret, **given)}"}
            return client.post("/v1/workspaces", json={"name": name}, headers=sent)

        assert create("Lab", level=3).status_code == 201
        assert create("Office", level=2).status_code == 403
        assert create("Shop").status_code == 403  # no claim: the rule allows on a claim, so it refuses
        me = client.get("/v1/me", headers={"Authorization": f"Bearer {token(keys, band=secret)}"})
        assert me.status_code == 200 and secret not in me.text
    assert checks and all(check.claims["band"] == secret for check in checks)
    assert secret not in caplog.text and secret not in repr(checks)


def test_checks_about_anyone_else_have_no_claims(db: Database, keys: Keys) -> None:
    """The caller's claims say nothing of the user a substitute stands in for, and a session without a request (a
    job, a notice, a calendar feed) has none."""
    hooks, checks = level_hooks(keys)
    scheduler = Scheduler(db, hooks, load_entry_points=False)
    alice = User(id="alice")
    with scheduler.session("acme", alice, claims={"level": 3, "tags": ["a"]}) as session:
        ctx = session.workspaces._ctx  # pyright: ignore[reportPrivateUsage]
        with ctx.read() as s:
            assert ctx.allowed("tenant.admin", None)
            assert not ctx.allowed_as(s, User(id="bob"), "tenant.admin", None)
        assert "level" not in repr(ctx)
    with scheduler.session("acme", alice) as session:
        ctx = session.workspaces._ctx  # pyright: ignore[reportPrivateUsage]
        with ctx.read():
            assert not ctx.allowed("tenant.admin", None)
    assert [dict(check.claims) for check in checks] == [{"level": 3, "tags": ("a",)}, {}, {}]


class BrokenClaims(JwtHooks):
    def request_claims(self, request: Request) -> Claims:
        raise RuntimeError("the host's bug")


def test_a_failing_request_claims_fails_the_request(db: Database, keys: Keys) -> None:
    """Never an empty mapping instead: a host's rule may refuse on a claim."""
    hooks = BrokenClaims(settings(), keys=Counting(keys))
    app = create_app(db, hooks, load_entry_points=False, run_jobs=False)
    with TestClient(app, raise_server_exceptions=False) as c:
        assert c.get("/v1/me", headers={"Authorization": f"Bearer {token(keys)}"}).status_code == 500
