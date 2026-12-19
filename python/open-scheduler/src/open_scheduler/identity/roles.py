"""Role mapping (M6 spec §2.4): permissions from a user's groups by configuration, tenant-wide, without role
assignments in the database, for hosts whose roles live in their own system.

A `RoleMap` maps a group to a preset's name (`viewer` … `owner`, M3 §3.2) or to a list of permissions; the group `*`
applies to every signed-in user. A preset means its permissions as the library defines them, with the active plugins'
permissions that name it, not the tenant's role of that preset, which the tenant may have changed. The plugins'
permissions are known once the API is made, so the map is bound to the scheduler then (`bind_scheduler`, which
`create_app` calls through the hooks' own); that's where a wrong name fails. Unbound, it refuses every decision.

Any host can use it, with JWTs or without:

    role_map = RoleMap({"scheduler-admins": "owner", "*": "member"})

    class Hooks:
        def bind_scheduler(self, scheduler):
            role_map.bind_scheduler(scheduler)

        def authorize(self, check):
            return role_map.decide(check)

Mapped permissions count wherever assigned ones do, but they aren't assignments: `role_assignment.last_admin` and the
role assignments' reads count the database's alone."""

import logging
import threading
from collections.abc import Mapping, Sequence
from dataclasses import replace
from types import MappingProxyType
from typing import TYPE_CHECKING, Final, cast

from ..hooks import AuthCheck, User
from ..permissions import PRESETS, decide, is_kind_scoped

if TYPE_CHECKING:
    from ..service import Scheduler

__all__ = ["EVERYONE", "RoleMap"]

EVERYONE: Final = "*"
"""The group every signed-in user is in, for the map."""

_log = logging.getLogger(__name__)


class RoleMap:
    """Permissions from groups (M6 spec §2.4). `mapping`: a group to a preset's name or to a list of permissions; it
    is copied, and checked when the map is bound."""

    def __init__(self, mapping: Mapping[str, str | Sequence[str]]) -> None:
        given = cast(Mapping[object, object], mapping)
        self._mapping: Mapping[object, object] = MappingProxyType({
            group: tuple(cast(Sequence[object], value)) if _is_list(value) else value for group, value in given.items()
        })  # fmt: skip
        self._lock = threading.Lock()
        self._resolved: Mapping[str, frozenset[str]] | None = None
        self._warned = False

    @property
    def mapping(self) -> Mapping[object, object]:
        """The map as given, each list as a tuple: read-only."""
        return self._mapping

    @property
    def bound(self) -> bool:
        """Whether the map has been bound to a scheduler."""
        return self._resolved is not None

    def bind_scheduler(self, scheduler: "Scheduler") -> None:
        """Binds the map to the scheduler's role model, with its plugins' permissions; a `ValueError` lists every
        group whose value is wrong. Binding again, to another scheduler, replaces the binding."""
        model = scheduler.plugins.role_model
        known = frozenset(model.permissions)
        problems: list[str] = []
        resolved: dict[str, frozenset[str]] = {}
        for group, value in self._mapping.items():
            if not isinstance(group, str) or not group:
                problems.append(f"{group!r}: a group must be a non-empty string")
                continue
            if isinstance(value, str):
                if value not in model.presets:
                    problems.append(f"{group!r}: unknown preset {value!r} (the presets: {', '.join(PRESETS)})")
                    continue
                resolved[group] = frozenset(model.presets[value])
                continue
            if not isinstance(value, tuple):
                problems.append(f"{group!r}: {value!r:.100} is neither a preset's name nor a list of permissions")
                continue
            entries = cast(tuple[object, ...], value)
            odd = [entry for entry in entries if not isinstance(entry, str)]
            if odd:
                problems.append(f"{group!r}: {odd[0]!r:.100} is neither a preset's name nor a list of permissions")
                continue
            names = cast(tuple[str, ...], entries)
            unknown = [name for name in names if name not in known and not is_kind_scoped(name)]  # M10 spec §3.6
            if unknown:
                problems.append(f"{group!r}: unknown permission {unknown[0]!r}")
                continue
            resolved[group] = frozenset(names)
        if problems:
            raise ValueError("the role map is wrong:\n" + "\n".join(f"- {problem}" for problem in problems))
        with self._lock:
            self._resolved = MappingProxyType(resolved)

    def permissions_for(self, user: User) -> frozenset[str]:
        """The user's mapped permissions: those of each of their groups in the map, and of `*`. A `RuntimeError` if
        the map isn't bound."""
        resolved = self._resolved
        if resolved is None:
            raise RuntimeError("the role map isn't bound: call bind_scheduler(scheduler) first (M6 spec §2.4)")
        held: set[str] = set(resolved.get(EVERYONE, ()))
        for group in user.groups:
            held.update(resolved.get(group, ()))
        return frozenset(held)

    def decide(self, check: AuthCheck) -> bool:
        """`permissions.decide()` over the check's permissions and the user's mapped ones, which count tenant-wide.
        Unbound, it refuses, and says so in the log once."""
        if self._resolved is None:
            with self._lock:
                warn, self._warned = not self._warned, True
            if warn:
                _log.warning(
                    "a RoleMap that isn't bound refuses every decision: bind it with bind_scheduler(scheduler) from "
                    "the hooks' own bind_scheduler, which create_app calls (M6 spec §2.4)"
                )
            return False
        return decide(replace(check, permissions=check.permissions | self.permissions_for(check.user)))


def _is_list(value: object) -> bool:
    return isinstance(value, Sequence) and not isinstance(value, str | bytes)
