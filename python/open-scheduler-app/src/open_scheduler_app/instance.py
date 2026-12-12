"""The installation's own settings (M7 spec §6.5), kept in `osa_setting['instance']`: its name, whether people may
sign up, and who may create organizations. Part D's `PATCH /instance` writes them; a missing or odd value reads as its
default."""

from dataclasses import dataclass
from typing import Final, Literal, cast

from sqlalchemy.orm import Session

from .storage import SettingRow

__all__ = ["DEFAULT_NAME", "Instance", "OrganizationCreation", "instance", "setup_step", "store_instance"]

DEFAULT_NAME: Final = "Open Scheduler"
OrganizationCreation = Literal["instance_admins", "everyone"]


@dataclass(frozen=True)
class Instance:
    name: str = DEFAULT_NAME
    sign_up: bool = False
    organization_creation: OrganizationCreation = "instance_admins"
    was_open: bool = False
    """Whether anyone could create organizations before this was closed to instance admins: strangers' may be among
    them, so the instance's AI key isn't shared by default any more (`ai.AppAiHost`)."""


def _object(s: Session, key: str) -> dict[str, object]:
    """A setting's value when it's a JSON object, else an empty one."""
    row = s.get(SettingRow, key)
    value: object = row.value if row is not None else None
    return cast("dict[str, object]", value) if isinstance(value, dict) else {}


def instance(s: Session) -> Instance:
    value = _object(s, "instance")
    name = value.get("name")
    sign_up = value.get("sign_up")
    creation = value.get("organization_creation")
    return Instance(
        name=name if isinstance(name, str) and name.strip() else DEFAULT_NAME,
        sign_up=sign_up is True,
        organization_creation="everyone" if creation == "everyone" else "instance_admins",
        was_open=value.get("was_open") is True,
    )


def store_instance(s: Session, settings: Instance) -> None:
    """Write the installation's settings (an instance admin's `PATCH /instance`), keeping any other key stored."""
    value = {
        **_object(s, "instance"),
        "name": settings.name,
        "sign_up": settings.sign_up,
        "organization_creation": settings.organization_creation,
        "was_open": settings.was_open,
    }
    row = s.get(SettingRow, "instance")
    if row is None:
        s.add(SettingRow(key="instance", value=value))
    else:
        row.value = value
    s.flush()


def setup_step(s: Session) -> str:
    """The step setup reached (decision 13): `none`, …, `done`."""
    step = _object(s, "setup").get("step")
    return step if isinstance(step, str) else "none"
