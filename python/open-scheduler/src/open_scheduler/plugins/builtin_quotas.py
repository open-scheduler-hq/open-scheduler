"""The built-in quota check (spec §6.4)."""

from .. import __version__
from ..engine.quotas import QuotaPer, check_quota
from .spec import BookingCheck, Finding, hookimpl

OPEN_SCHEDULER_REQUIRES = f"=={__version__}"


@hookimpl(tryfirst=True)
def validate_booking(check: BookingCheck) -> list[Finding]:
    """`quota.exceeded` per subject whose period the change takes (further) over quota. A per-resource subject points
    at its place in the request's resources, and names the resource, so the message can show its name."""
    resources = [allocation.resource_id for allocation in check.candidate.allocations]
    findings: list[Finding] = []
    for quota_check in check.quotas:
        per_resource = quota_check.quota.per is QuotaPer.RESOURCE
        for violation in check_quota(quota_check):
            params = dict(violation.params)
            path: tuple[str | int, ...] = ()
            if per_resource:
                params["resource_id"] = violation.subject
                if violation.subject in resources:
                    path = ("resources", resources.index(violation.subject))
            findings.append(Finding("quota.exceeded", violation.reject, params, kind="rule", path=path))
    return findings
