"""The app and the AI plugin (M9 spec §2.4, §2.6; part A plan, decisions 11 and 12): the host the plugin asks whether
the instance's key is shared by default, and the plugin itself when it's on."""

from typing import Literal
from urllib.parse import quote

from open_scheduler_ai import AiPlugin, ai_plugin
from open_scheduler_ai.settings import keep_share

from .errors import AppError
from .hooks import INSTANCE_TENANT
from .instance import instance
from .paths import landing
from .state import AppState
from .storage import reading

__all__ = ["AppAiHost", "attach_ai", "keep_unshared", "the_ai"]


class AppAiHost:
    """The instance's key is shared by default only where instance admins alone create organizations, and always did,
    so a stranger can't open one and spend it. Read at every call: a change applies at once."""

    def __init__(self, state: AppState) -> None:
        self.state = state

    def share_default(self) -> Literal["all", "none"]:
        with reading(self.state.database) as s:
            found = instance(s)
            return "none" if found.organization_creation == "everyone" or found.was_open else "all"

    def proposal_link(self, tenant_id: str, workspace_id: str, proposal_id: str) -> str | None:
        """Where an assistant's proposal opens (part D plan, decision 13): its workspace's page, which reads
        `?proposal=`; None outside an organization."""
        if tenant_id == INSTANCE_TENANT:
            return None
        path = f"/o/{quote(tenant_id, safe='')}/w/{quote(workspace_id, safe='')}"
        return landing(self.state.settings.public_url, path, proposal=proposal_id)


def attach_ai(state: AppState) -> None:
    """Tells the AI plugin, when it's on, about the app."""
    try:
        found = ai_plugin(state.scheduler.plugins)
    except LookupError:
        return
    found.attach(AppAiHost(state))


def keep_unshared(state: AppState, *, by: str) -> None:
    """Before organization creation closes to instance admins again: the instance's key stays unshared until an
    instance admin chooses, since strangers may have opened organizations while anyone could (the whole-project
    review, AI-1). A choice already saved, or the environment's, stays. With the plugin switched off there's nothing to
    save it in: `Instance.was_open` then keeps the default at `none`."""
    try:
        found = ai_plugin(state.scheduler.plugins)
    except LookupError:
        return
    keep_share(state.scheduler, found, "none", by=by)


def the_ai(state: AppState) -> AiPlugin:
    """The AI plugin; 404 `ai.off` when it's not installed or switched off."""
    try:
        return ai_plugin(state.scheduler.plugins)
    except LookupError:
        raise AppError(404, "ai.off") from None
