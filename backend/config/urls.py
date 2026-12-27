from django.contrib import admin
from django.urls import path, include
from django.conf import settings
from django.conf.urls.static import static

from .media import media

urlpatterns = [
    path('admin/', admin.site.urls),
    path('api/auth/', include('apps.accounts.urls')),
    path('api/', include('apps.songs.urls')),
    path('api/practice/', include('apps.practice.urls')),
    path('api/coop/', include('apps.coop.urls')),
] + static(settings.MEDIA_URL, view=media, document_root=settings.MEDIA_ROOT)
