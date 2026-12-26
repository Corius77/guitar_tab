"""Co wysyłamy koledze: migawki postępów liczone z moich danych (nic nie trzeba wpinać w widoki).
Sync liczy je za każdym razem, a zdarzenie idzie tylko, gdy skrót treści się zmienił."""
from collections import defaultdict
from datetime import timedelta

from django.conf import settings
from django.contrib.auth import get_user_model
from django.utils import timezone

from apps.practice.journal_views import day_rows, local_date
from apps.practice.models import LoopEvent, PracticeSession

DAYS_BACK = 14


def coop_user():
    """Instancja jest jednoosobowa: COOP_USER, inaczej user wtyczki, inaczej pierwszy superuser."""
    User = get_user_model()
    name = getattr(settings, 'COOP_USER', '') or getattr(settings, 'PLUGIN_USER', '')
    if name:
        u = User.objects.filter(username=name).first()
        if u:
            return u
    return User.objects.filter(is_superuser=True).order_by('id').first() or User.objects.order_by('id').first()


def day_summaries(user) -> list[dict]:
    today = local_date(timezone.now())
    rows = day_rows(user, today - timedelta(days=DAYS_BACK - 1), today)
    return [{'date': r['date'], 'minutes': r['minutes'], 'sessions': r['sessions'], 'takes': r['takes']}
            for r in rows if r['minutes'] or r['sessions'] or r['takes']]


def song_progress(user) -> list[dict]:
    """Na utwór: odtworzenia taktów (suma loop_count jak w SongStatsView), czas, sesje."""
    sessions = PracticeSession.objects.filter(user=user, ended_at__isnull=False).select_related('song')
    per_song = {}
    for s in sessions:
        song = s.song
        if not song.tab_sha256:
            continue
        p = per_song.setdefault(song.id, {
            'sha': song.tab_sha256, 'title': song.title, 'artist': song.artist,
            'total_bars': None, '_bars_at': None, 'bar_plays': defaultdict(int),
            'total_seconds': 0, 'sessions': 0, 'best_bpm_percent': None, 'last_practiced': None,
            '_song': song,
        })
        p['sessions'] += 1
        p['total_seconds'] += s.duration_seconds or 0
        if s.bpm_percent is not None:
            p['best_bpm_percent'] = max(p['best_bpm_percent'] or 0, s.bpm_percent)
        if p['last_practiced'] is None or s.started_at > p['last_practiced']:
            p['last_practiced'] = s.started_at
        if s.total_bars and (p['_bars_at'] is None or s.started_at > p['_bars_at']):
            p['total_bars'], p['_bars_at'] = s.total_bars, s.started_at
    by_session_song = dict(sessions.values_list('id', 'song_id'))
    for le in LoopEvent.objects.filter(session_id__in=by_session_song.keys()).values(
            'session_id', 'measure_start', 'measure_end', 'loop_count'):
        p = per_song.get(by_session_song[le['session_id']])
        if not p:
            continue
        for m in range(le['measure_start'], le['measure_end'] + 1):
            p['bar_plays'][str(m)] += le['loop_count']
    out = []
    for p in per_song.values():
        p.pop('_bars_at')
        p['bar_plays'] = dict(sorted(p['bar_plays'].items(), key=lambda kv: int(kv[0])))
        p['last_practiced'] = p['last_practiced'].isoformat() if p['last_practiced'] else None
        out.append(p)
    return out
