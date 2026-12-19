"""The plugin `ai` (M9 spec §2.1): its tables, its sealed columns, its routes and texts.

One object serves a scheduler: the entry point's, or one given in code. It reads the environment whenever a scheduler
loads it (`api_routes`, called as the plugins load), so an unknown `OPEN_SCHEDULER_AI_*` name stops the start. A host
`attach`es itself to answer what only it knows: whether organizations may use the instance's key by default."""

import os
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import TYPE_CHECKING, Literal, Protocol

from open_scheduler.plugins import (
    ActivePlugin,
    EncryptedColumn,
    JobKind,
    PluginRoutes,
    Plugins,
    PurgeContext,
    Schedule,
    hookimpl,
)

from .environment import AiEnvironment, read_environment
from .messages import MESSAGES
from .models import INSTANCE_KEY, SETTING_KEY

if TYPE_CHECKING:
    from .providers.base import Provider, ProviderSettings
    from .providers.transport import Network

__all__ = ["NAME", "AiHost", "AiPlugin", "ai_plugin", "plugin"]

NAME = "ai"


class AiHost(Protocol):
    """What the host answers the plugin."""

    def share_default(self) -> Literal["all", "none"]:
        """Whether organizations may use the instance's key when nothing says otherwise: `none` where anyone may
        create an organization, so a stranger can't spend the instance admin's key. Asked at every use."""
        ...

    # Optional: `proposal_link(tenant_id, workspace_id, proposal_id) -> str | None`,
    # where the person opens a proposal in the host's app. Without it, `OPEN_SCHEDULER_AI_PROPOSAL_URL` is filled in.


class AiPlugin:
    OPEN_SCHEDULER_NAME = NAME
    OPEN_SCHEDULER_REQUIRES = ">=0.1.0.dev0,<0.2"  # the core versions it works with

    def __init__(
        self,
        environ: Mapping[str, str] | None = None,
        *,
        factory: "Callable[[ProviderSettings], Provider] | None" = None,
        network: "Network | None" = None,
    ) -> None:
        """`environ`: the variables to read (tests); None reads the process's at every load. `factory` makes the
        provider for given settings instead of the installed ones (tests: `FakeProvider`); `network` replaces how
        requests reach the network (tests)."""
        self._environ = environ
        self._environment: AiEnvironment | None = None
        self.host: AiHost | None = None
        self.factory = factory
        self.network = network

    def __repr__(self) -> str:
        return "AiPlugin()"

    @property
    def environment(self) -> AiEnvironment:
        if self._environment is None:
            self._environment = read_environment(os.environ if self._environ is None else self._environ)
        return self._environment

    def attach(self, host: AiHost) -> None:
        self.host = host

    def share_default(self) -> Literal["all", "none"]:
        return self.host.share_default() if self.host is not None else "all"

    def provider(self, settings: "ProviderSettings", *, allow_private: bool) -> "Provider":
        """The provider for `settings`, its requests through the pinned transport (`HTTPS_PROXY` from the process)."""
        if self.factory is not None:
            return self.factory(settings)
        from .providers import build_provider

        return build_provider(settings, allow_private=allow_private, environ=os.environ, network=self.network)

    @hookimpl
    def migrations(self) -> Path:
        return Path(__file__).parent / "migrations"

    @hookimpl
    def sealed_columns(self) -> list[EncryptedColumn]:
        return [INSTANCE_KEY, SETTING_KEY]

    @hookimpl
    def messages(self) -> dict[str, dict[str, str]]:
        return MESSAGES

    @hookimpl
    def purge_tenant(self, context: PurgeContext, tenant_id: str) -> int:
        """Every row of the tenant in the plugin's tables: its settings, setups, proposals, throttle counts and usage
        (M10 spec §3.14). The instance's settings stay."""
        from typing import Any, cast

        from sqlalchemy import CursorResult, delete

        from .models import AiProposal, AiSetting, AiSetup, AiThrottle, AiUsage

        s = context.session
        gone = 0
        for model in (AiProposal, AiSetup, AiSetting, AiThrottle, AiUsage):
            statement = delete(model).where(model.tenant_id == tenant_id).execution_options(synchronize_session=False)
            gone += cast(CursorResult[Any], s.execute(statement)).rowcount
        return gone

    @hookimpl
    def purge_user(self, context: PurgeContext, user_id: str) -> int:
        """The person's throttle counts go, their name on the organization's settings, their setups and their
        proposals (M9 spec §2.8)."""
        from typing import Any

        from sqlalchemy import CursorResult, delete, update

        from .models import AiProposal, AiSetting, AiSetup, AiThrottle

        s = context.session
        mine = AiThrottle.tenant_id == context.tenant_id, AiThrottle.user_id == user_id
        gone: CursorResult[Any] = s.execute(  # pyright: ignore[reportAssignmentType]  # a DML statement's result
            delete(AiThrottle).where(*mine).execution_options(synchronize_session=False)
        )
        named: CursorResult[Any] = s.execute(  # pyright: ignore[reportAssignmentType]
            update(AiSetting)
            .where(AiSetting.updated_by == user_id)
            .values(updated_by=None)
            .execution_options(synchronize_session=False)
        )
        setups: CursorResult[Any] = s.execute(  # pyright: ignore[reportAssignmentType]
            delete(AiSetup)
            .where(AiSetup.tenant_id == context.tenant_id, AiSetup.user_id == user_id)
            .execution_options(synchronize_session=False)
        )
        proposals: CursorResult[Any] = s.execute(  # pyright: ignore[reportAssignmentType]
            delete(AiProposal)
            .where(AiProposal.tenant_id == context.tenant_id, AiProposal.user_id == user_id)
            .execution_options(synchronize_session=False)
        )
        return gone.rowcount + named.rowcount + setups.rowcount + proposals.rowcount

    @hookimpl
    def job_kinds(self) -> list[JobKind]:
        from .proposals import proposals_prune
        from .setup.turns import setup_prune, setup_turn

        return [setup_turn, setup_prune, proposals_prune]

    @hookimpl
    def schedules(self) -> list[Schedule]:
        from .proposals import prune_schedule as proposals_schedule
        from .setup.turns import prune_schedule

        return [prune_schedule, proposals_schedule]

    @hookimpl
    def api_routes(self) -> PluginRoutes:
        self._environment = None  # read again for this scheduler; a wrong name stops it here
        self.environment  # noqa: B018
        from .routes import signed_in

        return PluginRoutes(router=signed_in)


def ai_plugin(plugins: Plugins) -> AiPlugin:
    """The scheduler's AI plugin. `LookupError` when it isn't active."""
    found: ActivePlugin | None = next((p for p in plugins.active if p.name == NAME), None)
    if found is None or not isinstance(found.plugin, AiPlugin):
        raise LookupError("the AI plugin isn't active")
    return found.plugin


plugin = AiPlugin()
