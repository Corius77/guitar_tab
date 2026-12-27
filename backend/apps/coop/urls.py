from django.urls import path

from .views import (
    CoopChallengeDetailView, CoopDuetRenderView, CoopSongPeerTakesView, CoopChallengesView, CoopCommentDetailView, CoopCommentsView, CoopFeedView,
    CoopImportSongView, CoopOverviewView, CoopSharedTakesView, CoopShareTakeView, CoopSongHeatView,
    CoopNewsSeenView, CoopNewsView, CoopStatusView, CoopSyncView,
)

urlpatterns = [
    path('status/', CoopStatusView.as_view(), name='coop-status'),
    path('sync/', CoopSyncView.as_view(), name='coop-sync'),
    path('news/', CoopNewsView.as_view(), name='coop-news'),
    path('news/seen/', CoopNewsSeenView.as_view(), name='coop-news-seen'),
    path('overview/', CoopOverviewView.as_view(), name='coop-overview'),
    path('songs/<int:song_id>/heat/', CoopSongHeatView.as_view(), name='coop-song-heat'),
    path('peer-songs/<int:pk>/import/', CoopImportSongView.as_view(), name='coop-import-song'),
    path('shared-takes/', CoopSharedTakesView.as_view(), name='coop-shared-takes'),
    path('takes/<int:take_id>/share/', CoopShareTakeView.as_view(), name='coop-share-take'),
    path('feed/', CoopFeedView.as_view(), name='coop-feed'),
    path('comments/', CoopCommentsView.as_view(), name='coop-comments'),
    path('comments/<str:uid>/', CoopCommentDetailView.as_view(), name='coop-comment'),
    path('challenges/', CoopChallengesView.as_view(), name='coop-challenges'),
    path('challenges/<str:uid>/', CoopChallengeDetailView.as_view(), name='coop-challenge'),
    path('songs/<int:song_id>/peer-takes/', CoopSongPeerTakesView.as_view(), name='coop-song-peer-takes'),
    path('duet/', CoopDuetRenderView.as_view(), name='coop-duet'),
]
