"""Django's own pages: the admin, and the login and logout of `django.contrib.auth`. Open Scheduler's API isn't here:
the ASGI site sends `/scheduler/` to it before Django sees the request (`site.py`)."""

from django.contrib import admin
from django.urls import include, path

urlpatterns = [
    path("admin/", admin.site.urls),
    path("accounts/", include("django.contrib.auth.urls")),
]
