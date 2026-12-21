"""The Leave product (M10 spec §5): its declaration, its template, and the plugin's code that keeps allowances."""

from .product import (
    LEAVE,
    LEAVE_PRODUCT_TEMPLATE,
    LEAVE_SAMPLES_TEMPLATE,
    leave_product,
    product_template,
    samples_template,
)

__all__ = [
    "LEAVE",
    "LEAVE_PRODUCT_TEMPLATE",
    "LEAVE_SAMPLES_TEMPLATE",
    "leave_product",
    "product_template",
    "samples_template",
]
