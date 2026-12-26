"""Automatyczny sync taktów tabu z audio filmu z YT (chroma + DTW).

Wejście: WAV z syntezatora tabu + czasy startu taktów w tym WAV-ie (ms).
Wyjście: FlatSyncPoint[] (alphaTab) — dla każdego taktu czas w filmie.
"""
import subprocess
import tempfile
from pathlib import Path

import numpy as np
from django.conf import settings

SR = 22050
HOP = 512
MIN_CONFIDENCE = 0.35


class SyncError(Exception):
    pass


def _ffmpeg() -> str:
    from apps.practice.capture import ffmpeg_bin
    ff = ffmpeg_bin()
    if not ff:
        raise SyncError('Brak ffmpeg.')
    return ff


def backing_dir() -> Path:
    d = Path(settings.MEDIA_ROOT) / 'backing'
    d.mkdir(parents=True, exist_ok=True)
    return d


def video_id_from_url(url: str) -> str | None:
    import re
    m = re.search(r'(?:v=|youtu\.be/|embed/|shorts/)([\w-]{11})', url or '')
    return m.group(1) if m else None


PLAY_EXTS = ('.m4a', '.webm', '.opus', '.ogg', '.mp3')


def _download(vid: str, tmp: str) -> Path:
    try:
        import yt_dlp
    except ImportError:
        raise SyncError('Brak yt-dlp.')
    opts = {
        'format': 'bestaudio/best', 'quiet': True, 'noplaylist': True,
        'outtmpl': str(Path(tmp) / 'a.%(ext)s'),
    }
    try:
        with yt_dlp.YoutubeDL(opts) as ydl:
            ydl.download([f'https://www.youtube.com/watch?v={vid}'])
    except Exception as e:  # yt-dlp rzuca różne wyjątki
        raise SyncError(f'Nie udało się pobrać audio: {e}')
    src = next(Path(tmp).glob('a.*'), None)
    if not src:
        raise SyncError('Pobieranie nie dało pliku.')
    return src


def _keep_play_copy(vid: str, src: Path) -> Path:
    """Oryginalne audio z YT (m4a/webm) do odsłuchu w playerze — przeglądarka gra je sama."""
    ext = src.suffix.lower() if src.suffix.lower() in PLAY_EXTS else '.m4a'
    dst = backing_dir() / f'{vid}.play{ext}'
    if src.suffix.lower() in PLAY_EXTS:
        import shutil
        shutil.copyfile(src, dst)
    else:
        r = subprocess.run([_ffmpeg(), '-y', '-i', str(src), '-vn', '-c:a', 'aac', '-b:a', '192k', str(dst)],
                           capture_output=True)
        if r.returncode != 0:
            raise SyncError('ffmpeg nie przekonwertował audio do odsłuchu.')
    return dst


def play_audio_path(url: str) -> Path | None:
    vid = video_id_from_url(url)
    if not vid:
        return None
    for ext in PLAY_EXTS:
        p = backing_dir() / f'{vid}.play{ext}'
        if p.is_file():
            return p
    return None


def play_audio_url(url: str) -> str | None:
    p = play_audio_path(url)
    if not p:
        return None
    return settings.MEDIA_URL + p.relative_to(Path(settings.MEDIA_ROOT)).as_posix()


def fetch_audio(url: str) -> Path:
    """Pobiera audio z YT do cache: WAV mono 22,05 kHz (analiza) + oryginał do odsłuchu."""
    vid = video_id_from_url(url)
    if not vid:
        raise SyncError('Nie rozpoznano ID filmu.')
    out = backing_dir() / f'{vid}.wav'
    if out.is_file() and play_audio_path(url):
        return out
    with tempfile.TemporaryDirectory() as tmp:
        src = _download(vid, tmp)
        _keep_play_copy(vid, src)
        if not out.is_file():
            r = subprocess.run(
                [_ffmpeg(), '-y', '-i', str(src), '-ac', '1', '-ar', str(SR), str(out)],
                capture_output=True,
            )
            if r.returncode != 0:
                raise SyncError('ffmpeg nie przekonwertował audio.')
    return out


def _chroma(path: Path) -> np.ndarray:
    import librosa
    y, _ = librosa.load(str(path), sr=SR, mono=True)
    if len(y) < SR:
        raise SyncError('Audio za krótkie.')
    c = librosa.feature.chroma_cqt(y=y, sr=SR, hop_length=HOP)
    # cisza = kolumna zer → cosine liczy 0/0 i DTW dostaje NaN; mały stały składnik
    # robi z ciszy wektor równomierny (pasuje do każdej ciszy, do niczego wyraźnie)
    c = np.nan_to_num(c) + 1e-4
    return librosa.util.normalize(c, norm=2, axis=0)


JUMP_MS = 400        # skok przesunięcia większy niż to = film ma takty, których nie ma w tabie (albo odwrotnie)
MIN_RUN = 5          # krótszy ciągły odcinek to szum DTW, nie prawdziwy skok


def regularize(tab_ms: np.ndarray, vid_ms: np.ndarray) -> np.ndarray:
    """DTW na chroma skacze o ±kilkaset ms z taktu na takt (a w intro bez podkładu wręcz zgaduje).
    Backing ma zwykle stałe tempo względem tabu, więc: film = R · tab + przesunięcie, gdzie R to
    globalny stosunek tempa (mediana), a przesunięcie jest stałe na ciągłych odcinkach
    i skacze tylko tam, gdzie film naprawdę ma inną strukturę (dodatkowe / brakujące takty).
    Odcinki krótsze niż MIN_RUN (szum, intro bez podkładu) biorą przesunięcie najbliższego
    wiarygodnego, czyli są ekstrapolowane jego tempem."""
    n = len(tab_ms)
    if n < 3:
        return vid_ms
    dt, dv = np.diff(tab_ms), np.diff(vid_ms)
    ok = dt > 0
    ratios = dv[ok] / dt[ok]
    R = float(np.median(ratios)) if len(ratios) else 1.0
    if not (0.5 < R < 2.0):
        return vid_ms
    resid = vid_ms - R * tab_ms
    runs = [[0]]
    for k in range(1, n):
        med = float(np.median(resid[runs[-1]]))
        if abs(resid[k] - med) <= JUMP_MS:
            runs[-1].append(k)
        elif k + 1 < n and abs(resid[k + 1] - med) <= JUMP_MS:
            runs[-1].append(k)   # pojedynczy odskok — zostaje w odcinku, i tak dostanie jego przesunięcie
        else:
            runs.append([k])
    reliable = [j for j, r in enumerate(runs) if len(r) >= MIN_RUN]
    if not reliable:
        return vid_ms
    offsets = {j: float(np.median(resid[runs[j]])) for j in reliable}
    out = np.empty(n)
    for j, r in enumerate(runs):
        src = j if j in offsets else min(reliable, key=lambda x: (abs(x - j), -len(runs[x])))
        out[r] = R * tab_ms[r] + offsets[src]
    return np.maximum.accumulate(out)


def align(tab_wav: Path, video_wav: Path, bars: list[dict]) -> tuple[list[dict], float]:
    """bars: [{barIndex, barOccurence, tabMs}]. Zwraca (sync_points, pewność 0..1)."""
    import librosa
    X = _chroma(tab_wav)
    Y = _chroma(video_wav)
    # subsequence: film może mieć intro/outro, więc tab dopasowujemy do fragmentu filmu
    D, wp = librosa.sequence.dtw(X=X, Y=Y, metric='cosine', subseq=True)
    wp = wp[::-1]  # rosnąco
    fps = SR / HOP
    tab_f, vid_f = wp[:, 0], wp[:, 1]
    # koszt na krok ścieżki: cosine 0 (idealnie) .. 1+ ; pewność = 1 - średni koszt
    cost = float(np.mean(1 - np.sum(X[:, tab_f] * Y[:, vid_f], axis=0)))
    confidence = max(0.0, min(1.0, 1 - cost))
    # monotoniczne mapowanie ramka tabu → ramka filmu (mediana po powtórzeniach)
    uniq, idx = np.unique(tab_f, return_index=True)
    vid_for = np.array([np.median(vid_f[tab_f == u]) for u in uniq])
    vid_for = np.maximum.accumulate(vid_for)
    tab_ms = np.array([float(b['tabMs']) for b in bars])
    raw = np.array([float(np.interp(t / 1000 * fps, uniq, vid_for)) / fps * 1000 for t in tab_ms])
    vid_ms = regularize(tab_ms, raw)
    points = [{
        'barIndex': int(b['barIndex']), 'barPosition': 0,
        'barOccurence': int(b.get('barOccurence', 0)),
        'millisecondOffset': round(float(v), 1),
    } for b, v in zip(bars, vid_ms)]
    return points, confidence
