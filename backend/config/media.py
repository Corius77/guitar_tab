"""Pliki z MEDIA_ROOT w dev, z obsługą Range. django.views.static.serve jej nie ma, więc przeglądarka
nie umie przewinąć niedociągniętego wideo (np. komentarz „0:45” wracał na początek)."""
import re

from django.http import FileResponse, HttpResponse
from django.views.static import serve

_RANGE = re.compile(r'^bytes=(\d*)-(\d*)$')


class _Slice:
    """Kawałek otwartego pliku: od bieżącej pozycji najwyżej `left` bajtów."""

    def __init__(self, f, left):
        self.f, self.left = f, left

    def read(self, n=-1):
        n = self.left if n < 0 else min(n, self.left)
        data = self.f.read(n) if n else b''
        self.left -= len(data)
        return data

    def close(self):
        self.f.close()


def media(request, path, document_root=None):
    res = serve(request, path, document_root=document_root)   # ścieżka, typ, Last-Modified, 304/404
    if not isinstance(res, FileResponse):
        return res
    res['Accept-Ranges'] = 'bytes'
    m = _RANGE.match(request.headers.get('Range', ''))
    if not m or m.groups() == ('', '') or 'If-Range' in request.headers:
        return res
    f = res.file_to_stream
    size = f.seek(0, 2)
    a, b = m.groups()
    start = int(a) if a else max(0, size - int(b))
    end = min(int(b), size - 1) if a and b else size - 1
    if start >= size or start > end:
        res.close()
        return HttpResponse(status=416, headers={'Content-Range': f'bytes */{size}'})
    f.seek(start)
    part = FileResponse(_Slice(f, end - start + 1), status=206, content_type=res['Content-Type'])
    part['Content-Length'] = end - start + 1
    part['Content-Range'] = f'bytes {start}-{end}/{size}'
    part['Accept-Ranges'] = 'bytes'
    if res.has_header('Last-Modified'):
        part['Last-Modified'] = res['Last-Modified']
    return part
