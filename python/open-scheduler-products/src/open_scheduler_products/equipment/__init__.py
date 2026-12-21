"""The Equipment & rooms product (M10 spec §6): its declaration, its templates, and the plugin's code for categories,
qualifications and items out of service."""

from .product import (
    EQUIPMENT_PRODUCT_TEMPLATE,
    EQUIPMENT_SAMPLES_TEMPLATE,
    equipment_product,
    product_template,
    samples_template,
)

__all__ = [
    "EQUIPMENT_PRODUCT_TEMPLATE",
    "EQUIPMENT_SAMPLES_TEMPLATE",
    "equipment_product",
    "product_template",
    "samples_template",
]
