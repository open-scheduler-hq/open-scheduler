"""The app's web layer: who calls (`Identify`), the headers every answer carries, and the built web app."""

from .headers import CONTENT_SECURITY_POLICY, SecurityHeaders
from .identify import ORGANIZATION_HEADER, Caller, Identify, caller_of, remember_caller
from .static import WEB_DIST, web_app

__all__ = [
    "CONTENT_SECURITY_POLICY",
    "ORGANIZATION_HEADER",
    "WEB_DIST",
    "Caller",
    "Identify",
    "SecurityHeaders",
    "caller_of",
    "remember_caller",
    "web_app",
]
