"""The page at `/` (part C plan, decision 9): behind Django's login, with Open Scheduler's elements on it."""

from typing import TYPE_CHECKING, cast
from urllib.parse import quote

from django.conf import settings
from django.contrib.auth.decorators import login_required
from django.http import HttpRequest, HttpResponse
from django.shortcuts import render, resolve_url
from django.urls import get_script_prefix

from scheduler_site.site import BUNDLE, PREFIX

if TYPE_CHECKING:
    from django.contrib.auth.models import AbstractUser


@login_required
def index(request: HttpRequest) -> HttpResponse:
    prefix = get_script_prefix().rstrip("/")  # empty, or the path a proxy serves the site under
    login = resolve_url(settings.LOGIN_URL)
    config = {"apiBase": f"{prefix}{PREFIX}", "loginUrl": f"{login}?next={quote(request.get_full_path())}"}
    user = cast("AbstractUser", request.user)  # signed in: `login_required`
    name = user.get_full_name() or user.get_username()
    context = {"config": config, "bundle": f"{prefix}/elements/{BUNDLE}", "name": name}
    return render(request, "index.html", context)
