"""Equipment's rule kinds (M10 spec §6.2): `products.qualified` on every category's booking type, and
`products.desk_only` on Maintenance."""

from pydantic import BaseModel, ConfigDict

from open_scheduler.plugins import RuleKind

from .outages import check_desk_only, refused_desk_only
from .qualifications import check_qualified, refused_unqualified

__all__ = ["rule_kinds"]


class NoParams(BaseModel):
    model_config = ConfigDict(extra="forbid")


def rule_kinds() -> list[RuleKind]:
    return [
        RuleKind("products.qualified", NoParams, check_qualified, refused_unqualified),
        RuleKind("products.desk_only", NoParams, check_desk_only, refused_desk_only),
    ]
