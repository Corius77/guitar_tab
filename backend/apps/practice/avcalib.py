"""Kalibracja A/V: o ile obraz z kamery (Camo) spóźnia się względem zegara komputera.

Telefon patrzy na ekran laptopa, strona błyska na biało w nieregularnych odstępach i wysyła
chwile błysków (epoch ms, zegar przeglądarki). W nagraniu szukamy zboczy jasności:
opóźnienie = video_started_at + czas zbocza w pliku − chwila błysku. Liczymy z narastających
i opadających zboczy — błąd ekspozycji (klatka łapie pół błysku) idzie w nich w przeciwne
strony, więc mediana z obu jest uczciwsza.

Wynik = av_offset_ms (obraz spóźniony o tyle → przesunąć go wcześniej). Pomija opóźnienie
wejścia interfejsu audio (kilka ms).
"""
import logging
import subprocess

import numpy as np

from . import capture

log = logging.getLogger(__name__)

W, H = 64, 36
SEARCH_MS = (-500, 3000)     # w tym zakresie szukamy opóźnienia kamery
EDGE_WINDOW_MS = 100         # ± wokół zbocza przewidzianego z dopasowania całego wzoru
MIN_MATCH = 0.5     # korelacja Pearsona jasności z wzorem błysków (wyraźne błyski ~0,9)
MAX_SPREAD_MS = 25.0
MIN_EDGES_FRAC = 0.6


class CalibFailed(Exception):
    pass


def _frame_times(path) -> np.ndarray:
    probe = capture.ffprobe_bin()
    if not probe:
        raise CalibFailed('brak ffprobe')
    r = capture._run([probe, '-v', 'error', '-select_streams', 'v:0', '-show_entries',
                      'frame=best_effort_timestamp_time', '-of', 'csv=p=0', str(path)], timeout=120)
    out = []
    for line in r.stdout.split():
        try:
            out.append(float(line.strip(',')))
        except ValueError:
            pass
    s = capture._run([probe, '-v', 'error', '-show_entries', 'format=start_time', '-of',
                      'default=nw=1:nk=1', str(path)])
    try:
        start = float(s.stdout.strip().splitlines()[0])
    except (ValueError, IndexError):
        start = 0.0
    return (np.array(out) - start) * 1000


def _frames(path) -> np.ndarray:
    ff = capture.ffmpeg_bin()
    if not ff:
        raise CalibFailed('brak ffmpeg')
    r = subprocess.run([ff, '-hide_banner', '-v', 'error', '-i', str(path), '-map', '0:v:0',
                        '-fps_mode', 'passthrough', '-vf', f'scale={W}:{H},format=gray',
                        '-f', 'rawvideo', '-'], capture_output=True, timeout=300,
                       creationflags=capture._CREATE_FLAGS)
    if r.returncode != 0:
        raise CalibFailed('ffmpeg: ' + r.stderr.decode('utf-8', 'replace')[-300:])
    n = len(r.stdout) // (W * H)
    return np.frombuffer(r.stdout[:n * W * H], dtype=np.uint8).reshape(n, W * H).astype(np.float32)


def brightness(path) -> tuple[np.ndarray, np.ndarray]:
    """(czasy klatek w ms od t=0 pliku, jasność ekranu 0..1).

    Ekran zajmuje nieznaną część kadru — bierzemy 20% pikseli, które zmieniają się najbardziej.
    """
    t = _frame_times(path)
    f = _frames(path)
    n = min(len(t), len(f))
    if n < 30:
        raise CalibFailed('za krótkie nagranie')
    t, f = t[:n], f[:n]
    order = np.argsort(t)
    t, f = t[order], f[order]
    std = f.std(axis=0)
    top = std >= np.quantile(std, 0.8)
    s = f[:, top].mean(axis=1)
    lo, hi = np.quantile(s, 0.1), np.quantile(s, 0.98)
    if hi - lo < 5:
        raise CalibFailed('nie widać błysków — telefon nie patrzy na ekran?')
    return t, (s - lo) / (hi - lo)


def _coarse_delay(t, s, flashes, video_started_at) -> tuple[float, float]:
    """Opóźnienie dopasowane całym wzorem błysków (siatka 1 ms) + korelacja Pearsona w tym miejscu."""
    grid = np.arange(0, t[-1], 1.0)
    sig = np.interp(grid, t, s)
    sig -= sig.mean()
    # Wzór: 1 w trakcie błysku, oś = czas od video_started_at (czyli przy opóźnieniu 0)
    span = int(max(off for _, off in flashes) - video_started_at) + 50
    pat = np.zeros(max(span, 1))
    for on, off in flashes:
        a, b = int(on - video_started_at), int(off - video_started_at)
        pat[max(a, 0):max(b, 0)] = 1.0
    pat -= pat.mean()
    n = 1
    while n < len(sig) + len(pat):
        n *= 2
    corr = np.fft.irfft(np.fft.rfft(sig, n) * np.conj(np.fft.rfft(pat, n)), n)
    lags = np.arange(SEARCH_MS[0], SEARCH_MS[1] + 1)
    vals = corr[lags % n]
    lag = int(lags[int(np.argmax(vals))])
    # Pearson na nakładającym się kawałku: sig[k + lag] ~ pat[k]
    k0, k1 = max(0, -lag), min(len(pat), len(sig) - lag)
    if k1 - k0 < 500:
        return float(lag), 0.0
    a, b = sig[k0 + lag:k1 + lag], pat[k0:k1]
    r = float(np.corrcoef(a, b)[0, 1]) if a.std() > 0 and b.std() > 0 else 0.0
    return float(lag), r


def _edge_time(t, s, center, rising) -> float | None:
    """Chwila przejścia przez 0,5 w oknie ±EDGE_WINDOW_MS (interpolacja między klatkami)."""
    idx = np.where((t >= center - EDGE_WINDOW_MS) & (t <= center + EDGE_WINDOW_MS))[0]
    if len(idx) < 2:
        return None
    for k in idx[1:]:
        a, b = s[k - 1], s[k]
        if (rising and a < 0.5 <= b) or (not rising and a >= 0.5 > b):
            return float(t[k - 1] + (0.5 - a) / (b - a) * (t[k] - t[k - 1]))
    return None


def measure(path, video_started_at: float, flashes: list[tuple[float, float]]) -> dict:
    """Zwraca {offset_ms, spread_ms, edges, total, match}. Rzuca CalibFailed z powodem."""
    if len(flashes) < 4:
        raise CalibFailed('za mało błysków')
    t, s = brightness(path)
    coarse, r = _coarse_delay(t, s, flashes, video_started_at)
    log.info('avcalib: zgrubnie %.0f ms, dopasowanie %.2f', coarse, r)
    if r < MIN_MATCH:
        raise CalibFailed(f'nie widać wzoru błysków (dopasowanie {r:.2f}) — telefon na ekran, jasność w górę')

    delays = []
    for on, off in flashes:
        for epoch, rising in ((on, True), (off, False)):
            ft = _edge_time(t, s, epoch - video_started_at + coarse, rising)
            if ft is not None:
                delays.append(video_started_at + ft - epoch)
    total = 2 * len(flashes)
    if len(delays) < MIN_EDGES_FRAC * total:
        raise CalibFailed(f'rozpoznano tylko {len(delays)} z {total} zboczy błysków')
    d = np.array(delays)
    med = float(np.median(d))
    spread = float(1.4826 * np.median(np.abs(d - med)))
    log.info('avcalib: %.1f ms ± %.1f (%d/%d zboczy)', med, spread, len(d), total)
    if spread > MAX_SPREAD_MS:
        raise CalibFailed(f'zbyt duży rozrzut ({spread:.0f} ms) — kamera gubi klatki?')
    return {'offset_ms': round(med), 'spread_ms': round(spread, 1), 'edges': len(d),
            'total': total, 'match': round(r, 2)}
