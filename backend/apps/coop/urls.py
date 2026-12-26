from django.urls import path

from .views import CoopImportSongView, CoopOverviewView, CoopSongHeatView, CoopStatusView, CoopSyncView

urlpatterns = [
    path('status/', CoopStatusView.as_view(), name='coop-status'),
    path('sync/', CoopSyncView.as_view(), name='coop-sync'),
    path('overview/', CoopOverviewView.as_view(), name='coop-overview'),
    path('songs/<int:song_id>/heat/', CoopSongHeatView.as_view(), name='coop-song-heat'),
    path('peer-songs/<int:pk>/import/', CoopImportSongView.as_view(), name='coop-import-song'),
]
