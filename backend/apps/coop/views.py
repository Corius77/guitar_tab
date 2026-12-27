from datetime import date as _date, timedelta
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
from apps.practice.models import VideoTake
from apps.practice.serializers import VideoTakeSerializer
from apps.songs.models import Song

from . import actions, sync
from .challenges import check_challenges, fastest_take
from .models import (
    Challenge, CoopNews, CoopState, OutboxEvent, PeerDaySummary, PeerFile, PeerSongProgress, PeerTake, SharedTake, TakeComment,
)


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
        'unseen': CoopNews.objects.filter(seen_at=None).count(),
        'relay_used': st.relay_used,
        'relay_max': st.relay_max,
    }


class CoopStatusView(APIView):
    """GET /api/coop/status/ — czy relay skonfigurowany, ostatni sync, kolejka."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response(_status())


class CoopNewsView(APIView):
    """GET /api/coop/news/ — ostatnie 50 nowości od kolegi (nagrania, komentarze, wyzwania, wyniki)."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response({'news': [
            {'id': n.id, 'kind': n.kind, 'ref': n.ref, 'peer': n.peer, 'data': n.data,
             'created_at': n.created_at, 'seen': n.seen_at is not None}
            for n in CoopNews.objects.all()[:50]], 'status': _status()})


class CoopNewsSeenView(APIView):
    """POST /api/coop/news/seen/ {ids: [...]} — przeczytane; bez ids = wszystkie."""
    permission_classes = [IsAuthenticated]

    def post(self, request):
        ids = request.data.get('ids')
        qs = CoopNews.objects.filter(seen_at=None)
        if ids is not None:
            if not isinstance(ids, list) or not all(isinstance(i, int) for i in ids):
                return Response({'detail': 'ids: lista liczb.'}, status=status.HTTP_400_BAD_REQUEST)
            qs = qs.filter(id__in=ids)
        qs.update(seen_at=timezone.now())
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


# ── Etap 2: take'i, komentarze, wyzwania ─────────────────────────────────────

def _me_name():
    return CoopState.get().me or 'ja'


def _who(name):
    return name or _me_name()


def _peer_url(request, pf):
    if not pf or pf.status != PeerFile.DONE or not pf.path:
        return None
    return request.build_absolute_uri(settings.MEDIA_URL + pf.path)


def _comments(take_uids):
    out = {}
    for c in TakeComment.objects.filter(take_uid__in=take_uids):
        out.setdefault(c.take_uid, []).append({
            'uid': c.uid, 'author': _who(c.author), 'mine': c.author == '', 'text': c.text,
            't': c.t_seconds, 'created_at': c.created_at})
    return out


class CoopSharedTakesView(APIView):
    """GET /api/coop/shared-takes/ — {take_id: uid} moich udostępnionych (do przycisków w dzienniku)."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response({'configured': sync.configured(),
                         'shared': {str(t): u for t, u in SharedTake.objects.values_list('take_id', 'uid')}})


class CoopShareTakeView(APIView):
    """POST /api/coop/takes/{id}/share/ — udostępnij (ponownie: wyślij jeszcze raz). DELETE — cofnij."""
    permission_classes = [IsAuthenticated]

    def post(self, request, take_id):
        take = get_object_or_404(VideoTake, pk=take_id, user=request.user)
        try:
            share = actions.share_take(take)
        except ValueError as e:
            return Response({'detail': str(e)}, status=status.HTTP_400_BAD_REQUEST)
        sync.start_background()
        return Response({'uid': share.uid})

    def delete(self, request, take_id):
        share = get_object_or_404(SharedTake, take_id=take_id, take__user=request.user)
        actions.unshare_take(share)
        sync.start_background()
        return Response(status=status.HTTP_204_NO_CONTENT)


class CoopFeedView(APIView):
    """GET /api/coop/feed/ — moje udostępnione take'i + take'i kolegi, od najnowszego, z komentarzami."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        local_by_sha = {s.tab_sha256: s for s in Song.objects.exclude(tab_sha256='')}
        items = []
        shares = SharedTake.objects.select_related('take', 'take__song').filter(take__user=request.user)
        for sh in shares:
            d = VideoTakeSerializer(sh.take, context={'request': request}).data
            song = sh.take.song
            items.append({
                'uid': sh.uid, 'mine': True, 'author': _me_name(), 'take_id': sh.take_id,
                'title': d.get('title') or '', 'recorded_at': sh.take.created_at,
                'song_title': song.title if song else '', 'song_artist': song.artist if song else '',
                'local_song_id': song.id if song else None,
                'measure_start': d['measure_start'], 'measure_end': d['measure_end'], 'bpm': d['bpm'],
                'loop': d['loop'], 'track_index': d['track_index'], 'tab_timeline': d['tab_timeline'],
                'media_started_at': d['media_started_at'], 'duration_seconds': d['duration_seconds'],
                'video_url': d['video_url'], 'audio_url': d['audio_url'], 'thumbnail_url': d['thumbnail_url'],
                'song_file_url': d['song_file_url'], 'files_state': 'done', 'duet_with': sh.take.duet_with,
            })
        peer_songs = {(p.peer, p.song_sha): p for p in PeerSongProgress.objects.select_related('file')}
        for pt in PeerTake.objects.select_related('video', 'audio', 'thumb'):
            song = local_by_sha.get(pt.song_sha)
            ps = peer_songs.get((pt.peer, pt.song_sha)) if pt.song_sha else None
            states = [pf.status for pf in (pt.video, pt.audio) if pf]
            state = ('expired' if PeerFile.EXPIRED in states else
                     'done' if states and all(s == PeerFile.DONE for s in states) else 'pending')
            items.append({
                'uid': pt.uid, 'mine': False, 'author': pt.peer, 'title': pt.title, 'recorded_at': pt.recorded_at,
                'song_title': pt.song_title, 'song_artist': pt.song_artist, 'song_sha': pt.song_sha,
                'local_song_id': song.id if song else None,
                'measure_start': pt.measure_start, 'measure_end': pt.measure_end, 'bpm': pt.bpm, 'loop': pt.loop,
                'track_index': pt.track_index, 'tab_timeline': pt.tab_timeline,
                'media_started_at': pt.media_started_at, 'duration_seconds': pt.duration_seconds,
                'video_url': _peer_url(request, pt.video), 'audio_url': _peer_url(request, pt.audio),
                'thumbnail_url': _peer_url(request, pt.thumb),
                'song_file_url': request.build_absolute_uri(song.tab_file.url) if song and song.tab_file else None,
                'files_state': state, 'duet_with': pt.duet_with,
                # nie mam tego utworu, ale tab kolegi już doszedł → „Dodaj do biblioteki” przy nagraniu
                'peer_song_id': ps.id if ps and not song and ps.file and ps.file.status == PeerFile.DONE else None,
                'can_duet': bool(song and pt.tab_timeline and pt.audio_started_at is not None
                                 and pt.audio and pt.audio.status == PeerFile.DONE),
            })
        far = timezone.now() - timedelta(days=36500)
        items.sort(key=lambda x: x['recorded_at'] or far, reverse=True)
        comments = _comments([i['uid'] for i in items])
        for i in items:
            i['comments'] = comments.get(i['uid'], [])
        return Response({'takes': items, 'status': _status()})


class CoopCommentsView(APIView):
    """POST /api/coop/comments/ {take_uid, text, t?} — komentarz do take'a (mojego albo kolegi)."""
    permission_classes = [IsAuthenticated]

    def post(self, request):
        take_uid = str(request.data.get('take_uid', ''))
        text = str(request.data.get('text', '')).strip()[:2000]
        if not text or not (SharedTake.objects.filter(uid=take_uid).exists()
                            or PeerTake.objects.filter(uid=take_uid).exists()):
            return Response({'detail': 'Pusty komentarz albo nieznany take.'}, status=status.HTTP_400_BAD_REQUEST)
        t = request.data.get('t')
        try:
            t = round(float(t), 2) if t not in (None, '') else None
        except (TypeError, ValueError):
            t = None
        c = actions.add_comment(take_uid, text, t)
        sync.start_background()
        return Response({'uid': c.uid}, status=status.HTTP_201_CREATED)


class CoopCommentDetailView(APIView):
    permission_classes = [IsAuthenticated]

    def delete(self, request, uid):
        c = get_object_or_404(TakeComment, uid=uid, author='')
        actions.delete_comment(c)
        sync.start_background()
        return Response(status=status.HTTP_204_NO_CONTENT)


def _known_peers() -> set[str]:
    return (set(PeerSongProgress.objects.values_list('peer', flat=True))
            | set(PeerDaySummary.objects.values_list('peer', flat=True))
            | set(PeerTake.objects.values_list('peer', flat=True)))


def _challenge_dict(ch, local_by_sha, peers, user):
    results = {r.player: r for r in ch.results.all()}
    song = local_by_sha.get(ch.song_sha)
    mine = fastest_take(user, ch)
    players = [''] + sorted({p for p in results if p} | ({ch.author} if ch.author else set()) | peers)
    return {
        'uid': ch.uid, 'mine': ch.author == '', 'author': _who(ch.author),
        'song_title': ch.song_title, 'song_artist': ch.song_artist, 'local_song_id': song.id if song else None,
        'measure_start': ch.measure_start, 'measure_end': ch.measure_end, 'target_bpm': ch.target_bpm,
        'due': ch.due, 'overdue': bool(ch.due and ch.due < local_date(timezone.now()) and not ch.closed),
        'note': ch.note, 'closed': ch.closed, 'created_at': ch.created_at,
        'my_best_bpm': mine.bpm if mine else None,
        'results': [{'player': _who(p), 'mine': p == '', 'done': p in results,
                     'bpm': results[p].bpm if p in results else None,
                     'take_uid': results[p].take_uid if p in results else '',
                     'done_at': results[p].done_at if p in results else None} for p in players],
    }


class CoopChallengesView(APIView):
    """GET /api/coop/challenges/ — lista (przy okazji sprawdza moje zaliczenia).
    POST {song_id, measure_start, measure_end, target_bpm, due?, note?} — nowe wyzwanie."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        if check_challenges(request.user):
            sync.start_background()
        local_by_sha = {s.tab_sha256: s for s in Song.objects.exclude(tab_sha256='')}
        peers = _known_peers()
        return Response({'challenges': [_challenge_dict(ch, local_by_sha, peers, request.user)
                                        for ch in Challenge.objects.prefetch_related('results')],
                         'songs': [{'id': s.id, 'title': s.title, 'artist': s.artist}
                                   for s in Song.objects.exclude(tab_sha256='').order_by('title')]})

    def post(self, request):
        d = request.data
        song = get_object_or_404(Song, pk=d.get('song_id'))
        try:
            ms, me_, bpm = int(d['measure_start']), int(d['measure_end']), int(d['target_bpm'])
            due = _date.fromisoformat(d['due']) if d.get('due') else None
        except (KeyError, TypeError, ValueError):
            return Response({'detail': 'Podaj takty, BPM i poprawną datę.'}, status=status.HTTP_400_BAD_REQUEST)
        if ms < 1 or me_ < ms or not 20 <= bpm <= 400:
            return Response({'detail': 'Takty od–do (od ≥ 1) i BPM 20–400.'}, status=status.HTTP_400_BAD_REQUEST)
        if not song.tab_sha256:
            song.save()
        ch = Challenge.objects.create(
            uid=actions.new_uid(), author='', song_sha=song.tab_sha256, song_title=song.title,
            song_artist=song.artist, measure_start=ms, measure_end=me_, target_bpm=bpm, due=due,
            note=str(d.get('note', ''))[:300], created_at=timezone.now())
        actions.publish_challenge(ch)
        check_challenges(request.user)
        sync.start_background()
        return Response({'uid': ch.uid}, status=status.HTTP_201_CREATED)


class CoopChallengeDetailView(APIView):
    """PATCH /api/coop/challenges/{uid}/ {closed} — zamknij/otwórz (tylko moje). DELETE = zamknij."""
    permission_classes = [IsAuthenticated]

    def patch(self, request, uid):
        ch = get_object_or_404(Challenge, uid=uid, author='')
        ch.closed = bool(request.data.get('closed', True))
        ch.save(update_fields=['closed'])
        actions.publish_challenge(ch)
        sync.start_background()
        return Response({'closed': ch.closed})


# ── Etap 3: duet ─────────────────────────────────────────────────────────────

class CoopSongPeerTakesView(APIView):
    """GET /api/coop/songs/{song_id}/peer-takes/ — take'i kolegi na tym utworze z pobranym WAV (do duetu)."""
    permission_classes = [IsAuthenticated]

    def get(self, request, song_id):
        song = get_object_or_404(Song, pk=song_id)
        if not song.tab_sha256:
            return Response({'takes': []})
        out = []
        for pt in PeerTake.objects.select_related('audio').filter(song_sha=song.tab_sha256):
            url = _peer_url(request, pt.audio)
            if not url or not pt.tab_timeline or pt.audio_started_at is None:
                continue
            out.append({'uid': pt.uid, 'peer': pt.peer, 'title': pt.title, 'measure_start': pt.measure_start,
                        'measure_end': pt.measure_end, 'bpm': pt.bpm, 'loop': pt.loop,
                        'recorded_at': pt.recorded_at, 'audio_url': url, 'audio_started_at': pt.audio_started_at,
                        'tab_timeline': pt.tab_timeline})
        return Response({'takes': out})


class CoopDuetRenderView(APIView):
    """POST /api/coop/duet/ {take_id | uid, with_uid} — MP4: dwa take'i obok siebie, dźwięki zmiksowane."""
    permission_classes = [IsAuthenticated]

    def post(self, request):
        from .duet import DuetError, render_duet, side_from_uid, side_from_video_take
        try:
            if request.data.get('take_id'):
                a = side_from_video_take(get_object_or_404(VideoTake, pk=request.data['take_id'], user=request.user))
            else:
                a = side_from_uid(str(request.data.get('uid', '')))
            b = side_from_uid(str(request.data.get('with_uid', '')))
            out = render_duet(a, b)
        except DuetError as e:
            return Response({'detail': str(e)}, status=status.HTTP_400_BAD_REQUEST)
        rel = out.relative_to(Path(settings.MEDIA_ROOT)).as_posix()
        mtime = int(out.stat().st_mtime)
        return Response({'url': request.build_absolute_uri(f'{settings.MEDIA_URL}{rel}?v={mtime}'),
                         'name': f'duet {a.label} + {b.label}.mp4'})
