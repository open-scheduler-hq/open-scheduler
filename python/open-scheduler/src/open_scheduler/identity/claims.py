"""Reading a claim by its name or a path (M6 spec §2.3), without PyJWT: a host reads an OIDC provider's claims, such
as a groups claim, the way the identity adapter does (M7 part E)."""

from collections.abc import Mapping
from typing import cast

__all__ = ["claim_value"]


def claim_value(claims: Mapping[str, object], path: str) -> object:
    """The claim named `path`; when there's none and the name holds dots, the value at that path into nested objects;
    else None. An exact name wins over a path: `{"a.b": 1}` answers 1 for `a.b`."""
    if path in claims:
        return claims[path]
    if "." not in path:
        return None
    node: object = claims
    for piece in path.split("."):
        if not isinstance(node, Mapping):
            return None
        entries = cast(Mapping[object, object], node)
        if piece not in entries:
            return None
        node = entries[piece]
    return node
