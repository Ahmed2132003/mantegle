"""URL map of the server: token auth, projects, assets, and the generated OpenAPI schema."""
from django.contrib import admin
from django.urls import include, path
from drf_spectacular.views import SpectacularAPIView, SpectacularSwaggerView

from health import HealthView, ReadyView

urlpatterns = [
    path("admin/", admin.site.urls),
    path("api/auth/", include("accounts.api")),
    # Before projects.api: its router's detail route would otherwise swallow projects/import/ as a project id.
    path("api/", include("sync")),
    path("api/", include("projects.api")),
    path("api/", include("assets.api")),
    path("api/", include("jobs.api")),
    path("api/", include("catalog")),
    path("api/", include("preview")),
    path("api/health/", HealthView.as_view(), name="health"),
    path("api/ready/", ReadyView.as_view(), name="ready"),
    path("api/schema/", SpectacularAPIView.as_view(), name="schema"),
    path("api/docs/", SpectacularSwaggerView.as_view(url_name="schema"), name="docs"),
]
