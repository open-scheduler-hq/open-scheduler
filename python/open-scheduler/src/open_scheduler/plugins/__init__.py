"""The plugin API (M4 spec §2.2): hooks, the classes plugins declare what they add with, and the helpers they use.
Plugins import from here, `open_scheduler.errors`, `open_scheduler.schemas` and `open_scheduler.hooks`. Experimental
during 0.x, like the hooks.

Names that live in the service and API packages come through `__getattr__` (PEP 562): those packages import this one,
so importing them here, as the package loads, would be a cycle.
"""

import importlib
from typing import TYPE_CHECKING

from ..storage.base import SystemTable
from .declarations import (
    PAGE_VIEWS,
    RESERVED,
    WIZARD_KINDS,
    Action,
    CustomFieldType,
    DefaultRoles,
    Delivery,
    EncryptedColumn,
    EventHandler,
    EventKind,
    Handling,
    JobKind,
    NoticeContext,
    NoticeDraft,
    NoticeKind,
    NotificationChannel,
    Permission,
    PluginError,
    PluginRoutes,
    Product,
    ProductDefaults,
    ProductPage,
    ProductRole,
    ProductSetup,
    ProductTeardown,
    PurgeContext,
    RefusalCheck,
    RenderedTexts,
    RuleKind,
    Schedule,
    Template,
    WizardKind,
    WizardOption,
    WizardQuestion,
)
from .manager import ENTRY_POINT_GROUP, ActivePlugin, IncompatiblePluginError, Plugins, UiModule
from .read import ReadLimitExceeded, ReadNode, ReadResource, ReadResourceType, WorkspaceRead
from .spec import BookingCheck, Finding, RuleCheck, RuleViolation, hookimpl

if TYPE_CHECKING:
    from ..api.plugin_routes import Public, Session, credential_of, public_router, router
    from ..api.routing import RAW_BODY
    from ..engine.fields import unique_key
    from ..service.jobs import GiveUp, Retry, Running
    from ..service.plugin_jobs import queue
    from ..service.tree import tree_order
    from ..service.visibility import private_block_id

__all__ = [
    "ENTRY_POINT_GROUP",
    "PAGE_VIEWS",
    "RAW_BODY",
    "RESERVED",
    "WIZARD_KINDS",
    "Action",
    "ActivePlugin",
    "BookingCheck",
    "CustomFieldType",
    "DefaultRoles",
    "Delivery",
    "EncryptedColumn",
    "EventHandler",
    "EventKind",
    "Finding",
    "GiveUp",
    "Handling",
    "IncompatiblePluginError",
    "JobKind",
    "NoticeContext",
    "NoticeDraft",
    "NoticeKind",
    "NotificationChannel",
    "Permission",
    "PluginError",
    "PluginRoutes",
    "Plugins",
    "Product",
    "ProductDefaults",
    "ProductPage",
    "ProductRole",
    "ProductSetup",
    "ProductTeardown",
    "Public",
    "PurgeContext",
    "ReadLimitExceeded",
    "ReadNode",
    "ReadResource",
    "ReadResourceType",
    "RefusalCheck",
    "RenderedTexts",
    "Retry",
    "RuleCheck",
    "RuleKind",
    "RuleViolation",
    "Running",
    "Schedule",
    "Session",
    "SystemTable",
    "Template",
    "UiModule",
    "WizardKind",
    "WizardOption",
    "WizardQuestion",
    "WorkspaceRead",
    "credential_of",
    "hookimpl",
    "private_block_id",
    "public_router",
    "queue",
    "router",
    "tree_order",
    "unique_key",
]

_LAZY: dict[str, str] = {
    "GiveUp": "open_scheduler.service.jobs",
    "Public": "open_scheduler.api.plugin_routes",
    "RAW_BODY": "open_scheduler.api.routing",
    "Retry": "open_scheduler.service.jobs",
    "Running": "open_scheduler.service.jobs",
    "Session": "open_scheduler.api.plugin_routes",
    "credential_of": "open_scheduler.api.plugin_routes",
    "private_block_id": "open_scheduler.service.visibility",
    "public_router": "open_scheduler.api.plugin_routes",
    "queue": "open_scheduler.service.plugin_jobs",
    "router": "open_scheduler.api.plugin_routes",
    "tree_order": "open_scheduler.service.tree",
    "unique_key": "open_scheduler.engine.fields",
}


def __getattr__(name: str) -> object:
    module = _LAZY.get(name)
    if module is None:
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
    return getattr(importlib.import_module(module), name)
