"""The OIDC client (M7 spec §7.2; part E plan, decisions 14–16): the authorization URL with PKCE (S256), the code
exchange, the ID token's checks, userinfo, and the claims the app takes from them.

- **The exchange** authenticates with `client_secret_basic` (RFC 6749 §2.3.1: the id and secret form-encoded, then
  Basic), or `client_secret_post` when the provider lists only that; a provider without a secret is a public client
  (PKCE only). An error answer's `error` is the logged reason and `provider_error`.
- **The ID token** is signed with an asymmetric `alg` the document lists (never `none` or HMAC, whatever it lists),
  by a key of the provider's JWKS that fits; `iss` is the provider's issuer exactly; `aud` holds the client id, and
  `azp`, when present (required with several audiences), is it; `exp` and `iat` (not in the future) with 60 seconds
  of leeway; the nonce matches; `sub` has 1 to 255 characters. A signature no key matches notes the failure, so new
  keys are fetched.
- **The claims:** the email and its verification come from one document: the token's when it has `email`, else
  userinfo's. Userinfo is read only when the token lacks the email, a name or the groups claim; when it fails, a
  missing email fails the sign-in, a missing name or groups claim doesn't.

Every refusal is an `OidcRefused` whose reason never holds a token, a code or a secret."""

import base64
import hashlib
import hmac
import json
import math
import re
import secrets
import unicodedata
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Final, cast
from urllib.parse import parse_qsl, quote_plus, urlencode, urlsplit, urlunsplit

import jwt

from open_scheduler.identity import DiscoveredKeys, claim_value
from open_scheduler.identity.keys import FetchError, KeysUnavailable, fits

from ..accounts import check_email
from ..errors import AppError
from .discovery import Endpoints
from .errors import OidcRefused, OidcUnavailable
from .providers import Provider

if TYPE_CHECKING:
    from ..state import AppState

__all__ = [
    "ASYMMETRIC",
    "FETCH_DEADLINE",
    "Claims",
    "OidcRefused",
    "OidcUnavailable",
    "authorization_url",
    "check_id_token",
    "claims_of",
    "exchange",
    "fetch_userinfo",
    "pkce",
]

FETCH_DEADLINE: Final = 10.0  # seconds for a whole answer from the token endpoint or userinfo (decision 13)
FETCH_LIMIT: Final = 1 << 20  # bytes
LEEWAY: Final = timedelta(seconds=60)
ASYMMETRIC: Final = frozenset(
    {"RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512", "EdDSA"}
)
MAX_ID_TOKEN: Final = 256 * 1024  # characters: groups claims make big tokens
MAX_SUBJECT: Final = 255
MAX_NAME: Final = 100
MAX_GROUPS: Final = 1000
MAX_LOCALE: Final = 35
_REQUIRED: Final = ("exp", "iat", "sub", "aud", "iss", "nonce")
_BASE64URL: Final = re.compile(r"[A-Za-z0-9_-]+")
_LATEST: Final = 253402300799  # 9999-12-31T23:59:59Z


@dataclass(frozen=True)
class Claims:
    """What the app takes from a sign-in. `groups` None: the claim was absent (no claim, or not a string or a list),
    which isn't the same as none; `groups_cut`: the list was longer than 1,000 and was cut."""

    subject: str
    email: str | None
    email_verified: bool
    name: str
    locale: str | None
    groups: tuple[str, ...] | None
    groups_cut: bool
    auth_time: datetime | None


def _failed(reason: str, *, provider_error: str | None = None) -> OidcRefused:
    return OidcRefused("oidc.failed", reason, provider_error=provider_error)


# --- the authorization URL --------------------------------------------------------------------------------------------


def pkce() -> tuple[str, str]:
    """A PKCE verifier (64 characters) and its S256 challenge (RFC 7636)."""
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest()).rstrip(b"=").decode()
    return verifier, challenge


def authorization_url(
    provider: Provider,
    endpoints: Endpoints,
    *,
    state: str,
    nonce: str,
    challenge: str,
    redirect_uri: str,
    fresh: bool = False,
) -> str:
    """Where the browser goes to sign in: the authorization endpoint with the request, its own query kept (RFC 6749
    §3.1). `fresh` asks the person to sign in again (`prompt=login&max_age=0`), to confirm who they are."""
    ours = {
        "response_type": "code",
        "client_id": provider.client_id,
        "redirect_uri": redirect_uri,
        "scope": " ".join(provider.scopes),
        "state": state,
        "nonce": nonce,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
    }
    if fresh:
        ours |= {"prompt": "login", "max_age": "0"}
    parts = urlsplit(endpoints.authorization)
    kept = [(name, value) for name, value in parse_qsl(parts.query, keep_blank_values=True) if name not in ours]
    return urlunsplit(parts._replace(query=urlencode([*kept, *ours.items()])))


# --- the exchange -----------------------------------------------------------------------------------------------------


def _authentication(provider: Provider, endpoints: Endpoints) -> str:
    if provider.client_secret is None:
        return "none"
    methods = endpoints.auth_methods
    return "client_secret_post" if "client_secret_post" in methods and "client_secret_basic" not in methods else "basic"


def _provider_error(error: FetchError) -> str | None:
    """The `error` code of an error answer's JSON body, if it's a plain one."""
    try:
        found: object = json.loads(error.body or "")
    except ValueError:
        return None
    code = cast(dict[str, object], found).get("error") if isinstance(found, dict) else None
    return code if isinstance(code, str) and re.fullmatch(r"[A-Za-z0-9._-]{1,64}", code) else None


def _json_object(state: "AppState", url: str, what: str, **request: object) -> dict[str, object]:
    """The JSON object `url` answers; `OidcUnavailable` when it can't be reached or read, `oidc.failed` with the
    provider's error code for an error answer."""
    try:
        body = state.fetch(url, deadline_s=FETCH_DEADLINE, limit=FETCH_LIMIT, **request)  # pyright: ignore[reportArgumentType]
    except FetchError as error:
        if error.status is not None and 400 <= error.status < 500:
            code = _provider_error(error)
            raise _failed(f"{what} answered {error.status} ({code or 'no error code'})", provider_error=code) from None
        raise OidcUnavailable(f"{what} couldn't be reached: {error}") from None
    except Exception as error:  # a host's fetch may raise anything: unreachable all the same
        raise OidcUnavailable(f"{what} couldn't be reached ({type(error).__name__})") from None
    try:
        found: object = json.loads(body)
    except (ValueError, UnicodeDecodeError, RecursionError):
        raise OidcUnavailable(f"{what} didn't answer JSON") from None
    if not isinstance(found, dict):
        raise OidcUnavailable(f"{what} didn't answer a JSON object")
    return cast(dict[str, object], found)


def exchange(
    state: "AppState", provider: Provider, endpoints: Endpoints, *, code: str, verifier: str, redirect_uri: str
) -> tuple[str, str | None]:
    """The code for the ID token and the access token (None when the provider gave none)."""
    form = {"grant_type": "authorization_code", "code": code, "redirect_uri": redirect_uri, "code_verifier": verifier}
    headers: dict[str, str] = {}
    how = _authentication(provider, endpoints)
    if how == "basic":
        assert provider.client_secret is not None
        pair = f"{quote_plus(provider.client_id)}:{quote_plus(provider.client_secret)}"
        headers["Authorization"] = "Basic " + base64.b64encode(pair.encode()).decode("ascii")
    elif how == "client_secret_post":
        assert provider.client_secret is not None
        form |= {"client_id": provider.client_id, "client_secret": provider.client_secret}
    else:
        form["client_id"] = provider.client_id
    answer = _json_object(state, endpoints.token, "the token endpoint", form=form, headers=headers)
    id_token = answer.get("id_token")
    if not isinstance(id_token, str) or not id_token:
        raise _failed("the token endpoint answered without an id_token")
    access = answer.get("access_token")
    return id_token, access if isinstance(access, str) and access else None


# --- the ID token -----------------------------------------------------------------------------------------------------


def _part(text: str) -> dict[str, object]:
    if not _BASE64URL.fullmatch(text):
        raise _failed("the ID token is malformed")
    try:
        found: object = json.loads(base64.urlsafe_b64decode(text + "=" * (-len(text) % 4)).decode("utf-8"))
    except (ValueError, UnicodeDecodeError, RecursionError):
        raise _failed("the ID token is malformed") from None
    if not isinstance(found, dict):
        raise _failed("the ID token is malformed")
    return cast(dict[str, object], found)


def _seconds(claims: Mapping[str, object], name: str) -> float:
    value = claims.get(name)
    if isinstance(value, bool) or not isinstance(value, int | float) or not math.isfinite(value):
        raise _failed(f"the ID token's {name} isn't a time")
    if not 0 <= value <= _LATEST:
        raise _failed(f"the ID token's {name} isn't a time")
    return float(value)


def check_id_token(
    token: str, provider: Provider, endpoints: Endpoints, keys: DiscoveredKeys, *, nonce: str, now: datetime
) -> dict[str, object]:
    """The ID token's claims, once its signature and claims pass (the module's rules); `oidc.failed` otherwise, or
    `OidcUnavailable` when the provider's keys can't be read."""
    if len(token) > MAX_ID_TOKEN:
        raise _failed("the ID token is too long")
    parts = token.split(".")
    if len(parts) != 3:  # a JWE has five
        raise _failed("the ID token is malformed")
    header, unchecked = _part(parts[0]), _part(parts[1])
    alg, kid = header.get("alg"), header.get("kid")
    if not isinstance(alg, str) or alg not in ASYMMETRIC or alg not in endpoints.algorithms:
        raise _failed(f"the ID token's alg {str(alg)[:20]!r} isn't one the app accepts from this provider")
    if (kid is not None and not isinstance(kid, str)) or "crit" in header:
        raise _failed("the ID token's header is malformed")
    for name in _REQUIRED:
        if name not in unchecked:
            raise _failed(f"the ID token has no {name}")
    try:
        candidates = [candidate.key for candidate in keys.candidates(kid, alg) if fits(candidate.key, alg)]
    except KeysUnavailable:
        raise OidcUnavailable(f"the keys of {provider.issuer} couldn't be read") from None
    claims: dict[str, object] | None = None
    for key in candidates:
        try:
            found = jwt.decode(
                token,
                key,  # pyright: ignore[reportArgumentType] - the keys' own types, chosen to fit `alg`
                algorithms=[alg],
                options={
                    "verify_signature": True,
                    "verify_aud": False,  # each of these is checked below, by the app's rules
                    "verify_iss": False,
                    "verify_exp": False,
                    "verify_iat": False,
                    "verify_nbf": False,
                    "verify_sub": False,
                    "verify_jti": False,
                },
            )
        except jwt.InvalidSignatureError:
            continue
        except (jwt.PyJWTError, TypeError, ValueError, OverflowError, RecursionError):
            raise _failed("the ID token is malformed") from None
        claims = cast(dict[str, object], found)
        break
    if claims is None:
        keys.note_failure(kid)  # the provider may have rotated its keys: fetch them again (at most every 30 s)
        raise _failed(f"the ID token's signature matches no key of {provider.issuer}")
    if claims.get("iss") != provider.issuer:
        raise _failed(f"the ID token's iss isn't {provider.issuer}")
    audience = claims.get("aud")
    audiences = [audience] if isinstance(audience, str) else audience
    if not isinstance(audiences, list) or provider.client_id not in audiences:
        raise _failed("the ID token's aud doesn't hold the client id")
    azp = claims.get("azp")
    if len(cast(list[object], audiences)) > 1 and azp is None:
        raise _failed("the ID token has several audiences and no azp")
    if azp is not None and azp != provider.client_id:
        raise _failed("the ID token's azp isn't the client id")
    moment = now.timestamp()
    if _seconds(claims, "exp") + LEEWAY.total_seconds() < moment:
        raise _failed("the ID token has expired")
    if _seconds(claims, "iat") - LEEWAY.total_seconds() > moment:
        raise _failed("the ID token's iat is in the future")
    given = claims.get("nonce")
    if not isinstance(given, str) or not hmac.compare_digest(given.encode(), nonce.encode()):
        raise _failed("the ID token's nonce isn't the one sent")
    subject = claims.get("sub")
    if not isinstance(subject, str) or not 1 <= len(subject) <= MAX_SUBJECT:
        raise _failed(f"the ID token's sub isn't 1 to {MAX_SUBJECT} characters")
    return claims


# --- userinfo ---------------------------------------------------------------------------------------------------------


def fetch_userinfo(state: "AppState", endpoints: Endpoints, access_token: str, subject: str) -> dict[str, object]:
    """Userinfo's claims; `OidcUnavailable` when there's none or it can't be read; `oidc.failed` when it names another
    subject."""
    if endpoints.userinfo is None:
        raise OidcUnavailable("the provider has no userinfo endpoint")
    found = _json_object(state, endpoints.userinfo, "userinfo", headers={"Authorization": f"Bearer {access_token}"})
    if found.get("sub") != subject:
        raise _failed("userinfo names another sub than the ID token")
    return found


# --- the claims -------------------------------------------------------------------------------------------------------


def _plain(value: object, limit: int) -> str | None:
    """A text claim, without control characters, trimmed and cut to `limit`; None when it's no text or empty."""
    if not isinstance(value, str):
        return None
    cleaned = "".join(c for c in value if unicodedata.category(c) not in ("Cc", "Cf", "Zl", "Zp")).strip()
    return cleaned[:limit].strip() or None


def _email(document: Mapping[str, object], provider: Provider) -> tuple[str | None, bool]:
    given = document.get("email")
    if not isinstance(given, str):
        return None, False
    try:
        email = check_email(given)
    except AppError:
        return None, False
    flag = document.get(provider.email_verified_claim)
    return email, flag is True or flag == "true"


def _name(claims: Mapping[str, object], email: str | None) -> str:
    whole = _plain(claims.get("name"), MAX_NAME)
    if whole is not None:
        return whole
    given = " ".join(part for part in (_plain(claims.get(n), MAX_NAME) for n in ("given_name", "family_name")) if part)
    if given:
        return given[:MAX_NAME].strip()
    username = _plain(claims.get("preferred_username"), MAX_NAME)
    if username is not None:
        return username
    return (_plain(email.split("@")[0], MAX_NAME) or "") if email is not None else ""


def _group_name(entry: object) -> str | None:
    """A group's name from the claim, trimmed, or None when it can't be one: not text, too long, empty, with control
    characters, or not encodable (a lone surrogate, which JSON may carry)."""
    if not isinstance(entry, str) or len(entry) > MAX_NAME:
        return None
    name = entry.strip()
    if not name or any(unicodedata.category(c) in ("Cc", "Zl", "Zp") for c in name):
        return None
    try:
        name.encode("utf-8")
    except UnicodeEncodeError:
        return None
    return name


def _groups(value: object) -> tuple[tuple[str, ...] | None, bool]:
    """The claim's group names, and whether the list may lack some of the person's groups: it was cut at MAX_GROUPS,
    or an entry couldn't be read (then the sync adds but removes nothing, review I4). A claim that isn't a string or
    a list, or a list none of whose entries can be read (a mapper that changed shape), is absent."""
    if isinstance(value, str):
        value = [value]
    if not isinstance(value, list):
        return None, False
    entries = cast(list[object], value)
    found: list[str] = []
    unreadable = False
    for entry in entries[:MAX_GROUPS]:
        name = _group_name(entry)
        if name is None:
            unreadable = True
        elif name not in found:
            found.append(name)
    if entries and not found:
        return None, False
    return tuple(found), unreadable or len(entries) > MAX_GROUPS


def _has_name(claims: Mapping[str, object]) -> bool:
    return any(
        _plain(claims.get(name), MAX_NAME) for name in ("name", "given_name", "family_name", "preferred_username")
    )


def claims_of(
    provider: Provider, token_claims: Mapping[str, object], userinfo: Callable[[], Mapping[str, object]] | None
) -> Claims:
    """What the app takes from a checked ID token, reading `userinfo` once, only when the token lacks the email, a
    name or the groups claim. A userinfo that names another subject fails the sign-in; one that can't be read fails
    it only when the email is missing (`OidcUnavailable`)."""
    groups_claim = provider.groups_claim
    wanted = "email" not in token_claims or not _has_name(token_claims)
    wanted = wanted or (groups_claim is not None and claim_value(token_claims, groups_claim) is None)
    info: Mapping[str, object] = {}
    failure: OidcRefused | None = None
    if wanted and userinfo is not None:
        try:
            info = userinfo()
        except OidcUnavailable as error:
            failure = error
    if "email" in token_claims:
        email, verified = _email(token_claims, provider)
    elif failure is not None:
        raise OidcUnavailable(f"the ID token has no email, and userinfo failed: {failure.reason}")
    else:
        email, verified = _email(info, provider)
    merged = {**info, **token_claims}
    groups, cut = _groups(claim_value(merged, groups_claim)) if groups_claim is not None else (None, False)
    locale = merged.get("locale")
    auth_time = token_claims.get("auth_time")  # signed: never userinfo's (review M5)
    return Claims(
        subject=str(token_claims["sub"]),
        email=email,
        email_verified=email is not None and verified,
        name=_name(merged, email),
        locale=locale if isinstance(locale, str) and 0 < len(locale) <= MAX_LOCALE else None,
        groups=groups,
        groups_cut=cut,
        auth_time=(
            datetime.fromtimestamp(auth_time, tz=UTC)
            if isinstance(auth_time, int | float) and not isinstance(auth_time, bool) and 0 <= auth_time <= _LATEST
            else None
        ),
    )
