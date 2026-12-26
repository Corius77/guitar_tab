"""Klient relaya (relay/app.py). Cienka warstwa — podmiana pośrednika (R2, Oracle…) = ten plik."""
import hashlib
import os
from pathlib import Path

import requests

TIMEOUT = (10, 120)   # (połączenie, odczyt) — kawałek 32 MB przez domowe łącze trwa


class RelayError(Exception):
    def __init__(self, msg, status=None):
        super().__init__(msg)
        self.status = status


class RelayGone(RelayError):
    """Pliku nie ma na relayu (wygasł po TTL albo już potwierdzony)."""


def sha256_file(path) -> str:
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for block in iter(lambda: f.read(1024 * 1024), b''):
            h.update(block)
    return h.hexdigest()


class RelayClient:
    def __init__(self, url: str, token: str):
        self.url = url.rstrip('/')
        self.s = requests.Session()
        self.s.headers['Authorization'] = f'Bearer {token}'
        self.chunk = None

    def _req(self, method, path, **kw):
        kw.setdefault('timeout', TIMEOUT)
        try:
            r = self.s.request(method, self.url + path, **kw)
        except requests.RequestException as e:
            raise RelayError(f'relay nie odpowiada: {e}')
        if r.status_code >= 400:
            try:
                detail = r.json().get('detail')
            except ValueError:
                detail = r.text[:200]
            cls = RelayGone if r.status_code == 404 and path.startswith('/files/') else RelayError
            raise cls(f'relay {r.status_code}: {detail}', r.status_code)
        return r

    def me(self) -> dict:
        data = self._req('GET', '/me').json()
        self.chunk = data.get('chunk') or self.chunk
        return data

    def push_event(self, body: dict) -> int:
        return self._req('POST', '/events', json=body).json()['seq']

    def events(self, after: int, limit: int = 200) -> list[dict]:
        return self._req('GET', '/events', params={'after': after, 'limit': limit}).json()['events']

    def upload(self, uuid: str, path, size: int, sha: str):
        """Wysyła plik w kawałkach; przerwany upload dosyła tylko brakujące kawałki."""
        if self.chunk is None:
            self.me()
        chunk = self.chunk
        st = self._req('GET', f'/files/{uuid}/status').json()
        if st.get('complete'):
            return
        have = set(st.get('chunks') or [])
        need = (size + chunk - 1) // chunk
        with open(path, 'rb') as f:
            for n in range(need):
                if n in have:
                    continue
                f.seek(n * chunk)
                self._req('PUT', f'/files/{uuid}/chunks/{n}', data=f.read(chunk),
                          headers={'Content-Type': 'application/octet-stream'})
        self._req('POST', f'/files/{uuid}/complete', json={'size': size, 'sha256': sha})

    def download(self, uuid: str, dest: Path, size: int, sha: str):
        """Ściąga do dest (z .part i Range — przerwane pobieranie leci dalej), sprawdza sha256."""
        dest = Path(dest)
        dest.parent.mkdir(parents=True, exist_ok=True)
        part = dest.with_name(dest.name + '.part')
        have = part.stat().st_size if part.exists() else 0
        if have > size:
            part.unlink()
            have = 0
        if have < size or size == 0:
            headers = {'Range': f'bytes={have}-'} if have else {}
            r = self._req('GET', f'/files/{uuid}', headers=headers, stream=True)
            mode = 'ab' if have and r.status_code == 206 else 'wb'
            with open(part, mode) as f:
                for block in r.iter_content(1024 * 1024):
                    f.write(block)
        if sha and sha256_file(part) != sha:
            part.unlink(missing_ok=True)
            raise RelayError('pobrany plik ma zły sha256 — spróbuję jeszcze raz')
        os.replace(part, dest)

    def ack(self, uuid: str):
        self._req('POST', f'/files/{uuid}/ack')
