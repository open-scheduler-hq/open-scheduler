"""`uv run manage.py seed` (part C plan, decision 8): two users to try the example with, Alice (a superuser, so the
tenant's owner) and Bob, and a workspace of three meeting rooms from `rooms.json`. Run again, it changes nothing."""

import json
import secrets
from argparse import ArgumentParser
from pathlib import Path
from typing import Any

from django.contrib.auth.models import User as DjangoUser
from django.core.management.base import BaseCommand, CommandError
from open_scheduler.hooks import User
from open_scheduler.schemas import TemplateApplyIn
from open_scheduler.service import Scheduler
from sqlalchemy.exc import OperationalError

from scheduler_site import database_url
from scheduler_site.hooks import TENANT_ID

ROOMS = Path(__file__).resolve().parents[2] / "rooms.json"
PEOPLE = (("alice", "Alice", "Admin", True), ("bob", "Bob", "Member", False))


class Command(BaseCommand):
    help = "Make Alice (a superuser) and Bob, and a workspace of meeting rooms, unless they exist."

    def add_arguments(self, parser: ArgumentParser) -> None:
        parser.add_argument(
            "--password", help="both users' password, to try the example out (default: a random one each, printed once)"
        )

    def handle(self, *args: Any, **options: Any) -> None:
        password: str | None = options["password"]
        for username, first_name, last_name, superuser in PEOPLE:
            if DjangoUser.objects.filter(username=username).exists():
                self.stdout.write(f"{username} exists already: unchanged")
                continue
            secret = password or secrets.token_urlsafe(12)
            make = DjangoUser.objects.create_superuser if superuser else DjangoUser.objects.create_user
            make(username, None, secret, first_name=first_name, last_name=last_name)
            role = "superuser" if superuser else "user"
            self.stdout.write(f"made the {role} {username}" + ("" if password else f" with the password {secret}"))
        # No hooks: every operation is allowed, as for a script of the host's own. Alice is who did it.
        scheduler = Scheduler(database_url())
        try:
            with scheduler.session(tenant_id=TENANT_ID, user=User(id="alice", display_name="Alice Admin")) as s:
                if s.workspaces.list(limit=1).items:
                    self.stdout.write("a workspace exists already: unchanged")
                    return
                made = s.templates.apply(TemplateApplyIn(template=json.loads(ROOMS.read_text("utf-8"))))
                self.stdout.write(f'made the workspace "{made.workspace.name}"')
        except OperationalError as error:
            raise CommandError(
                f"Open Scheduler's tables aren't there ({error.orig}): run `uv run open-scheduler db upgrade --url "
                f"{database_url()}` first"
            ) from error
        finally:
            scheduler.db.engine.dispose()
