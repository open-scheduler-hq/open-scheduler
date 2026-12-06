"""Notice kinds and notification channels, as plugins declare them (M7 spec §2.2, §2.6), and the hosts' new optional
hooks (§2.4, §2.7): the registry collects and checks them, `PluginOut` lists them, and each refusal names the plugin."""

from collections.abc import Collection, Iterable, Sequence
from datetime import timedelta
from typing import Any

import pytest

from open_scheduler.hooks import NotificationPreferences, PermissionHolders, UserDirectory
from open_scheduler.identity.hooks import JwtHooks
from open_scheduler.plugins import (
    Delivery,
    NoticeContext,
    NoticeDraft,
    NoticeKind,
    NotificationChannel,
    PluginError,
    Plugins,
    hookimpl,
)
from open_scheduler.plugins import builtin as builtin_module
from open_scheduler.plugins.declarations import notice_text_key
from open_scheduler.service import Scheduler
from open_scheduler.storage import Database

from ..service.conftest import ALICE


def _make(context: NoticeContext) -> Sequence[NoticeDraft]:
    return []


def _deliver(delivery: Delivery) -> None: ...


def kind(name: str = "pings.ping", **values: Any) -> NoticeKind:
    given: dict[str, Any] = {"name": name, "events": ("booking.created",), "make": _make, **values}
    return NoticeKind(**given)


def channel(name: str = "pings.sms", **values: Any) -> NotificationChannel:
    given: dict[str, Any] = {"name": name, "deliver": _deliver, **values}
    return NotificationChannel(**given)


class Pings:
    """A plugin declaring the notice kinds and channels it's given."""

    OPEN_SCHEDULER_NAME = "pings"
    OPEN_SCHEDULER_REQUIRES = ">=0"

    def __init__(self, kinds: Sequence[object] = (), channels: Sequence[object] = ()) -> None:
        self.kinds = list(kinds)
        self.channels = list(channels)

    @hookimpl
    def notice_kinds(self) -> list[object]:
        return self.kinds

    @hookimpl
    def notification_channels(self) -> list[object]:
        return self.channels

    @hookimpl
    def messages(self) -> dict[str, dict[str, str]]:
        """A title for each kind it declares, which startup needs (M7 spec §2.6)."""
        plugin = self.OPEN_SCHEDULER_NAME
        names = [k.name for k in self.kinds if isinstance(k, NoticeKind)]
        return {"en": {f"{notice_text_key(plugin, name)}.title": name for name in names}}


def plugins(*given: object) -> Plugins:
    return Plugins(given, load_entry_points=False)


def test_kinds_and_channels_are_collected_by_name_with_their_plugin() -> None:
    registry = plugins(Pings([kind(), kind("pings.pong", email_default=True)], [channel()]))
    assert list(registry.notice_kinds) == ["pings.ping", "pings.pong"]
    assert registry.notice_kinds["pings.pong"].email_default
    assert registry.notice_kind_plugins == {"pings.ping": "pings", "pings.pong": "pings"}
    assert list(registry.channels) == ["pings.sms"]


def test_plugin_out_lists_them(db: Database) -> None:
    scheduler = Scheduler(db, plugins=[Pings([kind(email_default=True)], [channel()])], load_entry_points=False)
    with scheduler.session("acme", ALICE) as s:
        (listed,) = [p for p in s.plugins() if p.name == "pings"]
        others = [p for p in s.plugins() if p.name != "pings"]
    assert [(k.name, k.email_default) for k in listed.notice_kinds] == [("pings.ping", True)]
    assert listed.channels == ["pings.sms"]
    assert all(p.channels == [] for p in others)  # the inbox is core's, no plugin's


@pytest.mark.parametrize(
    ("given", "says"),
    [
        (Pings([kind("other.ping")]), "pings.<name>"),
        (Pings(channels=[channel("other.sms")]), "pings.<name>"),
        (Pings(channels=[channel("inbox")]), "pings.<name>"),
        (Pings(channels=[channel("pings." + "s" * 51)]), "56 characters"),
        (Pings([kind(), kind()]), "comes twice"),
        (Pings(channels=[channel(), channel()]), "comes twice"),
        (Pings([kind(events=())]), "events of 'pings.ping'"),
        (Pings([kind(events=("nonsense",))]), "events of 'pings.ping'"),
        (Pings([kind(make="no")]), "make of 'pings.ping'"),
        (Pings([kind(email_default="yes")]), "email_default of 'pings.ping'"),
        (Pings([kind(values=("start", 3))]), "values of 'pings.ping'"),
        (Pings(channels=[channel(deliver=None)]), "deliver of 'pings.sms'"),
        (Pings(channels=[channel(retries=(timedelta(-1),))]), "retries of 'pings.sms'"),
        (Pings(channels=[channel(jitter=-1)]), "jitter of 'pings.sms'"),
        (Pings(["not a kind"]), "list of NoticeKind"),
        (Pings(channels=["not a channel"]), "list of NotificationChannel"),
    ],
)
def test_each_refusal_names_the_plugin(given: Pings, says: str) -> None:
    with pytest.raises(PluginError, match="plugin 'pings'") as refused:
        plugins(given)
    assert says in str(refused.value)


class Notices(Pings):
    """A stand-in for the built-in `notices` plugin, naming kinds as the core's events are named."""

    OPEN_SCHEDULER_NAME = "notices"

    def __init__(self) -> None:
        super().__init__([kind("booking.requested"), kind("series.approved", events=("series.updated",))])


def test_only_the_built_in_notices_plugin_names_kinds_booking_and_series(monkeypatch: pytest.MonkeyPatch) -> None:
    with pytest.raises(PluginError, match="plugin 'notices'"):
        plugins(Notices())  # not one of the built-in plugins
    monkeypatch.setattr(builtin_module, "BUILTIN_PLUGINS", (Notices,), raising=False)
    registry = plugins()
    assert registry.names == ["notices"]
    assert registry.notice_kind_plugins == {"booking.requested": "notices", "series.approved": "notices"}


def test_the_built_in_notices_plugin_names_any_other_kind_as_its_own(monkeypatch: pytest.MonkeyPatch) -> None:
    class Wrong(Notices):
        def __init__(self) -> None:
            Pings.__init__(self, [kind("workspace.created")])

    monkeypatch.setattr(builtin_module, "BUILTIN_PLUGINS", (Wrong,), raising=False)
    with pytest.raises(PluginError, match="plugin 'notices'"):
        plugins()


class Directory:
    def group_members(self, tenant_id: str, group: str) -> Iterable[str]:
        return []

    def all_users(self, tenant_id: str) -> Iterable[str]:
        return []


class Holders:
    def permission_holders(self, tenant_id: str, workspace_id: object, permission: str) -> Iterable[str]:
        return []


class Preferences:
    def notice_channels(self, tenant_id: str, user_id: str, kind: str) -> Collection[str] | None:
        return None


def test_the_hosts_new_hooks_are_recognized() -> None:
    assert isinstance(Directory(), UserDirectory)
    assert isinstance(Holders(), PermissionHolders)
    assert isinstance(Preferences(), NotificationPreferences)
    assert not isinstance(Holders(), UserDirectory)


def test_jwt_hooks_implement_none_of_them() -> None:
    methods = ["group_members", "all_users", "permission_holders", "notice_channels"]
    assert [method for method in methods if hasattr(JwtHooks, method)] == []
