"""Open Scheduler's optional AI (M9 spec): the built-in plugin `ai`, off until an admin adds a key."""

from .plugin import AiHost, AiPlugin, ai_plugin, plugin

__all__ = ["AiHost", "AiPlugin", "ai_plugin", "plugin"]
