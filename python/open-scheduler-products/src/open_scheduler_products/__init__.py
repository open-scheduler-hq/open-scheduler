"""Open Scheduler's products (M10 spec §13), for now their templates (M8 spec §8.2): the built-in plugin `products`."""

from .plugin import ProductsPlugin, plugin

__all__ = ["ProductsPlugin", "plugin"]
