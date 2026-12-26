"""Dziennik gry + take'i wideo z pluginu VST3."""
import json
import logging
import re
import tempfile
import threading
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from django.conf import settings
from django.db import close_old_connections
from django.db.models import Max, Q
from django.utils import timezone
from rest_framework import status
from rest_framework.parsers import FormParser, MultiPartParser
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework_simplejwt.authentication import JWTAuthentication

from apps.songs.models import Song

from . import avcalib, capture
from .auth import PluginTokenAuthentication
from .models import (
    CaptureSettings, Exercise, JournalEntry, JournalItem, PracticeSession, TakeAudioTrack, VideoTake,
)
from .serializers import (
    _abs_url,
    ExerciseSerializer,
    JournalEntrySerializer,
    JournalItemSerializer,
    VideoTakeSerializer,
)

log = logging.getLogger(__name__)

# Widoki wołane przez plugin przyjmują token pluginu albo zwykły JWT.
PLUGIN_AUTH = [PluginTokenAuthentication, JWTAuthentication]


def journal_tz():
    return ZoneInfo(settings.JOURNAL_TZ)


def local_date(dt) -> date:
    return timezone.localtime(dt, journal_tz()).date()


def day_bounds(d: date):
    """[start, end) dnia d w strefie dziennika, jako aware datetime."""
    tz = journal_tz()
    start = datetime.combine(d, datetime.min.time(), tzinfo=tz)
    return start, start + timedelta(days=1)


def parse_day(s: str) -> date | None:
    try:
        return date.fromisoformat(s)
    except (TypeError, ValueError):
        return None


def entry_for(user, d: date) -> JournalEntry:
    entry, _ = JournalEntry.objects.get_or_create(user=user, date=d)
    return entry


def not_found():
    return Response({'detail': 'Not found.'}, status=status.HTTP_404_NOT_FOUND)


# ── Nagrywanie ────────────────────────────────────────────────────────────────
# Obraz: przeglądarka (/journal). Dźwięk: wtyczka VST3 w Element. Obie strony
# odpytują capture/state/ i reagują na "aktywny take". Backend skleja, gdy dotrą oba kawałki.

def active_take(user):
    return VideoTake.objects.filter(user=user, status=VideoTake.STATUS_RECORDING).order_by('-created_at').first()


def start_take(user, title: str = '', song=None) -> VideoTake:
    for old in VideoTake.objects.filter(user=user, status=VideoTake.STATUS_RECORDING):
        stop_take(old)
    now = timezone.now()
    plugins = [p['instance'] for p in capture.online_plugins(user.id)]
    return VideoTake.objects.create(
        user=user,
        created_at=now,
        entry=entry_for(user, local_date(now)),
        song=song,
        title=title[:120],
        av_offset_ms=CaptureSettings.for_user(user).default_av_offset_ms,
        expects_audio=capture.is_online(user.id, 'plugin'),
        expected_tracks=plugins,
        expects_video=capture.is_online(user.id, 'browser'),
    )


def stop_take(take: VideoTake):
    if take.status != VideoTake.STATUS_RECORDING:
        return
    take.status = VideoTake.STATUS_PROCESSING
    take.save(update_fields=['status'])
    maybe_process(take)


def waiting_for(take: VideoTake) -> list[str]:
    return take.waiting_for()


def sync_main_track(take: VideoTake) -> bool:
    """Główna ścieżka → take.audio_file (+ czas, sr, długość). True, jeśli się zmieniła.

    Główna = pierwsza oznaczona jako główna, a jak żadna nie jest — pierwsza, która doszła.
    """
    tracks = list(take.tracks.all())
    if not tracks:
        return False
    main = next((t for t in tracks if t.is_main), tracks[0])
    if take.audio_file and take.audio_file.name == main.file.name:
        return False
    take.audio_file.name = main.file.name
    take.audio_started_at = main.started_at
    take.sample_rate = main.sample_rate
    take.duration_seconds = main.duration_seconds or take.duration_seconds
    take.save(update_fields=['audio_file', 'audio_started_at', 'sample_rate', 'duration_seconds'])
    return True


_proc_lock = threading.Lock()
_proc_busy: set[int] = set()
_proc_again: set[int] = set()


def maybe_process(take: VideoTake, force: bool = False):
    """Skleja, gdy są już wszystkie oczekiwane kawałki (force = to, co jest)."""
    if take.status == VideoTake.STATUS_RECORDING:
        return
    if not force and waiting_for(take):
        if take.status != VideoTake.STATUS_PROCESSING:
            take.status = VideoTake.STATUS_PROCESSING
            take.save(update_fields=['status'])
        return
    if not take.audio_file and not take.video_raw:
        take.status = VideoTake.STATUS_FAILED
        take.error = 'Brak obrazu i dźwięku (ani przeglądarka, ani wtyczka nic nie przysłały).'
        take.save(update_fields=['status', 'error'])
        return
    take.status = VideoTake.STATUS_PROCESSING
    take.save(update_fields=['status'])
    with _proc_lock:
        if take.id in _proc_busy:
            _proc_again.add(take.id)   # kawałek doszedł w trakcie — skleimy jeszcze raz
            return
        _proc_busy.add(take.id)
    threading.Thread(target=_process_take, args=(take.id,), daemon=True).start()


def _process_take(take_id: int):
    close_old_connections()
    try:
        while True:
            take = VideoTake.objects.get(pk=take_id)
            try:
                if take.video_raw:
                    capture.mux(take)
                else:
                    take.duration_seconds = capture.probe_duration(take.audio_file.path) or take.duration_seconds
                take.status = VideoTake.STATUS_READY
                notes = []
                if not take.audio_file:
                    notes.append('Bez dźwięku z wtyczki.')
                if not take.video_raw:
                    notes.append('Bez obrazu (kamera w przeglądarce nie nagrywała).')
                take.error = ' '.join(notes)
                take.save()
            except Exception as e:  # noqa: BLE001 — każdy błąd ląduje w take.error
                log.exception('take %s: sklejanie nieudane', take_id)
                VideoTake.objects.filter(pk=take_id).update(status=VideoTake.STATUS_FAILED, error=str(e)[:2000])
            with _proc_lock:
                if take_id in _proc_again:
                    _proc_again.discard(take_id)
                    continue
                _proc_busy.discard(take_id)
                break
    except VideoTake.DoesNotExist:
        with _proc_lock:
            _proc_busy.discard(take_id)
            _proc_again.discard(take_id)
    finally:
        close_old_connections()


def _take_data(request, take):
    return VideoTakeSerializer(take, context={'request': request}).data


def _num(request, key, cast=float):
    try:
        return cast(request.data.get(key))
    except (TypeError, ValueError):
        return None


class CaptureStateView(APIView):
    """GET /api/practice/capture/state/?client=plugin|browser — kto nagrywa i co.

    Wołane co ~250 ms przez wtyczkę i co ~0.5 s przez stronę dziennika (z kamerą
    włączoną) — to jednocześnie heartbeat "jestem online".
    """
    authentication_classes = PLUGIN_AUTH
    permission_classes = [IsAuthenticated]

    def get(self, request):
        user = request.user
        client = request.query_params.get('client')
        if client in ('plugin', 'browser'):
            capture.heartbeat(user.id, client)
        if client == 'plugin':
            qp = request.query_params
            capture.plugin_heartbeat(user.id, qp.get('instance', ''), qp.get('label', '')[:40],
                                     qp.get('main', '1') not in ('0', 'false'))
        take = active_take(user)
        return Response({
            'active_take': {
                'id': take.id, 'title': take.title,
                'created_at': take.created_at,
            } if take else None,
            'plugin_online': capture.is_online(user.id, 'plugin'),
            'browser_online': capture.is_online(user.id, 'browser'),
            'plugins': capture.online_plugins(user.id),
            'ffmpeg': bool(capture.ffmpeg_bin()),
        })


class CaptureToggleView(APIView):
    """POST /api/practice/capture/toggle/ — REC/STOP (footswitch we wtyczce albo przycisk)."""
    authentication_classes = PLUGIN_AUTH
    permission_classes = [IsAuthenticated]

    def post(self, request):
        take = active_take(request.user)
        if take:
            stop_take(take)
            take.refresh_from_db()
            return Response({'recording': False, 'take': _take_data(request, take)})
        take = start_take(request.user, str(request.data.get('title', '')))
        return Response({'recording': True, 'take': _take_data(request, take)}, status=status.HTTP_201_CREATED)


class CaptureSettingsView(APIView):
    """GET/PUT /api/practice/capture/settings/ — domyślne przesunięcie A/V."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        s = CaptureSettings.for_user(request.user)
        return Response({'default_av_offset_ms': s.default_av_offset_ms})

    def put(self, request):
        s = CaptureSettings.for_user(request.user)
        try:
            s.default_av_offset_ms = int(request.data.get('default_av_offset_ms', 0))
        except (TypeError, ValueError):
            return Response({'detail': 'Liczba ms.'}, status=status.HTTP_400_BAD_REQUEST)
        s.save()
        return Response({'default_av_offset_ms': s.default_av_offset_ms})


class CaptureCalibrateView(APIView):
    """POST /api/practice/capture/calibrate/ — kalibracja A/V z błysków ekranu.

    Multipart: video (nagranie ekranu kamerą), video_started_at (epoch ms), flashes (JSON
    [[on_ms, off_ms], ...], zegar przeglądarki). Wynik ląduje w domyślnym przesunięciu.
    """
    permission_classes = [IsAuthenticated]
    parser_classes = [MultiPartParser, FormParser]

    def post(self, request):
        video = request.FILES.get('video')
        started = _num(request, 'video_started_at')
        try:
            flashes = [(float(a), float(b)) for a, b in json.loads(request.data.get('flashes', '[]'))]
        except (TypeError, ValueError):
            flashes = []
        if video is None or started is None or not flashes:
            return Response({'detail': 'Potrzebne: video, video_started_at, flashes.'},
                            status=status.HTTP_400_BAD_REQUEST)
        suffix = '.mp4' if 'mp4' in (video.content_type or '') else '.webm'
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / f'calib{suffix}'
            with open(path, 'wb') as fh:
                for chunk in video.chunks():
                    fh.write(chunk)
            try:
                result = avcalib.measure(path, started, flashes)
            except avcalib.CalibFailed as e:
                return Response({'detail': str(e)}, status=status.HTTP_422_UNPROCESSABLE_ENTITY)
        s = CaptureSettings.for_user(request.user)
        s.default_av_offset_ms = result['offset_ms']
        s.save(update_fields=['default_av_offset_ms'])
        return Response(result)


class TakeListView(APIView):
    """GET /api/practice/takes/[?q=] — ostatnie take'i (z q: każde słowo w tytule take'a,
    tytule albo wykonawcy utworu; 100 zamiast 50). POST — start nagrania (title)."""
    authentication_classes = PLUGIN_AUTH
    permission_classes = [IsAuthenticated]

    def get(self, request):
        takes = VideoTake.objects.filter(user=request.user).select_related('song')
        words = request.query_params.get('q', '').split()
        for w in words:
            takes = takes.filter(Q(title__icontains=w) | Q(song__title__icontains=w) | Q(song__artist__icontains=w))
        takes = takes[:100 if words else 50]
        return Response(VideoTakeSerializer(takes, many=True, context={'request': request}).data)

    def post(self, request):
        song = None
        song_id = request.data.get('song')
        if song_id not in (None, ''):
            song = Song.objects.filter(pk=song_id).first()
            if not song:
                return Response({'detail': 'Nie ma takiego utworu.'}, status=status.HTTP_400_BAD_REQUEST)
        take = start_take(request.user, str(request.data.get('title', '')), song=song)
        return Response(_take_data(request, take), status=status.HTTP_201_CREATED)


class TakeStopView(APIView):
    """POST /api/practice/takes/{pk}/stop/."""
    authentication_classes = PLUGIN_AUTH
    permission_classes = [IsAuthenticated]

    def post(self, request, pk):
        take = VideoTake.objects.filter(pk=pk, user=request.user).first()
        if not take:
            return not_found()
        stop_take(take)
        take.refresh_from_db()
        return Response(_take_data(request, take))


class TakeAudioView(APIView):
    """POST /api/practice/takes/{pk}/audio/ — wtyczka: WAV (audio, audio_started_at, sample_rate,
    duration_seconds, instance, label, main). Każda instancja dosyła swoją ścieżkę."""
    authentication_classes = PLUGIN_AUTH
    permission_classes = [IsAuthenticated]
    parser_classes = [MultiPartParser, FormParser]

    def post(self, request, pk):
        take = VideoTake.objects.filter(pk=pk, user=request.user).first()
        if not take:
            return not_found()
        audio = request.FILES.get('audio')
        if audio is None:
            return Response({'detail': 'Brak pliku audio.'}, status=status.HTTP_400_BAD_REQUEST)
        instance = str(request.data.get('instance', ''))[:64]
        label = str(request.data.get('label', ''))[:40].strip()
        main = str(request.data.get('main', '1')).lower() not in ('0', 'false')
        if take.tracks.filter(instance=instance).exists():
            return Response({'detail': 'Ta instancja wtyczki już dosłała dźwięk.'},
                            status=status.HTTP_400_BAD_REQUEST)
        tag = re.sub(r'[^A-Za-z0-9_-]+', '_', label)[:20] or (instance[:8] or 'main')
        track = TakeAudioTrack(take=take, instance=instance, label=label, is_main=main,
                               started_at=_num(request, 'audio_started_at'),
                               sample_rate=_num(request, 'sample_rate', int),
                               duration_seconds=_num(request, 'duration_seconds'))
        track.file.save(f'take_{take.id}_{tag}.wav', audio, save=False)
        track.save()
        VideoTake.objects.filter(pk=take.pk).update(expects_audio=True)
        take.refresh_from_db()
        changed = sync_main_track(take)
        take.refresh_from_db()
        # Główna doszła po sklejeniu (np. „Złóż bez dźwięku”) — sklej jeszcze raz z nią
        if changed and take.status in (VideoTake.STATUS_READY, VideoTake.STATUS_FAILED):
            maybe_process(take, force=True)
        else:
            maybe_process(take)
        return Response(_take_data(request, take))


class TakeRenderView(APIView):
    """POST /api/practice/takes/{pk}/render/ — eksport MP4: obraz + ścieżka wtyczki + dźwięk tabu.

    Multipart: track ('' = główna, 'none' = bez wtyczki, albo id TakeAudioTrack), plugin_gain,
    tab_gain (0–2), tab_audio (WAV wyrenderowany w przeglądarce, od t=0 klipu; opcjonalny).
    """
    permission_classes = [IsAuthenticated]
    parser_classes = [MultiPartParser, FormParser]

    def post(self, request, pk):
        take = VideoTake.objects.filter(pk=pk, user=request.user).first()
        if not take:
            return not_found()
        if take.status != VideoTake.STATUS_READY or not take.video_file:
            return Response({'detail': 'Take jeszcze nie jest sklejony.'}, status=status.HTTP_400_BAD_REQUEST)

        def gain(key):
            v = _num(request, key)
            return 1.0 if v is None else max(0.0, min(2.0, v))

        sel = str(request.data.get('track', ''))
        plugin = None
        if sel != 'none':
            track = take.tracks.filter(pk=int(sel)).first() if sel.isdigit() else None
            if track:
                plugin = (track.file.path, track.started_at)
            elif take.audio_file:
                plugin = (take.audio_file.path, take.audio_started_at)
        tab = request.FILES.get('tab_audio')
        if plugin is None and tab is None:
            return Response({'detail': 'Wybierz ścieżkę wtyczki albo tab.'}, status=status.HTTP_400_BAD_REQUEST)

        with tempfile.TemporaryDirectory() as tmp:
            tab_path = None
            if tab is not None:
                tab_path = Path(tmp) / 'tab.wav'
                with open(tab_path, 'wb') as fh:
                    for chunk in tab.chunks():
                        fh.write(chunk)
            try:
                capture.render_with_tab(take, plugin, tab_path, gain('plugin_gain'), gain('tab_gain'))
            except Exception as e:  # noqa: BLE001
                log.exception('take %s: eksport nieudany', take.id)
                return Response({'detail': str(e)[:500]}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)
        return Response(_take_data(request, take))


class TakeTrackVideoView(APIView):
    """POST /api/practice/takes/{pk}/tracks/{track_id}/video/ — MP4 z obrazem i tą ścieżką.

    Główna = zwykłe video_url. Inne skleja na żądanie (obraz kopiowany, kilka sekund) i trzyma.
    """
    permission_classes = [IsAuthenticated]

    def post(self, request, pk, track_id):
        take = VideoTake.objects.filter(pk=pk, user=request.user).first()
        track = take and take.tracks.filter(pk=track_id).first()
        if not track:
            return not_found()
        if take.status != VideoTake.STATUS_READY or not take.video_file:
            return Response({'detail': 'Take jeszcze nie jest sklejony.'}, status=status.HTTP_400_BAD_REQUEST)
        if take.audio_file and track.file.name == take.audio_file.name:
            return Response({'url': _abs_url(request, take.video_file)})
        if not track.variant_file:
            try:
                capture.mux_track_variant(take, track)
            except Exception as e:  # noqa: BLE001
                log.exception('take %s: wersja ze ścieżką %s nieudana', take.id, track.id)
                return Response({'detail': str(e)[:500]}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)
        return Response({'url': _abs_url(request, track.variant_file)})


class TakeVideoView(APIView):
    """POST /api/practice/takes/{pk}/video/ — przeglądarka: obraz (video, video_started_at)."""
    permission_classes = [IsAuthenticated]
    parser_classes = [MultiPartParser, FormParser]

    def post(self, request, pk):
        take = VideoTake.objects.filter(pk=pk, user=request.user).first()
        if not take:
            return not_found()
        video = request.FILES.get('video')
        if video is None:
            return Response({'detail': 'Brak pliku wideo.'}, status=status.HTTP_400_BAD_REQUEST)
        if take.video_raw:
            return Response({'detail': 'Ten take ma już obraz.'}, status=status.HTTP_400_BAD_REQUEST)
        ext = 'mp4' if 'mp4' in (video.content_type or '') else 'webm'
        take.video_raw.save(f'take_{take.id}_raw.{ext}', video, save=False)
        take.video_started_at = _num(request, 'video_started_at')
        take.expects_video = True
        take.save(update_fields=['video_raw', 'video_started_at', 'expects_video'])
        take.refresh_from_db()
        maybe_process(take)
        return Response(_take_data(request, take))


class TakeProcessView(APIView):
    """POST /api/practice/takes/{pk}/process/ — sklej z tym, co jest (nie czekaj na brakujący kawałek)."""
    permission_classes = [IsAuthenticated]

    def post(self, request, pk):
        take = VideoTake.objects.filter(pk=pk, user=request.user).first()
        if not take:
            return not_found()
        if take.status == VideoTake.STATUS_RECORDING:
            return Response({'detail': 'Najpierw zatrzymaj nagranie.'}, status=status.HTTP_400_BAD_REQUEST)
        maybe_process(take, force=True)
        take.refresh_from_db()
        return Response(_take_data(request, take))


class TakeDetailView(APIView):
    """GET/PATCH/DELETE /api/practice/takes/{pk}/. Zmiana av_offset_ms → ponowne sklejenie."""
    authentication_classes = PLUGIN_AUTH
    permission_classes = [IsAuthenticated]

    def get(self, request, pk):
        take = VideoTake.objects.filter(pk=pk, user=request.user).first()
        if not take:
            return not_found()
        return Response(_take_data(request, take))

    def patch(self, request, pk):
        take = VideoTake.objects.filter(pk=pk, user=request.user).first()
        if not take:
            return not_found()
        old_offset = take.av_offset_ms
        ser = VideoTakeSerializer(take, data=request.data, partial=True, context={'request': request})
        ser.is_valid(raise_exception=True)
        take = ser.save()
        if (take.av_offset_ms != old_offset and take.video_raw and take.audio_file
                and take.status in (VideoTake.STATUS_READY, VideoTake.STATUS_FAILED)):
            maybe_process(take, force=True)
        elif ('tab_timeline' in request.data and take.video_raw and not waiting_for(take)
              and take.status != VideoTake.STATUS_RECORDING
              and abs(capture.play_start_trim(take) * 1000 - take.trim_start_ms) > 1):
            # Przebieg taba doszedł po sklejeniu (albo w trakcie) — przytnij od nowa
            maybe_process(take, force=True)
        return Response(_take_data(request, take))

    def delete(self, request, pk):
        take = VideoTake.objects.filter(pk=pk, user=request.user).first()
        if not take:
            return not_found()
        for tr in take.tracks.all():
            for f in (tr.file, tr.variant_file):
                if f:
                    f.delete(save=False)
        for f in (take.audio_file, take.video_raw, take.video_file, take.thumbnail, take.render_file):
            if f and f.storage.exists(f.name):   # audio_file = plik głównej ścieżki (już skasowany)
                f.delete(save=False)
        take.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


# ── Dziennik ──────────────────────────────────────────────────────────────────

def _day_minutes(entry, items_minutes, session_seconds, take_seconds) -> int:
    if entry and entry.minutes_override is not None:
        return entry.minutes_override
    # Pozycje i sesje/take'i często opisują ten sam czas — bierzemy większe, nie sumę.
    return max(items_minutes, round((session_seconds + take_seconds) / 60))


def day_rows(user, d_from: date, d_to: date) -> list[dict]:
    """Podsumowanie dni (od najnowszego): wpis, take'i, sesje z tabów, minuty. Używa też coop."""
    start, _ = day_bounds(d_from)
    _, end = day_bounds(d_to)
    days: dict[date, dict] = {}

    def day(d):
        return days.setdefault(d, {
            'date': d.isoformat(), 'title': '', 'mood': None, 'tags': '',
            'items': 0, 'items_minutes': 0, 'takes': 0, 'take_seconds': 0.0,
            'sessions': 0, 'session_seconds': 0, 'has_notes': False, '_entry': None,
        })

    entries = JournalEntry.objects.filter(user=user, date__gte=d_from, date__lte=d_to).prefetch_related('items')
    for e in entries:
        row = day(e.date)
        row.update(title=e.title, mood=e.mood, tags=e.tags, has_notes=bool(e.notes.strip()), _entry=e)
        row['items'] = len(e.items.all())
        row['items_minutes'] = sum(i.minutes or 0 for i in e.items.all())

    for t in VideoTake.objects.filter(user=user, created_at__gte=start, created_at__lt=end):
        row = day(local_date(t.created_at))
        row['takes'] += 1
        row['take_seconds'] += t.duration_seconds or 0

    for s in PracticeSession.objects.filter(user=user, started_at__gte=start, started_at__lt=end,
                                            ended_at__isnull=False):
        row = day(local_date(s.started_at))
        row['sessions'] += 1
        row['session_seconds'] += s.duration_seconds or 0

    out = []
    for d in sorted(days, reverse=True):
        row = days[d]
        entry = row.pop('_entry')
        row['minutes'] = _day_minutes(entry, row['items_minutes'], row['session_seconds'], row['take_seconds'])
        if row['items'] or row['takes'] or row['sessions'] or row['has_notes'] or row['title'] or row['minutes']:
            out.append(row)
    return out


class JournalListView(APIView):
    """GET /api/practice/journal/?from=YYYY-MM-DD&to=YYYY-MM-DD — podsumowanie dni.

    Dzień pojawia się, jeśli ma wpis, take albo sesję z tabów. Domyślnie ostatnie 90 dni.
    """
    permission_classes = [IsAuthenticated]

    def get(self, request):
        today = local_date(timezone.now())
        d_to = parse_day(request.query_params.get('to')) or today
        d_from = parse_day(request.query_params.get('from')) or (d_to - timedelta(days=89))
        out = day_rows(request.user, d_from, d_to)

        # Seria: kolejne dni wstecz od dziś (albo od wczoraj, jeśli dziś jeszcze nic)
        active = {parse_day(r['date']) for r in out}
        streak = 0
        check = today if today in active else today - timedelta(days=1)
        while check in active:
            streak += 1
            check -= timedelta(days=1)

        return Response({'from': d_from.isoformat(), 'to': d_to.isoformat(),
                         'today': today.isoformat(), 'streak_days': streak, 'days': out})


class JournalDayView(APIView):
    """GET/PUT /api/practice/journal/{date}/ — pełny dzień: wpis, pozycje, take'i, sesje z tabów."""
    permission_classes = [IsAuthenticated]

    def get(self, request, day):
        d = parse_day(day)
        if not d:
            return not_found()
        user = request.user
        entry = JournalEntry.objects.filter(user=user, date=d).first()
        start, end = day_bounds(d)

        takes = VideoTake.objects.filter(user=user, created_at__gte=start, created_at__lt=end).select_related('song')
        sessions = (PracticeSession.objects
                    .filter(user=user, started_at__gte=start, started_at__lt=end, ended_at__isnull=False)
                    .select_related('song').order_by('started_at'))
        items = entry.items.select_related('exercise', 'song') if entry else JournalItem.objects.none()

        ctx = {'request': request}
        entry_data = JournalEntrySerializer(entry).data if entry else {
            'date': d.isoformat(), 'title': '', 'notes': '', 'mood': None, 'energy': None,
            'tags': '', 'minutes_override': None, 'updated_at': None,
        }
        session_seconds = sum(s.duration_seconds or 0 for s in sessions)
        take_seconds = sum(t.duration_seconds or 0 for t in takes)
        items_minutes = sum(i.minutes or 0 for i in items)
        return Response({
            'entry': entry_data,
            'minutes': _day_minutes(entry, items_minutes, session_seconds, take_seconds),
            'items': JournalItemSerializer(items, many=True, context=ctx).data,
            'takes': VideoTakeSerializer(takes, many=True, context=ctx).data,
            'sessions': [
                {
                    'id': s.id, 'song': s.song_id, 'song_title': s.song.title,
                    'song_artist': s.song.artist, 'started_at': s.started_at,
                    'duration_seconds': s.duration_seconds, 'bpm_percent': s.bpm_percent,
                }
                for s in sessions
            ],
        })

    def put(self, request, day):
        d = parse_day(day)
        if not d:
            return not_found()
        entry = entry_for(request.user, d)
        ser = JournalEntrySerializer(entry, data=request.data, partial=True)
        ser.is_valid(raise_exception=True)
        ser.save()
        return Response(ser.data)


def _resolve_exercise(user, data):
    """Pozwala dodać pozycję po samej nazwie ćwiczenia — tworzy je w locie."""
    name = str(data.get('exercise_name') or '').strip()
    if name and not data.get('exercise'):
        ex, _ = Exercise.objects.get_or_create(
            user=user, name=name[:100],
            defaults={'category': data.get('exercise_category') or 'technika'},
        )
        if ex.archived:
            ex.archived = False
            ex.save(update_fields=['archived'])
        data['exercise'] = ex.id
    return data


class JournalItemListView(APIView):
    """POST /api/practice/journal/{date}/items/ — dodaj pozycję (exercise | exercise_name | song)."""
    permission_classes = [IsAuthenticated]

    def post(self, request, day):
        d = parse_day(day)
        if not d:
            return not_found()
        data = _resolve_exercise(request.user, request.data.copy())
        entry = entry_for(request.user, d)
        if 'position' not in data:
            data['position'] = (entry.items.aggregate(m=Max('position'))['m'] or 0) + 1
        ser = JournalItemSerializer(data=data, context={'request': request})
        ser.is_valid(raise_exception=True)
        ser.save(entry=entry)
        return Response(ser.data, status=status.HTTP_201_CREATED)


class JournalItemDetailView(APIView):
    """PATCH/DELETE /api/practice/journal-items/{pk}/."""
    permission_classes = [IsAuthenticated]

    def _get(self, request, pk):
        return JournalItem.objects.filter(pk=pk, entry__user=request.user).first()

    def patch(self, request, pk):
        item = self._get(request, pk)
        if not item:
            return not_found()
        data = _resolve_exercise(request.user, request.data.copy())
        ser = JournalItemSerializer(item, data=data, partial=True, context={'request': request})
        ser.is_valid(raise_exception=True)
        ser.save()
        return Response(ser.data)

    def delete(self, request, pk):
        item = self._get(request, pk)
        if not item:
            return not_found()
        item.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


# ── Ćwiczenia ─────────────────────────────────────────────────────────────────

class ExerciseListView(APIView):
    """GET/POST /api/practice/exercises/ — katalog ćwiczeń (?all=1 z archiwalnymi)."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        qs = Exercise.objects.filter(user=request.user)
        if request.query_params.get('all') != '1':
            qs = qs.filter(archived=False)
        qs = qs.annotate(last_used=Max('items__entry__date'))
        data = ExerciseSerializer(qs, many=True).data
        for row, ex in zip(data, qs):
            row['last_used'] = ex.last_used
        return Response(data)

    def post(self, request):
        ser = ExerciseSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        if Exercise.objects.filter(user=request.user, name=ser.validated_data['name']).exists():
            return Response({'detail': 'Takie ćwiczenie już jest.'}, status=status.HTTP_400_BAD_REQUEST)
        ser.save(user=request.user)
        return Response(ser.data, status=status.HTTP_201_CREATED)


class ExerciseDetailView(APIView):
    """PATCH/DELETE /api/practice/exercises/{pk}/."""
    permission_classes = [IsAuthenticated]

    def patch(self, request, pk):
        ex = Exercise.objects.filter(pk=pk, user=request.user).first()
        if not ex:
            return not_found()
        ser = ExerciseSerializer(ex, data=request.data, partial=True)
        ser.is_valid(raise_exception=True)
        ser.save()
        return Response(ser.data)

    def delete(self, request, pk):
        ex = Exercise.objects.filter(pk=pk, user=request.user).first()
        if not ex:
            return not_found()
        ex.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class ExerciseProgressView(APIView):
    """GET /api/practice/exercises/{pk}/progress/ — tempo i minuty w czasie."""
    permission_classes = [IsAuthenticated]

    def get(self, request, pk):
        ex = Exercise.objects.filter(pk=pk, user=request.user).first()
        if not ex:
            return not_found()
        points: dict[date, dict] = {}
        for it in JournalItem.objects.filter(exercise=ex).filter(Q(bpm__isnull=False) | Q(minutes__isnull=False)) \
                .select_related('entry').order_by('entry__date'):
            p = points.setdefault(it.entry.date, {'date': it.entry.date.isoformat(), 'bpm': None, 'minutes': 0})
            if it.bpm is not None:
                p['bpm'] = max(p['bpm'] or 0, it.bpm)
            p['minutes'] += it.minutes or 0
        rows = list(points.values())
        bpms = [r['bpm'] for r in rows if r['bpm']]
        return Response({
            'exercise': ExerciseSerializer(ex).data,
            'points': rows,
            'best_bpm': max(bpms) if bpms else None,
            'total_minutes': sum(r['minutes'] for r in rows),
        })
