from datetime import timedelta
from pathlib import Path

from django.conf import settings
from django.core.files import File
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import status
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.practice.journal_views import day_rows, local_date
from apps.songs.models import Song

from . import sync
from .models import CoopState, OutboxEvent, PeerDaySummary, PeerFile, PeerSongProgress


def _status():
    st = CoopState.get()
    return {
        'configured': sync.configured(),
        'running': sync.is_running(),
        'me': st.me,
        'last_sync_at': st.last_sync_at,
        'last_ok_at': st.last_ok_at,
        'last_error': st.last_error,
        'notes': sync.notes(),
        'pending': OutboxEvent.objects.filter(status=OutboxEvent.PENDING).count(),
        'failed': OutboxEvent.objects.filter(status=OutboxEvent.FAILED).count(),
        'relay_used': st.relay_used,
        'relay_max': st.relay_max,
    }


class CoopStatusView(APIView):
    """GET /api/coop/status/ — czy relay skonfigurowany, ostatni sync, kolejka."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response(_status())


class CoopSyncView(APIView):
    """POST /api/coop/sync/ — odpala synchronizację w tle (frontend: start apki, co 5 min, przycisk)."""
    permission_classes = [IsAuthenticated]

    def post(self, request):
        if not sync.configured():
            return Response({**_status(), 'detail': 'Brak COOP_RELAY_URL / COOP_TOKEN w .env.'})
        sync.start_background()
        return Response(_status())


def _coverage(bar_plays: dict, total_bars):
    if not total_bars:
        return None
    return round(len([v for v in bar_plays.values() if v]) / total_bars * 100, 1)


class CoopOverviewView(APIView):
    """GET /api/coop/overview/ — ja vs kolega: minuty z 14 dni i utwory kolegi."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        today = local_date(timezone.now())
        since = today - timedelta(days=13)
        mine = {r['date']: r['minutes'] for r in day_rows(request.user, since, today)}
        local_by_sha = dict(Song.objects.exclude(tab_sha256='').values_list('tab_sha256', 'id'))

        peers = {}
        for d in PeerDaySummary.objects.filter(date__gte=since):
            peers.setdefault(d.peer, {'days': {}, 'songs': []})['days'][d.date.isoformat()] = d.minutes
        for p in PeerSongProgress.objects.select_related('file').order_by('-last_practiced'):
            plays = sum(p.bar_plays.values()) if p.bar_plays else 0
            peers.setdefault(p.peer, {'days': {}, 'songs': []})['songs'].append({
                'id': p.id, 'sha': p.song_sha, 'title': p.title, 'artist': p.artist,
                'local_song_id': local_by_sha.get(p.song_sha),
                'total_bars': p.total_bars, 'coverage': _coverage(p.bar_plays or {}, p.total_bars),
                'bar_plays_total': plays, 'total_seconds': p.total_seconds, 'sessions': p.sessions,
                'best_bpm_percent': p.best_bpm_percent, 'last_practiced': p.last_practiced,
                'file_status': p.file.status if p.file else None,
                'file_error': p.file.error if p.file else '',
            })

        days = [(since + timedelta(days=i)).isoformat() for i in range(14)]
        return Response({
            'today': today.isoformat(),
            'days': days,
            'me': {'name': CoopState.get().me or 'ja', 'minutes': [mine.get(d, 0) for d in days]},
            'peers': [{'name': name, 'minutes': [v['days'].get(d, 0) for d in days], 'songs': v['songs']}
                      for name, v in sorted(peers.items())],
            'status': _status(),
        })


class CoopSongHeatView(APIView):
    """GET /api/coop/songs/{song_id}/heat/ — odtworzenia taktów kolegów na tym utworze (po sha pliku)."""
    permission_classes = [IsAuthenticated]

    def get(self, request, song_id):
        song = get_object_or_404(Song, pk=song_id)
        if not song.tab_sha256:
            return Response({'peers': []})
        return Response({'peers': [
            {'peer': p.peer, 'bar_plays': p.bar_plays, 'total_bars': p.total_bars,
             'last_practiced': p.last_practiced}
            for p in PeerSongProgress.objects.filter(song_sha=song.tab_sha256)
        ]})


class CoopImportSongView(APIView):
    """POST /api/coop/peer-songs/{id}/import/ — tab kolegi do mojej biblioteki (z pobranego pliku)."""
    permission_classes = [IsAuthenticated]

    def post(self, request, pk):
        p = get_object_or_404(PeerSongProgress, pk=pk)
        existing = Song.objects.filter(tab_sha256=p.song_sha).first()
        if existing:
            return Response({'song_id': existing.id, 'existing': True})
        if not p.file or p.file.status != PeerFile.DONE:
            return Response({'detail': 'Plik tabu jeszcze nie doszedł (albo wygasł na relayu).'},
                            status=status.HTTP_409_CONFLICT)
        path = Path(settings.MEDIA_ROOT) / p.file.path
        song = Song(title=p.title or 'Utwór od kolegi', artist=p.artist or '?', uploaded_by=request.user,
                    tab_sha256=p.song_sha)
        with open(path, 'rb') as f:
            song.tab_file.save(Path(p.file.name).name, File(f), save=True)
        return Response({'song_id': song.id, 'existing': False}, status=status.HTTP_201_CREATED)
