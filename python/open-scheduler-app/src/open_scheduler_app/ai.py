"""The app and the AI plugin (M9 spec §2.4, §2.6; part A plan, decisions 11 and 12): the host the plugin asks whether
the instance's key is shared by default, and the plugin itself when it's on."""

from typing import Literal

from open_scheduler_ai import AiPlugin, ai_plugin

from .errors import AppError
from .instance import instance
from .state import AppState
from .storage import reading

__all__ = ["AppAiHost", "attach_ai", "the_ai"]


class AppAiHost:
    """The instance's key is shared by default only where instance admins alone create organizations, so a stranger
    can't open one and spend it. Read at every call: a change applies at once."""

    def __init__(self, state: AppState) -> None:
        self.state = state

    def share_default(self) -> Literal["all", "none"]:
        with reading(self.state.database) as s:
            return "none" if instance(s).organization_creation == "everyone" else "all"


def attach_ai(state: AppState) -> None:
    """Tells the AI plugin, when it's on, about the app."""
    try:
        found = ai_plugin(state.scheduler.plugins)
    except LookupError:
        return
    found.attach(AppAiHost(state))


def the_ai(state: AppState) -> AiPlugin:
    """The AI plugin; 404 `ai.off` when it's not installed or switched off."""
    try:
        return ai_plugin(state.scheduler.plugins)
    except LookupError:
        raise AppError(404, "ai.off") from None
