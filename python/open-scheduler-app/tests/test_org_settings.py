"""An organization's settings (M7 spec §6.4; part D plan, decision 13): kept as JSON in `osa_organization.settings`, an
odd stored value reading as its default."""

import uuid
from datetime import UTC, datetime
from typing import Any

import pytest

from open_scheduler_app.org_settings import OrganizationSettings, organization_settings, store_settings
from open_scheduler_app.storage import OrganizationRow


def row(settings: Any) -> OrganizationRow:
    return OrganizationRow(
        id=uuid.uuid4(), name="Acme", created_at=datetime(2026, 12, 7, tzinfo=UTC), settings=settings
    )


def test_an_empty_value_reads_as_the_defaults() -> None:
    assert organization_settings(row({})) == OrganizationSettings()
    assert organization_settings(row(None)) == OrganizationSettings()
    assert organization_settings(row([1, 2])) == OrganizationSettings()
    assert OrganizationSettings() == OrganizationSettings("off", (), 7, None)


@pytest.mark.parametrize(
    "stored",
    [
        {"require_2fa": "sometimes"},
        {"require_2fa": 1},
        {"default_groups": "not a list"},
        {"default_groups": ["not a uuid", 3]},
        {"invitation_days": 0},
        {"invitation_days": 31},
        {"invitation_days": "7"},
        {"invitation_days": True},
        {"token_max_days": 0},
        {"token_max_days": 3651},
        {"token_max_days": 1.5},
        {"language": "fr"},
        {"language": 1},
    ],
)
def test_an_odd_value_reads_as_its_default(stored: dict[str, Any]) -> None:
    assert organization_settings(row(stored)) == OrganizationSettings()


def test_settings_round_trip() -> None:
    group = uuid.uuid4()
    wanted = OrganizationSettings(
        require_2fa="admins", default_groups=(group,), invitation_days=30, token_max_days=90, language="de"
    )
    found = row({})
    store_settings(found, wanted)
    assert found.settings == {
        "require_2fa": "admins",
        "default_groups": [str(group)],
        "invitation_days": 30,
        "token_max_days": 90,
        "language": "de",
    }
    assert organization_settings(found) == wanted
    store_settings(found, OrganizationSettings())
    assert organization_settings(found) == OrganizationSettings()
