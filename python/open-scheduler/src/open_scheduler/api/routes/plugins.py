"""The active plugins (M4 spec §2.4), so a UI can tell which features the server has."""

from typing import Annotated

from fastapi import Query

from ...schemas import PluginOut
from ..routing import Session, make_router, problems

__all__ = ["plugins"]

plugins = make_router("plugins")


@plugins.get("/plugins", responses=problems())
def list_plugins(
    s: Session,
    locale: Annotated[
        str,
        Query(
            min_length=2,
            max_length=35,
            pattern=r"^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$",
            description="The locale of the plugins' messages, like `de` or `de-AT`; they fall back key by key to "
            "the language's, then to English.",
        ),
    ] = "en",
) -> list[PluginOut]:
    """The active plugins, in name order, for any signed-in user. A plugin's own routes are under
    `/v1/plugins/<name>/`."""
    return s.plugins(locale)
