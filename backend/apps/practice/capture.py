"""Nagrania treningów: obraz z przeglądarki (kamera przez getUserMedia) + WAV z wtyczki VST3.

Kto nagrywa:
- przeglądarka (strona /journal) nagrywa obraz i wysyła go po STOP,
- wtyczka co ~250 ms pyta o stan (GET capture/state/) i nagrywa WAV, póki trwa take.
Backend tylko trzyma stan i skleja kawałki ffmpegiem, gdy oba dotrą.
"""
import logging
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path

from django.conf import settings

log = logging.getLogger(__name__)

_encoder_cache: str | None = None

# Windows: niższy priorytet, żeby kodowanie nie zabierało CPU modelom NAM.
_CREATE_FLAGS = 0
if sys.platform == 'win32':
    _CREATE_FLAGS = subprocess.BELOW_NORMAL_PRIORITY_CLASS | subprocess.CREATE_NO_WINDOW

# ── Kto jest online (heartbeat z odpytywania stanu) ───────────────────────────
# W pamięci procesu — po przeładowaniu runservera wraca w ułamku sekundy.
ONLINE_SECONDS = 3.0
_seen: dict[tuple[int, str], float] = {}
_seen_lock = threading.Lock()


def heartbeat(user_id: int, client: str) -> None:
    with _seen_lock:
        _seen[(user_id, client)] = time.time()


def is_online(user_id: int, client: str) -> bool:
    with _seen_lock:
        t = _seen.get((user_id, client))
    return t is not None and time.time() - t < ONLINE_SECONDS


# Instancje wtyczki (kilka w jednym grafie Element: DI, Amp…) — każda ma swoje id z sesji
_plugins: dict[tuple[int, str], dict] = {}


def plugin_heartbeat(user_id: int, instance: str, label: str, main: bool) -> None:
    with _seen_lock:
        _plugins[(user_id, instance)] = {'t': time.time(), 'instance': instance,
                                         'label': label, 'main': main}


def online_plugins(user_id: int) -> list[dict]:
    now = time.time()
    with _seen_lock:
        out = [{'instance': v['instance'], 'label': v['label'], 'main': v['main']}
               for (uid, _), v in _plugins.items() if uid == user_id and now - v['t'] < ONLINE_SECONDS]
    return sorted(out, key=lambda p: (not p['main'], p['label']))


# ── ffmpeg ────────────────────────────────────────────────────────────────────

def cfg():
    return settings.CAPTURE


def ffmpeg_bin() -> str | None:
    path = cfg()['FFMPEG_PATH']
    return shutil.which(path) or (path if Path(path).is_file() else None)


def ffprobe_bin() -> str | None:
    ff = ffmpeg_bin()
    if not ff:
        return None
    probe = Path(ff).with_name('ffprobe' + Path(ff).suffix)
    return str(probe) if probe.is_file() else shutil.which('ffprobe')


def _run(args, timeout=30) -> subprocess.CompletedProcess:
    return subprocess.run(
        args, capture_output=True, text=True, encoding='utf-8', errors='replace',
        timeout=timeout, creationflags=_CREATE_FLAGS,
    )


def _encoder_works(ff: str, enc: str) -> bool:
    """Sprzętowy enkoder bywa w buildzie, a nie działa (brak GPU) — sprawdź na żywo."""
    try:
        r = _run([ff, '-hide_banner', '-f', 'lavfi', '-i', 'color=s=256x256:d=0.2',
                  '-c:v', enc, '-f', 'null', '-'], timeout=20)
        return r.returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def pick_encoder() -> str:
    global _encoder_cache
    if cfg()['ENCODER']:
        return cfg()['ENCODER']
    if _encoder_cache:
        return _encoder_cache
    ff = ffmpeg_bin()
    chosen = 'libx264'
    if ff:
        for enc in ('h264_nvenc', 'h264_qsv', 'h264_amf'):
            if _encoder_works(ff, enc):
                chosen = enc
                break
    _encoder_cache = chosen
    log.info('capture: enkoder %s', chosen)
    return chosen


def _encoder_args(enc: str) -> list[str]:
    if enc == 'h264_nvenc':
        return ['-c:v', enc, '-preset', 'p4', '-cq', '21']
    if enc == 'h264_qsv':
        return ['-c:v', enc, '-preset', 'faster', '-global_quality', '22']
    if enc == 'h264_amf':
        return ['-c:v', enc, '-quality', 'balanced', '-rc', 'cqp', '-qp_i', '21', '-qp_p', '23']
    return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21']


def probe_duration(path) -> float | None:
    probe = ffprobe_bin()
    if not probe:
        return None
    try:
        r = _run([probe, '-v', 'error', '-show_entries', 'format=duration',
                  '-of', 'default=nw=1:nk=1', str(path)])
        return float(r.stdout.strip())
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return None


def probe_video_codec(path) -> str | None:
    probe = ffprobe_bin()
    if not probe:
        return None
    try:
        r = _run([probe, '-v', 'error', '-select_streams', 'v:0', '-show_entries',
                  'stream=codec_name', '-of', 'default=nw=1:nk=1', str(path)])
        return r.stdout.strip() or None
    except (OSError, subprocess.TimeoutExpired):
        return None


def video_delay_seconds(take) -> float:
    """O ile przesunąć wideo względem audio (dodatnie = wideo później).

    video_started_at - audio_started_at: wideo ruszyło później niż audio, więc
    jego t=0 ląduje dalej na osi. av_offset_ms to ręczna korekta opóźnienia
    kamery (obraz spóźniony → dodatni offset przesuwa wideo wcześniej).
    """
    delay = 0.0
    if take.video_started_at is not None and take.audio_started_at is not None:
        delay = (take.video_started_at - take.audio_started_at) / 1000
    return delay - take.av_offset_ms / 1000


def _untrimmed_t0_epoch(take) -> float | None:
    """Zegar (epoch ms) t=0 sklejenia przed przycięciem.

    Przy sklejaniu przesuwamy to, co ruszyło później, więc t=0 = start tego, co było pierwsze
    (wideo po korekcie av_offset_ms). Bez audio plik zaczyna się od pierwszej klatki.
    """
    if take.audio_file and take.audio_started_at is not None:
        if not take.video_raw:
            return take.audio_started_at
        delay = video_delay_seconds(take)
        return take.audio_started_at if delay > 0 else take.audio_started_at + delay * 1000
    return take.video_started_at


def media_t0_epoch(take) -> float | None:
    """Zegar (epoch ms) odpowiadający t=0 sklejonego MP4 — do synchronizacji tabu z wideo."""
    t0 = _untrimmed_t0_epoch(take)
    if t0 is None or not take.video_raw:
        return t0
    return t0 + (take.trim_start_ms or 0)


# Klip z AUTO-REC zaczyna się, gdy rusza tab (odliczanie 1·2·3·4 i rozruch odpadają).
# Mały zapas, żeby nie uciąć ataku pierwszej nuty.
TRIM_PREROLL_S = 0.25
TRIM_MIN_S = 0.2


def play_start_trim(take) -> float:
    """Ile sekund uciąć z początku: do pierwszego punktu tab_timeline z playing=1 (minus zapas)."""
    t0 = _untrimmed_t0_epoch(take)
    if t0 is None or not take.tab_timeline:
        return 0.0
    start = next((p[0] for p in take.tab_timeline if len(p) > 2 and p[2]), None)
    if start is None:
        return 0.0
    trim = (start - t0) / 1000 - TRIM_PREROLL_S
    return trim if trim >= TRIM_MIN_S else 0.0


def mux(take) -> None:
    """Skleja wideo z przeglądarki z WAV z wtyczki → MP4 (+ miniatura). Wołane w wątku.

    Bez WAV (wtyczka nie działała) — samo wideo do MP4.
    """
    ff = ffmpeg_bin()
    if not ff:
        raise RuntimeError('Nie znaleziono ffmpeg (FFMPEG_PATH).')
    raw = Path(take.video_raw.path)
    audio = Path(take.audio_file.path) if take.audio_file else None
    out = raw.with_name(f'take_{take.id}.mp4')
    thumb = raw.with_name(f'take_{take.id}_thumb.jpg')

    # Chrome nagrywa H.264 (mp4) albo VP8/VP9 (webm). H.264 kopiujemy, resztę kodujemy
    # (sprzętowo, jeśli się da). -r stały: MediaRecorder daje zmienny klatkaż.
    # Przycięcie musi być co do klatki — wtedy kodujemy też H.264 (copy tnie tylko na klatkach kluczowych).
    trim = play_start_trim(take)
    codec = probe_video_codec(raw)
    if codec == 'h264' and not trim:
        vcodec = ['-c:v', 'copy']
    else:
        vcodec = [*_encoder_args(pick_encoder()), '-pix_fmt', 'yuv420p', '-r', '30']

    args = [ff, '-hide_banner', '-y']
    if audio:
        delay = video_delay_seconds(take)
        # Przesuwamy to, co ruszyło później (bez -ss na wideo: przy copy ucięłoby do klatki kluczowej).
        if delay > 0:
            args += ['-itsoffset', f'{delay:.3f}']
        args += ['-i', str(raw)]
        if delay < 0:
            args += ['-itsoffset', f'{-delay:.3f}']
        args += ['-i', str(audio), '-map', '0:v:0', '-map', '1:a:0',
                 *vcodec, '-c:a', 'aac', '-b:a', '256k']
    else:
        args += ['-i', str(raw), '-map', '0:v:0', *vcodec, '-an']
    if trim:
        args += ['-ss', f'{trim:.3f}']   # jako opcja wyjścia: dokładnie, oba strumienie
    args += ['-movflags', '+faststart', str(out)]

    r = _run(args, timeout=1800)
    if r.returncode != 0 or not out.is_file():
        raise RuntimeError('ffmpeg:\n' + r.stderr[-1500:])

    _run([ff, '-hide_banner', '-y', '-ss', '2', '-i', str(out), '-frames:v', '1',
          '-vf', 'scale=480:-2', str(thumb)])

    media_root = Path(settings.MEDIA_ROOT)
    take.video_file.name = str(out.relative_to(media_root)).replace('\\', '/')
    if thumb.is_file():
        take.thumbnail.name = str(thumb.relative_to(media_root)).replace('\\', '/')
    take.trim_start_ms = trim * 1000
    # Wersje z innymi ścieżkami liczyły się od starego sklejenia — do wyrzucenia
    for tr in take.tracks.exclude(variant_file=''):
        tr.variant_file.delete(save=False)
        tr.save(update_fields=['variant_file'])
    take.duration_seconds = probe_duration(out if trim else (audio or out)) or take.duration_seconds


def mux_track_variant(take, track) -> None:
    """MP4 z obrazem sklejonego take'a i inną ścieżką wtyczki (na żądanie, obraz kopiowany).

    Ścieżka ustawiona po swoim zegarze względem t=0 sklejonego MP4 (media_t0_epoch).
    """
    ff = ffmpeg_bin()
    if not ff:
        raise RuntimeError('Nie znaleziono ffmpeg (FFMPEG_PATH).')
    video = Path(take.video_file.path)
    out = video.with_name(f'take_{take.id}_track{track.id}.mp4')
    args = [ff, '-hide_banner', '-y', '-i', str(video),
            *_aligned_wav_input(take, track.file.path, track.started_at),
            '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '256k']
    dur = probe_duration(video)
    if dur:
        args += ['-t', f'{dur:.3f}']
    args += ['-movflags', '+faststart', str(out)]
    r = _run(args, timeout=600)
    if r.returncode != 0 or not out.is_file():
        raise RuntimeError('ffmpeg:\n' + r.stderr[-1500:])
    track.variant_file.name = str(out.relative_to(Path(settings.MEDIA_ROOT))).replace('\\', '/')
    track.save(update_fields=['variant_file'])


def _aligned_wav_input(take, wav_path, started_at) -> list[str]:
    """Argumenty wejścia WAV ustawionego po swoim zegarze względem t=0 sklejonego MP4."""
    t0 = media_t0_epoch(take)
    d = ((started_at - t0) / 1000) if (t0 is not None and started_at is not None) else 0.0
    args = []
    if d > 0:
        args += ['-itsoffset', f'{d:.3f}']
    elif d < 0:
        args += ['-ss', f'{-d:.3f}']        # WAV: wejściowe -ss jest dokładne
    return args + ['-i', str(wav_path)]


def render_with_tab(take, plugin_wav: tuple[str, float | None] | None, tab_wav: str | None,
                    plugin_gain: float, tab_gain: float) -> None:
    """Eksport: obraz sklejonego take'a + ścieżka wtyczki + dźwięk tabu (z przeglądarki).

    plugin_wav = (ścieżka, epoch ms pierwszej próbki) albo None. tab_wav zaczyna się w t=0 klipu.
    Obraz kopiowany, dźwięki zmiksowane bez normalizacji (głośności jak w suwakach).
    """
    ff = ffmpeg_bin()
    if not ff:
        raise RuntimeError('Nie znaleziono ffmpeg (FFMPEG_PATH).')
    video = Path(take.video_file.path)
    out = video.with_name(f'take_{take.id}_render.mp4')
    args = [ff, '-hide_banner', '-y', '-i', str(video)]
    labels = []
    filters = []
    n = 1
    if plugin_wav:
        args += _aligned_wav_input(take, plugin_wav[0], plugin_wav[1])
        filters.append(f'[{n}:a]aformat=channel_layouts=stereo,volume={plugin_gain:.3f}[a{n}]')
        labels.append(f'[a{n}]')
        n += 1
    if tab_wav:
        args += ['-i', str(tab_wav)]
        filters.append(f'[{n}:a]aformat=channel_layouts=stereo,volume={tab_gain:.3f}[a{n}]')
        labels.append(f'[a{n}]')
        n += 1
    args += ['-map', '0:v:0', '-c:v', 'copy']
    if labels:
        mix = ''.join(labels) + (f'amix=inputs={len(labels)}:normalize=0:duration=longest,alimiter=limit=0.98[out]'
                                 if len(labels) > 1 else 'alimiter=limit=0.98[out]')
        args += ['-filter_complex', ';'.join(filters) + ';' + mix, '-map', '[out]',
                 '-c:a', 'aac', '-b:a', '256k']
    else:
        args += ['-an']
    dur = probe_duration(video)
    if dur:
        args += ['-t', f'{dur:.3f}']
    args += ['-movflags', '+faststart', str(out)]
    r = _run(args, timeout=900)
    if r.returncode != 0 or not out.is_file():
        raise RuntimeError('ffmpeg:\n' + r.stderr[-1500:])
    take.render_file.name = str(out.relative_to(Path(settings.MEDIA_ROOT))).replace('\\', '/')
    take.save(update_fields=['render_file'])
