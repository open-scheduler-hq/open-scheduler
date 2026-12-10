"""`just ai-smoke` (M9 spec §8; part B plan, decision 18): a fixed list of cases run against the provider the
environment names (`OPEN_SCHEDULER_AI_*`), each answer printed beside what a good answer holds, for a person to judge.
It spends the key's tokens, so it's run by hand, never in CI.

`python -m open_scheduler_ai.smoke setup`: the two setup descriptions, each run as a setup runs (a turn, then up to
two repairs with the checks' errors), against a throwaway SQLite database; for each turn, the summary, the preview's
facts and the checks' outcome. Part C adds `bookings`."""

import os
import sys
import tempfile
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final, TextIO

from open_scheduler.hooks import User
from open_scheduler.plugins import PluginError, Plugins
from open_scheduler.schemas import TemplateDescriptionIn, TemplatePreviewOut
from open_scheduler.service import Scheduler, SchedulerSession
from open_scheduler.storage import migrate

from .environment import read_environment
from .plugin import NAME
from .providers import Provider, ProviderError, ProviderSettings
from .setup.checks import Checked, check_answer
from .setup.prompt import setup_request
from .setup.turns import TURNS

__all__ = ["SETUP_CASES", "SetupCase", "main"]

_MESSAGE: Final = 300


@dataclass(frozen=True)
class SetupCase:
    description: str
    locale: str
    holds: tuple[str, ...]
    """What a good answer holds, in a person's words."""


SETUP_CASES: Final = (
    SetupCase(
        "Our biology lab has three confocal microscopes and a cell sorter. Only people trained on an instrument may "
        "book it. Bookings last 30 minutes to 4 hours and are made at least a day ahead; the lab manager approves "
        "bookings of the cell sorter.",
        "en",
        (
            "a resource type for the instruments, with the four instruments as its resources",
            "who may book each instrument: a principals field of trained people, and a rule that uses it",
            "bookings of 30 minutes to 4 hours, made at least a day ahead",
            "approval by the lab manager for the cell sorter only",
        ),
    ),
    SetupCase(
        "Urlaubsplanung für unser Team von acht Leuten in Bayern. Jeder hat 30 Urlaubstage im Jahr, Resturlaub "
        "verfällt Ende März. Urlaub genehmigt die Teamleitung; Krankheit wird nur eingetragen.",
        "de",
        (
            "a resource type for people, in a tree for the team",
            "a vacation type approved by the team lead, and a sickness type with no approval, kept private",
            "a yearly quota of 30 days counting vacation, carried over until the end of March",
            "German names and texts, and the workspace in Europe/Berlin",
        ),
    ),
)


def _facts(preview: TemplatePreviewOut) -> list[str]:
    lines = [f"workspace: {preview.workspace.name} ({preview.workspace.time_zone})"]
    for kind in preview.resource_types:
        fields = ", ".join(f"{f.key}: {f.type}" for f in kind.fields) or "no fields"
        lines.append(f"resource type: {kind.name} ({kind.resources} resources; {fields})")
    for booking in preview.booking_types:
        rules = ", ".join(rule.kind for rule in booking.rules) or "no rules"
        quotas = f"; counted by {', '.join(booking.quotas)}" if booking.quotas else ""
        lines.append(f"booking type: {booking.name} ({booking.approval_stages} approval stages; {rules}{quotas})")
    for quota in preview.quotas:
        lines.append(f"quota: {quota.name} ({quota.allowance} {quota.unit} per {quota.per}, {quota.period})")
    lines += [f"blocked period: {block.name}" for block in preview.blocked_periods]
    for grant in preview.assignments:
        whom = grant.principal or {}
        lines.append(f"role: {grant.role} for {whom.get('kind', 'everyone')} {whom.get('id', '')}".rstrip())
    return lines


def _run_case(
    case: SetupCase, number: int, provider: Provider, person: SchedulerSession, plugins: Plugins, out: TextIO
) -> None:
    out.write(f"\n=== Case {number} ({case.locale}): {case.description}\n")
    out.write("A good answer holds:\n" + "".join(f"  - {holds}\n" for holds in case.holds))
    history: list[tuple[Mapping[str, Any] | None, Sequence[Mapping[str, Any]]]] = []
    for turn in range(1, TURNS + 1):
        request = setup_request(case.description, case.locale, False, history, plugins=plugins, deadline=180)
        try:
            answer = provider.complete(request)
        except ProviderError as failure:
            out.write(f"turn {turn}: the provider failed: {failure.code}: {str(failure)[:_MESSAGE]}\n")
            if failure.code != "ai.bad_answer":
                return
            history.append((None, [{"code": "ai.bad_answer", "path": [], "params": {}}]))
            continue
        tokens = f"{answer.usage.input_tokens} in, {answer.usage.output_tokens} out"
        outcome = check_answer(answer.data, person=person, locale=case.locale, samples=False)
        if isinstance(outcome, Checked):
            out.write(f"turn {turn} ({tokens}): checks: passed, {len(outcome.warnings)} warnings\n")
            out.write(f"summary: {outcome.summary}\n")
            preview = person.templates.describe(
                TemplateDescriptionIn(template=outcome.template, locale=case.locale)
            ).preview
            out.write("".join(f"  {line}\n" for line in _facts(preview)))
            return
        out.write(f"turn {turn} ({tokens}): checks: failed{' (final)' if outcome.final else ''}\n")
        for error in outcome.errors[:10]:
            out.write(f"  {error['code']} at {error['path']} {error['params'] or ''}\n")
        if outcome.final:
            return
        history.append((answer.data, outcome.errors))


def main(
    argv: Sequence[str] | None = None,
    *,
    environ: Mapping[str, str] | None = None,
    factory: Callable[[ProviderSettings], Provider] | None = None,
    out: TextIO | None = None,
    err: TextIO | None = None,
) -> int:
    """Run the case list `argv` names; 2, with one line on `err`, when there's nothing to run it against."""
    argv = sys.argv[1:] if argv is None else argv
    environ = os.environ if environ is None else environ
    printed: TextIO = sys.stdout if out is None else out
    errors: TextIO = sys.stderr if err is None else err
    if list(argv) != ["setup"]:
        errors.write("usage: python -m open_scheduler_ai.smoke setup (the setup descriptions; part C adds bookings)\n")
        return 2
    try:
        settings = read_environment(environ)
    except PluginError as error:
        errors.write(str(error).replace("\n", " ") + "\n")
        return 2
    if (
        settings.provider is None
        or not settings.model
        or (settings.provider != "openai_compatible" and not settings.api_key)
    ):
        errors.write(
            "Set OPEN_SCHEDULER_AI_PROVIDER, OPEN_SCHEDULER_AI_MODEL and OPEN_SCHEDULER_AI_API_KEY (or a compatible "
            "endpoint's OPEN_SCHEDULER_AI_BASE_URL) to run the cases against a provider; see docs/ai.md.\n"
        )
        return 2
    chosen = ProviderSettings(
        kind=settings.provider, model=settings.model, base_url=settings.base_url, key=settings.api_key
    )
    if factory is not None:
        provider = factory(chosen)
    else:
        from .providers import build_provider

        provider = build_provider(chosen, allow_private=settings.private_networks, environ=environ)
    with tempfile.TemporaryDirectory() as folder:
        url = f"sqlite:///{Path(folder) / 'smoke.db'}"
        migrate_url(url)
        scheduler = Scheduler(url, disabled_plugins=(NAME,))
        try:
            printed.write(f"Provider: {chosen.kind}, model {chosen.model}\n")
            for number, case in enumerate(SETUP_CASES, start=1):
                with scheduler.session("smoke", User(id="smoke")) as person:
                    _run_case(case, number, provider, person, scheduler.plugins, printed)
        finally:
            scheduler.db.engine.dispose()
    return 0


def migrate_url(url: str) -> None:
    from sqlalchemy import create_engine

    engine = create_engine(url)
    try:
        migrate(engine, disabled_plugins=(NAME,))
    finally:
        engine.dispose()


if __name__ == "__main__":
    sys.exit(main())
