"""The Resource planning product (M10 spec §7): its declaration, its templates, and the plugin's code for projects,
clients and open roles."""

from .product import (
    PLANNING_PRODUCT_TEMPLATE,
    PLANNING_SAMPLES_TEMPLATE,
    planning_product,
    product_template,
    samples_template,
)

__all__ = [
    "PLANNING_PRODUCT_TEMPLATE",
    "PLANNING_SAMPLES_TEMPLATE",
    "planning_product",
    "product_template",
    "samples_template",
]
