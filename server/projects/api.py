"""Projects API (P45A): CRUD, scoped to the owner."""
from django.urls import path
from drf_spectacular.utils import extend_schema
from rest_framework import serializers, viewsets
from rest_framework.routers import SimpleRouter

from .models import Project


class ProjectSerializer(serializers.ModelSerializer):
    class Meta:
        model = Project
        fields = ["id", "name", "job", "created_at", "updated_at"]
        read_only_fields = ["id", "created_at", "updated_at"]

    def validate_job(self, value):
        if not isinstance(value, dict):
            raise serializers.ValidationError("the job must be a JSON object")
        return value


@extend_schema(tags=["projects"])
class ProjectViewSet(viewsets.ModelViewSet):
    serializer_class = ProjectSerializer
    # The real filtering happens in get_queryset; the bare queryset here is what lets the schema type the {id} parameter
    # as a uuid instead of an untyped string.
    queryset = Project.objects.all()

    def get_queryset(self):
        # Owner scoping: another user's project is a 404 on every verb, never a 403 that confirms it exists.
        return Project.objects.filter(owner=self.request.user)

    def perform_create(self, serializer):
        serializer.save(owner=self.request.user)


router = SimpleRouter()
router.register("projects", ProjectViewSet, basename="project")
urlpatterns = router.urls
