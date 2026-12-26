"""Duet: dwa take'i tego samego fragmentu obok siebie, wyrównane po pozycji w tabie.

Każdy take ma tab_timeline ([epoch_ms, tick, playing, speed]) i media_started_at (epoch ms dla t=0 MP4),
więc ten sam tick w obu → ten sam moment w obu plikach. V1: stałe przesunięcie liczone na wspólnym
ticku startu, więc oba take'i muszą iść w tym samym tempie (skoki i pętle rozjadą się po pierwszym).
"""
from dataclasses import dataclass
from pathlib import Path

from django.conf import settings

from apps.practice import capture
from apps.practice.capture import media_t0_epoch

from .models import PeerFile, PeerTake, SharedTake

HEIGHT = 720
BPM_TOLERANCE = 1


class DuetError(Exception):
    pass


@dataclass
class Side:
    key: str            # do nazwy pliku
    label: str
    video: Path
    t0: float           # epoch ms dla t=0 pliku
    timeline: list
    bpm: int | None


def side_from_video_take(take) -> Side:
    if take.status != take.STATUS_READY or not take.video_file:
        raise DuetError('Twój take nie ma gotowego wideo.')
    t0 = media_t0_epoch(take)
    if t0 is None or not take.tab_timeline:
        raise DuetError('Twój take nie ma przebiegu tabu (nagraj go przez AUTO-REC na tabie).')
    return Side(f't{take.id}', 'ja', Path(take.video_file.path), t0, take.tab_timeline, take.bpm)


def side_from_peer_take(pt: PeerTake) -> Side:
    if not pt.video or pt.video.status != PeerFile.DONE:
        raise DuetError('Wideo kolegi jeszcze nie doszło (albo wygasło na relayu).')
    if pt.media_started_at is None or not pt.tab_timeline:
        raise DuetError('Take kolegi nie ma przebiegu tabu.')
    return Side(f'p{pt.uid[:8]}', pt.peer, Path(settings.MEDIA_ROOT) / pt.video.path,
                pt.media_started_at, pt.tab_timeline, pt.bpm)


def side_from_uid(uid: str) -> Side:
    share = SharedTake.objects.select_related('take').filter(uid=uid).first()
    if share:
        return side_from_video_take(share.take)
    pt = PeerTake.objects.select_related('video').filter(uid=uid).first()
    if pt:
        return side_from_peer_take(pt)
    raise DuetError('Nie znam take\'a, z którym ma być duet (cofnięty albo jeszcze nie doszedł).')


def _first_playing_tick(points):
    for i, p in enumerate(points[:-1]):
        if p[2] and points[i + 1][1] > p[1]:
            return p[1]
    return None


def epoch_at_tick(points, tick):
    """Pierwszy moment (epoch ms), w którym grający take przechodzi przez tick."""
    for i, p in enumerate(points[:-1]):
        t0, k0, playing = p[0], p[1], p[2]
        t1, k1 = points[i + 1][0], points[i + 1][1]
        if playing and k1 > k0 and t1 > t0 and k0 <= tick <= k1:
            return t0 + (tick - k0) / (k1 - k0) * (t1 - t0)
    return None


def alignment(a: Side, b: Side) -> float:
    """Ile sekund później ten sam tick wypada w pliku b niż w pliku a."""
    fa, fb = _first_playing_tick(a.timeline), _first_playing_tick(b.timeline)
    if fa is None or fb is None:
        raise DuetError('W którymś take\'u tab w ogóle nie grał.')
    tick = max(fa, fb)   # od momentu, w którym grają oboje
    ea, eb = epoch_at_tick(a.timeline, tick), epoch_at_tick(b.timeline, tick)
    if ea is None or eb is None:
        raise DuetError('Take\'i nie grają wspólnego fragmentu tabu.')
    return (eb - b.t0) / 1000 - (ea - a.t0) / 1000


def _has_audio(path: Path) -> bool:
    fp = capture.ffprobe_bin()
    if not fp:
        return True
    r = capture._run([fp, '-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index',
                      '-of', 'csv=p=0', str(path)])
    return bool(r.stdout.strip())


def render_duet(a: Side, b: Side) -> Path:
    ff = capture.ffmpeg_bin()
    if not ff:
        raise DuetError('Nie znaleziono ffmpeg (FFMPEG_PATH).')
    for s in (a, b):
        if not s.video.is_file():
            raise DuetError(f'Brak pliku wideo ({s.label}).')
    if a.bpm and b.bpm and abs(a.bpm - b.bpm) > BPM_TOLERANCE:
        raise DuetError(f'Take\'i w różnych tempach ({a.bpm} i {b.bpm} BPM) — eksport duetu na razie tylko '
                        'przy tym samym BPM.')
    delta = alignment(a, b)
    out = Path(settings.MEDIA_ROOT) / 'coop' / 'duets' / f'duet_{a.key}_{b.key}.mp4'
    out.parent.mkdir(parents=True, exist_ok=True)

    # Wcześniej zaczynający się plik przycinamy, żeby wspólny tick wypadł w obu w tym samym t
    args = [ff, '-hide_banner', '-y']
    for s, skip in ((a, max(0.0, -delta)), (b, max(0.0, delta))):
        if skip > 0.001:
            args += ['-ss', f'{skip:.3f}']
        args += ['-i', str(s.video)]
    filters = [f'[0:v]scale=-2:{HEIGHT},setsar=1[va]', f'[1:v]scale=-2:{HEIGHT},setsar=1[vb]',
               '[va][vb]hstack=inputs=2[v]']
    audio = [f'[{i}:a]' for i, s in enumerate((a, b)) if _has_audio(s.video)]
    if len(audio) == 2:
        filters.append(f'{"".join(audio)}amix=inputs=2:normalize=0:duration=shortest,alimiter=limit=0.98[aout]')
    elif audio:
        filters.append(f'{audio[0]}alimiter=limit=0.98[aout]')
    args += ['-filter_complex', ';'.join(filters), '-map', '[v]']
    if audio:
        args += ['-map', '[aout]', '-c:a', 'aac', '-b:a', '256k']
    args += capture._encoder_args(capture.pick_encoder())
    args += ['-pix_fmt', 'yuv420p', '-shortest', '-movflags', '+faststart', str(out)]
    r = capture._run(args, timeout=1800)
    if r.returncode != 0 or not out.is_file():
        raise DuetError('ffmpeg:\n' + r.stderr[-1500:])
    return out
