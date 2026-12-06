#!/usr/bin/env python
"""Django's command-line utility: `uv run manage.py migrate`, `uv run manage.py seed`, `uv run manage.py
createsuperuser`. Serve the site with `uv run serve`: `manage.py runserver` is Django's own server, without Open
Scheduler's API."""

import os
import sys


def main() -> None:
    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "scheduler_site.settings")
    from django.core.management import execute_from_command_line

    execute_from_command_line(sys.argv)


if __name__ == "__main__":
    main()
