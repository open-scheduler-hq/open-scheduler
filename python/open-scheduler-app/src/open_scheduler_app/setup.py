"""First-run setup (M7 spec §4.6). Until it's done, the serving process logs a setup code
(or takes `SETUP_CODE`); `POST /setup` with it makes the instance admin and the first organization in three steps,
each recorded in `osa_setting['setup']` by a write that locks that row first, so a retry resumes where the last try
stopped, with the user and organization it recorded, and two tries at once make one of each."""

import hashlib
import hmac
import logging
import secrets
import uuid
from typing import TYPE_CHECKING, Any, Final, cast

from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert as postgresql_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from open_scheduler.hooks import User
from open_scheduler.service import Scheduler
from open_scheduler.storage import Database

from .accounts import check_email, check_name, check_new_password, create_user, new_password
from .basics import check_country, check_region, check_zone
from .clock import Clock
from .errors import AppError, field_error
from .instance import setup_step
from .org_settings import OrganizationSettings, store_settings
from .organizations import create_organization
from .people import try_set_up_people
from .settings import AppSettings, normalize_setup_code
from .storage import SettingRow, reading, writing
from .throttle import Throttle, code_keys

if TYPE_CHECKING:
    from .api.schemas import SetupIn  # the API imports this module

__all__ = [
    "ALPHABET",
    "close_setup",
    "log_setup_code",
    "normalize_code",
    "prepare_setup",
    "run_setup",
    "setup_required",
]

ALPHABET: Final = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"  # Crockford's base32: 16 characters are 80 bits
_LENGTH: Final = 16
_RECORD: Final = "setup"
_CODE: Final = "setup_code"
_log: Final = logging.getLogger("open_scheduler_app.setup")


def normalize_code(text: str) -> str:
    """A code as typed, as it's compared: upper case, no spaces or hyphens, `O` read as `0`, `I` and `L` as `1`."""
    return normalize_setup_code(text)


def _hashed(code: str) -> str:
    return hashlib.sha256(normalize_code(code).encode()).hexdigest()


def _shown(code: str) -> str:
    return "-".join(code[at : at + 4] for at in range(0, len(code), 4))


def log_setup_code(public_url: str, code: str) -> None:
    """Log the code at WARNING, or at the configured level when that is higher (`LOG_LEVEL=error`): without the line,
    a fresh install can't be set up, and nothing would say why."""
    level = max(logging.WARNING, _log.getEffectiveLevel())
    _log.log(level, "Open Scheduler isn't set up yet: open %s/setup and enter the setup code %s", public_url, code)


def setup_required(database: Database) -> bool:
    with reading(database) as s:
        return setup_step(s) != "done"


def _store_code(s: Session, database: Database, hashed: str) -> None:
    """Write the code's hash, and nothing else: a replica starting during someone's setup changes no step."""
    values = {"key": _CODE, "value": {"hash": hashed}}
    if database.dialect_name == "postgresql":
        statement = postgresql_insert(SettingRow).values(values)
        s.execute(statement.on_conflict_do_update(index_elements=["key"], set_={"value": statement.excluded.value}))
    else:
        statement = sqlite_insert(SettingRow).values(values)
        s.execute(statement.on_conflict_do_update(index_elements=["key"], set_={"value": statement.excluded.value}))


def prepare_setup(database: Database, settings: AppSettings, clock: Clock) -> str | None:
    """At the start, while setup isn't done: store the hash of `SETUP_CODE`, or of a new code, which is returned to be
    logged (`XXXX-XXXX-XXXX-XXXX`). None when the code was given, or setup is done."""
    with writing(database) as s:
        if setup_step(s) == "done":
            return None
        if settings.setup_code is not None:
            _store_code(s, database, _hashed(settings.setup_code))
            return None
        code = "".join(secrets.choice(ALPHABET) for _ in range(_LENGTH))
        _store_code(s, database, _hashed(code))
    return _shown(code)


def _locked(s: Session) -> dict[str, Any]:
    """The setup's record, its row locked (PostgreSQL; SQLite's write is the lock)."""
    row = s.scalar(select(SettingRow).where(SettingRow.key == _RECORD).with_for_update())
    value: object = row.value if row is not None else None
    return dict(cast("dict[str, Any]", value)) if isinstance(value, dict) else {"step": "none"}


def _record(s: Session, record: dict[str, Any]) -> None:
    row = s.get(SettingRow, _RECORD)
    if row is None:
        s.add(SettingRow(key=_RECORD, value=record))
    else:
        row.value = record
    s.flush()


def close_setup(s: Session) -> None:
    """Setup is done, and its code gone, in the write `s`: its step 3, and what `open-scheduler admin create` does
    with the instance admin it makes, so /setup no longer takes a code that might have been
    logged, and no process logs one again."""
    record = _locked(s)
    if record.get("step") != "done":
        _record(s, {**record, "step": "done"})
    s.execute(delete(SettingRow).where(SettingRow.key == _CODE))


def _mark_done(database: Database) -> None:
    """Step 3: setup is done, and its code gone."""
    with writing(database) as s:
        close_setup(s)


def run_setup(
    database: Database,
    scheduler: Scheduler,
    body: "SetupIn",
    *,
    address: str | None,
    settings: AppSettings,
    throttle: Throttle,
    clock: Clock,
) -> uuid.UUID:
    """Set up the installation with the code: the instance admin (email verified), the organization and the
    membership; the admin as the owner of its tenant; done. Returns the admin's id, to sign them in. 409
    `setup.done` once done, 403 `setup.code_invalid` for a wrong code (guesses are throttled), 422 for the body.
    A retry resumes after the last recorded step, with the recorded user and organization."""
    keys = code_keys("setup", address)
    attempted_at = throttle.check(keys)
    with reading(database) as s:
        step = setup_step(s)
        stored = s.get(SettingRow, _CODE)
        value: object = stored.value if stored is not None else None
        hashed = cast("dict[str, object]", value).get("hash") if isinstance(value, dict) else None
    if step == "done":
        raise AppError(409, "setup.done")
    if not isinstance(hashed, str) or not hmac.compare_digest(hashed, _hashed(body.code)):
        raise AppError(403, "setup.code_invalid")
    throttle.succeeded(keys, attempted_at)
    email = check_email(body.email)
    name = check_name(body.name)
    check_new_password(body.password, email)
    try:
        organization = check_name(body.organization)
    except AppError:
        raise field_error("name.invalid", "organization", max=100) from None
    basics = OrganizationSettings(
        language=body.language,
        country=check_country(body.country),
        region=check_region(body.country, body.region),
        time_zone=check_zone(body.time_zone),
    )
    password = new_password(body.password, email)  # hashed before the write: SQLite has one writer

    with writing(database) as s:  # step 1: the user, the organization, the membership
        record = _locked(s)
        if record.get("step") == "done":
            raise AppError(409, "setup.done")
        if record.get("step") in (None, "none"):
            user = create_user(
                s, email=email, name=name, password=password, instance_admin=True, email_verified=True, clock=clock
            )
            organization_id = uuid.uuid4()
            made = create_organization(s, organization_id=organization_id, name=organization, owner=user, clock=clock)
            store_settings(made, basics)  # in the same write: a retry finds them
            record = {"step": "user", "user_id": str(user.id), "organization_id": str(organization_id)}
            _record(s, record)
    user_id = uuid.UUID(str(record["user_id"]))
    organization_id = uuid.UUID(str(record["organization_id"]))
    if record["step"] == "user":  # step 2: the library's owner role (idempotent)
        scheduler.bootstrap_owner(str(organization_id), str(user_id))
        with writing(database) as s:
            found = _locked(s)
            if found.get("step") == "user":
                _record(s, {**found, "step": "owner"})
    # People from the basics (M10 spec §8.1): outside the steps' record, so a retry runs it again; it changes nothing
    # the second time
    try_set_up_people(scheduler, database, organization_id, User(id=str(user_id)))
    _mark_done(database)  # step 3
    return user_id
