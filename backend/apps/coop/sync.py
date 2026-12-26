"""Synchronizacja z relayem: migawki → kolejka → wysyłka, potem pobranie zdarzeń kolegi i plików.

Jeden przebieg naraz (lock), odpalany w wątku z POST coop/sync/ (frontend woła przy starcie
apki i co 5 min). Kolejka trzyma kolejność: błąd wysyłki zatrzymuje resztę do następnego razu.
"""
import hashlib
import json
import threading
import time
import uuid as uuidlib
from pathlib import Path

from django.conf import settings
from django.db import close_old_connections, transaction
from django.utils import timezone
from django.utils.dateparse import parse_datetime

from . import snapshots
from .models import CoopState, OutboxEvent, PeerDaySummary, PeerFile, PeerSongProgress, PushedSnapshot
from .transport import RelayClient, RelayError, RelayGone, sha256_file

PROTOCOL = 1               # wersja formatu zdarzeń (inna u kolegi → komunikat „zaktualizuj apkę”)
MAX_AUTO_DOWNLOAD = 200 * 1024 * 1024

_lock = threading.Lock()
_running = threading.Event()
_notes: list[str] = []      # ostrzeżenia z ostatniego przebiegu (np. inna wersja u kolegi)


def configured() -> bool:
    return bool(getattr(settings, 'COOP_RELAY_URL', '') and getattr(settings, 'COOP_TOKEN', ''))


def client() -> RelayClient:
    return RelayClient(settings.COOP_RELAY_URL, settings.COOP_TOKEN)


def is_running() -> bool:
    return _running.is_set()


def notes() -> list[str]:
    return list(_notes)


def peer_dir(peer: str) -> Path:
    safe = ''.join(ch for ch in peer if ch.isalnum() or ch in '-_') or 'peer'
    return Path(settings.MEDIA_ROOT) / 'peer' / safe


# ── kolejka ─────────────────────────────────────────────────────────────────

def _digest(obj) -> str:
    return hashlib.sha256(json.dumps(obj, sort_keys=True, default=str).encode()).hexdigest()


def enqueue(type_: str, data: dict, files: list[dict] | None = None, key: str | None = None) -> OutboxEvent | None:
    """Dokłada zdarzenie. Z `key`: tylko gdy treść różni się od ostatnio wysłanej pod tym kluczem."""
    with transaction.atomic():
        if key:
            d = _digest({'t': type_, 'd': data})
            snap = PushedSnapshot.objects.filter(key=key).first()
            if snap and snap.digest == d:
                return None
            PushedSnapshot.objects.update_or_create(key=key, defaults={'digest': d})
        return OutboxEvent.objects.create(type=type_, data=data, files=files or [])


def file_entry(path, name: str | None = None) -> dict:
    p = Path(path)
    return {'uuid': uuidlib.uuid4().hex, 'path': str(p), 'name': name or p.name,
            'size': p.stat().st_size, 'sha256': sha256_file(p)}


def enqueue_snapshots():
    user = snapshots.coop_user()
    if not user or not getattr(settings, 'COOP_SHARE_PROGRESS', True):
        return
    for day in snapshots.day_summaries(user):
        enqueue('day_summary', day, key=f'day:{day["date"]}')
    for p in snapshots.song_progress(user):
        song = p.pop('_song')
        # plik tabu leci raz na utwór — kolega może go dodać do biblioteki jednym klikiem
        # (utwór, który sam dostałem od kolegi, ma już u niego ten plik — nie odsyłam)
        from_peer = PeerSongProgress.objects.filter(song_sha=p['sha'], file__status=PeerFile.DONE).exists()
        if not from_peer and not PushedSnapshot.objects.filter(key=f'songfile:{p["sha"]}').exists() and song.tab_file:
            try:
                f = file_entry(song.tab_file.path, Path(song.tab_file.name).name)
            except OSError:
                f = None
            if f:
                enqueue('song_file', {'sha': p['sha'], 'title': p['title'], 'artist': p['artist']},
                        files=[f], key=f'songfile:{p["sha"]}')
        enqueue('song_progress', p, key=f'song:{p["sha"]}')


def push_outbox(c: RelayClient) -> int:
    sent = 0
    for ev in OutboxEvent.objects.filter(status=OutboxEvent.PENDING).order_by('id'):
        try:
            for f in ev.files:
                if not Path(f['path']).is_file():
                    raise RelayError(f'brak pliku {f["path"]}')
                c.upload(f['uuid'], f['path'], f['size'], f['sha256'])
            body = {'v': PROTOCOL, 'type': ev.type, 'data': ev.data, 'ts': time.time(),
                    'files': [{k: f[k] for k in ('uuid', 'name', 'size', 'sha256')} for f in ev.files]}
            ev.relay_seq = c.push_event(body)
            ev.status = OutboxEvent.SENT
            ev.sent_at = timezone.now()
            ev.last_error = ''
            ev.save()
            sent += 1
        except RelayError as e:
            ev.attempts += 1
            ev.last_error = str(e)
            # pełny relay albo zła treść: nie blokuj kolejki w nieskończoność
            if e.status in (400, 413) or ev.attempts >= 20:
                ev.status = OutboxEvent.FAILED
            ev.save()
            if ev.status != OutboxEvent.FAILED:
                break   # kolejność ma znaczenie — reszta poczeka na następny sync
    return sent


# ── odbiór ──────────────────────────────────────────────────────────────────

def _peer_files(peer: str, body: dict) -> dict[str, PeerFile]:
    out = {}
    for f in body.get('files') or []:
        pf, _ = PeerFile.objects.get_or_create(uuid=f['uuid'], defaults={
            'peer': peer, 'name': f.get('name') or f['uuid'], 'size': f.get('size') or 0,
            'sha256': f.get('sha256') or ''})
        out[f['uuid']] = pf
    return out


def _apply_day_summary(peer, data, files):
    PeerDaySummary.objects.update_or_create(peer=peer, date=data['date'], defaults={
        'minutes': int(data.get('minutes') or 0), 'sessions': int(data.get('sessions') or 0),
        'takes': int(data.get('takes') or 0)})


def _apply_song_progress(peer, data, files):
    lp = data.get('last_practiced')
    PeerSongProgress.objects.update_or_create(peer=peer, song_sha=data['sha'], defaults={
        'title': data.get('title', ''), 'artist': data.get('artist', ''),
        'total_bars': data.get('total_bars'), 'bar_plays': data.get('bar_plays') or {},
        'total_seconds': int(data.get('total_seconds') or 0), 'sessions': int(data.get('sessions') or 0),
        'best_bpm_percent': data.get('best_bpm_percent'),
        'last_practiced': parse_datetime(lp) if lp else None})


def _apply_song_file(peer, data, files):
    pf = next(iter(files.values()), None)
    obj, _ = PeerSongProgress.objects.get_or_create(peer=peer, song_sha=data['sha'], defaults={
        'title': data.get('title', ''), 'artist': data.get('artist', '')})
    if pf:
        obj.file = pf
        obj.save(update_fields=['file', 'updated_at'])


HANDLERS = {
    'day_summary': _apply_day_summary,
    'song_progress': _apply_song_progress,
    'song_file': _apply_song_file,
}


def pull_events(c: RelayClient, state: CoopState) -> int:
    applied = 0
    while True:
        events = c.events(state.cursor)
        if not events:
            break
        for e in events:
            body = e.get('body') or {}
            peer = e['sender']
            if body.get('v', 0) > PROTOCOL:
                note = f'{peer} ma nowszą wersję apki (format {body.get("v")}) — zaktualizuj, żeby widzieć wszystko'
                if note not in _notes:
                    _notes.append(note)
            handler = HANDLERS.get(body.get('type'))
            if handler:
                with transaction.atomic():
                    handler(peer, body.get('data') or {}, _peer_files(peer, body))
                applied += 1
            state.cursor = e['seq']
            state.save(update_fields=['cursor'])
    return applied


def download_files(c: RelayClient) -> int:
    done = 0
    for pf in PeerFile.objects.filter(status=PeerFile.PENDING).order_by('id'):
        if pf.size > MAX_AUTO_DOWNLOAD:
            continue   # duże nagrania: na żądanie (etap 2)
        dest = peer_dir(pf.peer) / pf.uuid[:2] / f'{pf.uuid}{Path(pf.name).suffix.lower()}'
        try:
            c.download(pf.uuid, dest, pf.size, pf.sha256)
        except RelayGone:
            pf.status, pf.error = PeerFile.EXPIRED, 'plik wygasł na relayu — poproś o ponowne udostępnienie'
            pf.save()
            continue
        except RelayError as e:
            pf.error = str(e)
            pf.save()
            break
        pf.path = dest.relative_to(Path(settings.MEDIA_ROOT)).as_posix()
        pf.status, pf.error = PeerFile.DONE, ''
        pf.save()
        try:
            c.ack(pf.uuid)
        except RelayError:
            pass   # i tak wygaśnie po TTL
        done += 1
    return done


# ── przebieg ────────────────────────────────────────────────────────────────

def run_sync() -> dict:
    """Pełny przebieg (blokujący). Zwraca podsumowanie albo rzuca, gdy relay nie odpowiada."""
    if not _lock.acquire(blocking=False):
        return {'skipped': 'sync już trwa'}
    _running.set()
    state = CoopState.get()
    result = {'sent': 0, 'received': 0, 'downloaded': 0}
    try:
        _notes.clear()
        state.last_sync_at = timezone.now()
        enqueue_snapshots()
        c = client()
        me = c.me()
        state.me = me.get('name', '')
        state.relay_used, state.relay_max = me.get('used_bytes'), me.get('max_bytes')
        result['sent'] = push_outbox(c)
        result['received'] = pull_events(c, state)
        result['downloaded'] = download_files(c)
        state.last_ok_at = timezone.now()
        state.last_error = ''
        failed = OutboxEvent.objects.filter(status=OutboxEvent.PENDING).exclude(last_error='').first()
        if failed:
            state.last_error = f'wysyłka wstrzymana: {failed.last_error}'
        return result
    except RelayError as e:
        state.last_error = str(e)
        raise
    except Exception as e:
        state.last_error = f'błąd synchronizacji: {e}'
        raise
    finally:
        state.save()
        _running.clear()
        _lock.release()


def start_background():
    """Odpala sync w wątku (nie czekamy — duże pliki mogą iść długo)."""
    if not configured() or is_running():
        return False

    def work():
        try:
            run_sync()
        except Exception as e:  # noqa: BLE001 — błąd ląduje w CoopState.last_error
            print('coop sync:', e)
        finally:
            close_old_connections()

    threading.Thread(target=work, daemon=True, name='coop-sync').start()
    return True
