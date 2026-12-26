"""Relay coop — skrzynka pośrednia między instancjami apki (Raspberry Pi).

Nic nie wie o gitarze: przyjmuje zdarzenia (JSON) i pliki w kawałkach, oddaje
je drugiej stronie. Nadawcę ustala z tokenu, nie z treści.

Konfiguracja (zmienne środowiskowe albo relay/.env):
  RELAY_TOKENS     "seba:token1,kolega:token2"
  RELAY_DATA       katalog danych (na USB, nie na SD), domyślnie ./data
  RELAY_MAX_GB     limit zajętości plików, domyślnie 20
  RELAY_TTL_DAYS   niepotwierdzone pliki kasowane po tylu dniach, domyślnie 30

Start: uvicorn app:app --host 127.0.0.1 --port 8765 (z katalogu relay/)
"""
import hashlib
import hmac
import json
import os
import re
import sqlite3
import threading
import time
from pathlib import Path

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.responses import Response, StreamingResponse


def _load_env(path: Path):
    if not path.exists():
        return
    for line in path.read_text(encoding='utf-8').splitlines():
        line = line.strip()
        if not line or line.startswith('#') or '=' not in line:
            continue
        k, v = line.split('=', 1)
        os.environ.setdefault(k.strip(), v.strip())


_load_env(Path(__file__).with_name('.env'))

CHUNK = 32 * 1024 * 1024          # tunel ma limit żądania (Cloudflare free: 100 MB)
DATA = Path(os.environ.get('RELAY_DATA') or Path(__file__).with_name('data'))
MAX_BYTES = int(float(os.environ.get('RELAY_MAX_GB', '20')) * 1024 ** 3)
TTL_S = int(float(os.environ.get('RELAY_TTL_DAYS', '30')) * 86400)
MAX_EVENT = 4 * 1024 * 1024       # pojedyncze zdarzenie (tab_timeline bywa długi)
UUID_RE = re.compile(r'^[0-9a-f]{32}$')
VERSION = 1


def _tokens() -> dict[str, str]:
    out = {}
    for pair in os.environ.get('RELAY_TOKENS', '').split(','):
        if ':' in pair:
            name, tok = pair.split(':', 1)
            if name.strip() and tok.strip():
                out[tok.strip()] = name.strip()
    return out


TOKENS = _tokens()
FILES = DATA / 'files'
FILES.mkdir(parents=True, exist_ok=True)

_db_lock = threading.Lock()
_db = sqlite3.connect(DATA / 'relay.sqlite3', check_same_thread=False)
_db.row_factory = sqlite3.Row
_db.executescript('''
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  sender TEXT NOT NULL,
  body TEXT NOT NULL,
  created REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS events_sender ON events(sender, seq);
CREATE TABLE IF NOT EXISTS files (
  uuid TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  size INTEGER,
  sha256 TEXT,
  complete INTEGER NOT NULL DEFAULT 0,
  created REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS chunks (
  uuid TEXT NOT NULL,
  n INTEGER NOT NULL,
  size INTEGER NOT NULL,
  PRIMARY KEY (uuid, n)
);
''')


def q(sql, args=(), one=False):
    with _db_lock:
        cur = _db.execute(sql, args)
        _db.commit()
        rows = cur.fetchall()
    return (rows[0] if rows else None) if one else rows


def who(authorization: str = Header(default='')) -> str:
    tok = authorization.removeprefix('Bearer ').strip()
    for known, name in TOKENS.items():
        if tok and hmac.compare_digest(tok, known):
            return name
    raise HTTPException(401, 'zły token')


def _part(uuid: str) -> Path:
    return FILES / f'{uuid}.part'


def _final(uuid: str) -> Path:
    return FILES / f'{uuid}.bin'


def _check_uuid(uuid: str):
    if not UUID_RE.match(uuid):
        raise HTTPException(400, 'zły uuid')


def used_bytes() -> int:
    return sum(p.stat().st_size for p in FILES.iterdir() if p.is_file())


def _delete_file(uuid: str):
    for p in (_part(uuid), _final(uuid)):
        p.unlink(missing_ok=True)
    q('DELETE FROM chunks WHERE uuid=?', (uuid,))
    q('DELETE FROM files WHERE uuid=?', (uuid,))


def cleanup():
    cutoff = time.time() - TTL_S
    for row in q('SELECT uuid FROM files WHERE created < ?', (cutoff,)):
        _delete_file(row['uuid'])
    known = {r['uuid'] for r in q('SELECT uuid FROM files')}
    for p in FILES.iterdir():  # osierocone pliki bez wpisu w bazie
        if p.stem not in known and p.stat().st_mtime < cutoff:
            p.unlink(missing_ok=True)


def _cleanup_loop():
    while True:
        try:
            cleanup()
        except Exception as e:  # noqa: BLE001 — sprzątanie nie może zabić relaya
            print('cleanup:', e)
        time.sleep(86400)


threading.Thread(target=_cleanup_loop, daemon=True).start()

app = FastAPI(title='guitar-tab relay', docs_url=None, redoc_url=None, openapi_url=None)


@app.get('/health')
def health():
    return {'ok': True, 'chunk': CHUNK, 'version': VERSION}


@app.get('/me')
def me(name: str = Depends(who)):
    return {'name': name, 'peers': sorted(n for n in TOKENS.values() if n != name),
            'used_bytes': used_bytes(), 'max_bytes': MAX_BYTES, 'chunk': CHUNK, 'version': VERSION}


# ── zdarzenia ───────────────────────────────────────────────────────────────

@app.post('/events')
async def push_event(request: Request, name: str = Depends(who)):
    raw = await request.body()
    if len(raw) > MAX_EVENT:
        raise HTTPException(413, 'zdarzenie za duże')
    try:
        json.loads(raw)
    except ValueError:
        raise HTTPException(400, 'to nie JSON')
    with _db_lock:
        cur = _db.execute('INSERT INTO events(sender, body, created) VALUES (?,?,?)',
                          (name, raw.decode('utf-8'), time.time()))
        _db.commit()
        seq = cur.lastrowid
    return {'seq': seq}


@app.get('/events')
def list_events(after: int = 0, limit: int = 200, name: str = Depends(who)):
    """Zdarzenia od innych (nie moje), seq > after, rosnąco."""
    limit = max(1, min(limit, 500))
    rows = q('SELECT seq, sender, body, created FROM events WHERE sender != ? AND seq > ? '
             'ORDER BY seq LIMIT ?', (name, after, limit))
    return {'events': [{'seq': r['seq'], 'sender': r['sender'], 'created': r['created'],
                        'body': json.loads(r['body'])} for r in rows]}


# ── pliki ───────────────────────────────────────────────────────────────────

@app.get('/files/{uuid}/status')
def file_status(uuid: str, name: str = Depends(who)):
    _check_uuid(uuid)
    f = q('SELECT * FROM files WHERE uuid=?', (uuid,), one=True)
    if not f:
        return {'exists': False, 'complete': False, 'chunks': []}
    chunks = [r['n'] for r in q('SELECT n FROM chunks WHERE uuid=? ORDER BY n', (uuid,))]
    return {'exists': True, 'complete': bool(f['complete']), 'size': f['size'], 'chunks': chunks}


@app.put('/files/{uuid}/chunks/{n}')
async def put_chunk(uuid: str, n: int, request: Request, name: str = Depends(who)):
    _check_uuid(uuid)
    if n < 0:
        raise HTTPException(400, 'zły numer kawałka')
    f = q('SELECT * FROM files WHERE uuid=?', (uuid,), one=True)
    if f and f['owner'] != name:
        raise HTTPException(403, 'nie twój plik')
    if f and f['complete']:
        raise HTTPException(409, 'plik już zamknięty')
    data = await request.body()
    if len(data) > CHUNK:
        raise HTTPException(413, f'kawałek większy niż {CHUNK}')
    if used_bytes() + len(data) > MAX_BYTES:
        raise HTTPException(507, 'pośrednik pełny')
    if not f:
        q('INSERT OR IGNORE INTO files(uuid, owner, created) VALUES (?,?,?)', (uuid, name, time.time()))
    p = _part(uuid)
    with open(p, 'r+b' if p.exists() else 'wb') as fh:
        fh.seek(n * CHUNK)
        fh.write(data)
    q('INSERT OR REPLACE INTO chunks(uuid, n, size) VALUES (?,?,?)', (uuid, n, len(data)))
    return {'ok': True}


@app.post('/files/{uuid}/complete')
async def complete(uuid: str, request: Request, name: str = Depends(who)):
    _check_uuid(uuid)
    body = await request.json()
    size, sha = int(body.get('size', -1)), str(body.get('sha256', '')).lower()
    f = q('SELECT * FROM files WHERE uuid=?', (uuid,), one=True)
    if not f:
        if size != 0:
            raise HTTPException(404, 'brak pliku')
        q('INSERT INTO files(uuid, owner, created) VALUES (?,?,?)', (uuid, name, time.time()))
        _part(uuid).write_bytes(b'')
        f = q('SELECT * FROM files WHERE uuid=?', (uuid,), one=True)
    if f['owner'] != name:
        raise HTTPException(403, 'nie twój plik')
    if f['complete']:
        return {'ok': True}
    need = (size + CHUNK - 1) // CHUNK
    have = {r['n'] for r in q('SELECT n FROM chunks WHERE uuid=?', (uuid,))}
    missing = [i for i in range(need) if i not in have]
    if missing:
        raise HTTPException(409, {'missing': missing})
    p = _part(uuid)
    if p.stat().st_size != size:
        raise HTTPException(409, f'rozmiar {p.stat().st_size} != {size}')
    h = hashlib.sha256()
    with open(p, 'rb') as fh:
        for block in iter(lambda: fh.read(1024 * 1024), b''):
            h.update(block)
    if h.hexdigest() != sha:
        _delete_file(uuid)
        raise HTTPException(422, 'sha256 się nie zgadza — wyślij jeszcze raz')
    p.replace(_final(uuid))
    q('UPDATE files SET complete=1, size=?, sha256=? WHERE uuid=?', (size, sha, uuid))
    q('DELETE FROM chunks WHERE uuid=?', (uuid,))
    return {'ok': True}


@app.get('/files/{uuid}')
def get_file(uuid: str, range: str | None = Header(default=None), name: str = Depends(who)):
    _check_uuid(uuid)
    f = q('SELECT * FROM files WHERE uuid=? AND complete=1', (uuid,), one=True)
    path = _final(uuid)
    if not f or not path.exists():
        raise HTTPException(404, 'plik wygasł albo jeszcze nie doszedł')
    size = f['size']
    start, end, status = 0, size - 1, 200
    if range:
        m = re.match(r'bytes=(\d*)-(\d*)$', range.strip())
        if not m:
            raise HTTPException(416, 'zły Range')
        if m.group(1):
            start = int(m.group(1))
            if m.group(2):
                end = min(int(m.group(2)), size - 1)
        elif m.group(2):  # bytes=-N
            start = max(0, size - int(m.group(2)))
        if start > end or start >= size:
            return Response(status_code=416, headers={'Content-Range': f'bytes */{size}'})
        status = 206

    def stream():
        with open(path, 'rb') as fh:
            fh.seek(start)
            left = end - start + 1
            while left > 0:
                block = fh.read(min(1024 * 1024, left))
                if not block:
                    break
                left -= len(block)
                yield block

    headers = {'Content-Length': str(end - start + 1), 'Accept-Ranges': 'bytes',
               'X-Sha256': f['sha256'] or '', 'X-Size': str(size)}
    if status == 206:
        headers['Content-Range'] = f'bytes {start}-{end}/{size}'
    return StreamingResponse(stream(), status_code=status, headers=headers,
                             media_type='application/octet-stream')


@app.post('/files/{uuid}/ack')
def ack(uuid: str, name: str = Depends(who)):
    """Odbiorca ma plik u siebie → kasujemy (dla dwóch osób wystarczy jedno potwierdzenie)."""
    _check_uuid(uuid)
    f = q('SELECT * FROM files WHERE uuid=?', (uuid,), one=True)
    if not f:
        return {'ok': True}
    if f['owner'] == name:
        raise HTTPException(400, 'potwierdza odbiorca, nie nadawca')
    _delete_file(uuid)
    return {'ok': True}
