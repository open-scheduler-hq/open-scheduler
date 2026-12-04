"""The active plugins (M4 spec §2.4), so a UI can tell which features the server has."""

from ...schemas import PluginOut
from ..routing import Session, make_router, problems

__all__ = ["plugins"]

plugins = make_router("plugins")


@plugins.get("/plugins", responses=problems())
def list_plugins(s: Session) -> list[PluginOut]:
    """The active plugins, in name order, for any signed-in user. A plugin's own routes are under
    `/v1/plugins/<name>/`."""
    return s.plugins()
