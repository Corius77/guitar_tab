from rest_framework import generics, permissions, status, filters
from rest_framework.parsers import MultiPartParser, FormParser
from rest_framework.response import Response
from rest_framework.views import APIView
from django.db.models.functions import Coalesce
from django_filters.rest_framework import DjangoFilterBackend

from .models import Song, Genre, SongVideo
from .serializers import (
    SongListSerializer, SongDetailSerializer, GenreSerializer, SongVideoSerializer
)
from .filters import SongFilter


class SongListCreateView(generics.ListCreateAPIView):
    # recent_at = ostatnie otwarcie, a dla nigdy nie otwieranych data dodania —
    # świeżo wgrany utwór ląduje na górze, dopóki nie zagra się czegoś innego
    queryset = Song.objects.select_related('genre', 'uploaded_by').annotate(
        recent_at=Coalesce('last_opened_at', 'created_at'),
    )
    filter_backends = [DjangoFilterBackend, filters.SearchFilter, filters.OrderingFilter]
    filterset_class = SongFilter
    search_fields = ['title', 'artist', 'album']
    ordering_fields = ['title', 'artist', 'play_count', 'created_at', 'year', 'recent_at']
    ordering = ['-recent_at']
    parser_classes = [MultiPartParser, FormParser]

    def get_serializer_class(self):
        if self.request.method == 'POST':
            return SongDetailSerializer
        return SongListSerializer

    def get_permissions(self):
        if self.request.method == 'POST':
            return [permissions.IsAuthenticated()]
        return [permissions.AllowAny()]


class SongDetailView(generics.RetrieveUpdateDestroyAPIView):
    queryset = Song.objects.select_related('genre', 'uploaded_by').all()
    serializer_class = SongDetailSerializer
    parser_classes = [MultiPartParser, FormParser]

    def get_permissions(self):
        if self.request.method in permissions.SAFE_METHODS:
            return [permissions.AllowAny()]
        return [permissions.IsAuthenticated()]

    def get_object(self):
        obj = super().get_object()
        # Only the uploader or staff can edit/delete
        if self.request.method not in permissions.SAFE_METHODS:
            if obj.uploaded_by != self.request.user and not self.request.user.is_staff:
                from rest_framework.exceptions import PermissionDenied
                raise PermissionDenied('You do not have permission to modify this song.')
        return obj


class SongPlayView(APIView):
    permission_classes = [permissions.AllowAny]

    def post(self, request, pk):
        try:
            song = Song.objects.get(pk=pk)
        except Song.DoesNotExist:
            return Response({'detail': 'Not found.'}, status=status.HTTP_404_NOT_FOUND)
        song.increment_play_count()
        return Response({'play_count': song.play_count + 1})


class GenreListView(generics.ListCreateAPIView):
    queryset = Genre.objects.all()
    serializer_class = GenreSerializer

    def get_permissions(self):
        if self.request.method == 'POST':
            return [permissions.IsAdminUser()]
        return [permissions.AllowAny()]


class SongVideoCreateView(generics.CreateAPIView):
    queryset = SongVideo.objects.all()
    serializer_class = SongVideoSerializer
    permission_classes = [permissions.IsAuthenticated]

    def perform_create(self, serializer):
        song = serializer.validated_data['song']
        if song.uploaded_by != self.request.user and not self.request.user.is_staff:
            from rest_framework.exceptions import PermissionDenied
            raise PermissionDenied('You cannot add videos to this song.')
        serializer.save()


class SongVideoDeleteView(generics.DestroyAPIView):
    queryset = SongVideo.objects.all()
    serializer_class = SongVideoSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_object(self):
        obj = super().get_object()
        if obj.song.uploaded_by != self.request.user and not self.request.user.is_staff:
            from rest_framework.exceptions import PermissionDenied
            raise PermissionDenied('You cannot delete this video.')
        return obj


class SongVideoUpdateView(generics.UpdateAPIView):
    queryset = SongVideo.objects.all()
    serializer_class = SongVideoSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_object(self):
        obj = super().get_object()
        if obj.song.uploaded_by != self.request.user and not self.request.user.is_staff:
            from rest_framework.exceptions import PermissionDenied
            raise PermissionDenied('You cannot modify this video.')
        return obj


class SongVideoAutoSyncView(APIView):
    """POST: WAV z syntezatora tabu (`tab_audio`) + `bars` (JSON: [{barIndex, barOccurence, tabMs}]).
    Pobiera audio filmu, dopasowuje chroma+DTW, zapisuje sync_points."""
    permission_classes = [permissions.IsAuthenticated]
    parser_classes = [MultiPartParser, FormParser]

    def post(self, request, pk):
        import json
        import tempfile
        from pathlib import Path
        from django.shortcuts import get_object_or_404
        from django.utils import timezone
        from . import backing_sync

        video = get_object_or_404(SongVideo, pk=pk)
        if video.song.uploaded_by != request.user and not request.user.is_staff:
            return Response({'detail': 'Brak uprawnień.'}, status=status.HTTP_403_FORBIDDEN)
        wav = request.FILES.get('tab_audio')
        try:
            bars = json.loads(request.data.get('bars') or '[]')
        except ValueError:
            bars = []
        if not wav or not bars:
            return Response({'detail': 'Brak tab_audio albo bars.'}, status=status.HTTP_400_BAD_REQUEST)
        try:
            video_wav = backing_sync.fetch_audio(video.url)
            with tempfile.TemporaryDirectory() as tmp:
                tab_path = Path(tmp) / 'tab.wav'
                with open(tab_path, 'wb') as f:
                    for chunk in wav.chunks():
                        f.write(chunk)
                points, conf = backing_sync.align(tab_path, video_wav, bars)
        except backing_sync.SyncError as e:
            return Response({'detail': str(e)}, status=status.HTTP_422_UNPROCESSABLE_ENTITY)
        if conf < backing_sync.MIN_CONFIDENCE:
            return Response(
                {'detail': f'Film nie pasuje do tabu (pewność {conf:.0%}).', 'confidence': conf},
                status=status.HTTP_422_UNPROCESSABLE_ENTITY,
            )
        video.sync_points = points
        video.sync_confidence = conf
        video.synced_at = timezone.now()
        video.save(update_fields=['sync_points', 'sync_confidence', 'synced_at'])
        return Response(SongVideoSerializer(video).data)


class SongVideoBackingAudioView(APIView):
    """POST: dociąga audio filmu do odsłuchu (gdy sync był robiony starą wersją, bez kopii)."""
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request, pk):
        from django.shortcuts import get_object_or_404
        from . import backing_sync

        video = get_object_or_404(SongVideo, pk=pk)
        try:
            backing_sync.fetch_audio(video.url)
        except backing_sync.SyncError as e:
            return Response({'detail': str(e)}, status=status.HTTP_422_UNPROCESSABLE_ENTITY)
        return Response(SongVideoSerializer(video).data)


class SongTabFileView(APIView):
    """POST multipart `tab_file` (.gp z edytora w playerze) — podmienia plik tabu.
    Stary plik ląduje w media/songs/backups/{nazwa}-{data}{ext}, nic nie ginie."""
    permission_classes = [permissions.IsAuthenticated]
    parser_classes = [MultiPartParser, FormParser]

    def post(self, request, pk):
        import shutil
        from pathlib import Path
        from django.conf import settings
        from django.shortcuts import get_object_or_404
        from django.utils import timezone

        song = get_object_or_404(Song, pk=pk)
        if song.uploaded_by != request.user and not request.user.is_staff:
            return Response({'detail': 'Brak uprawnień.'}, status=status.HTTP_403_FORBIDDEN)
        f = request.FILES.get('tab_file')
        if not f:
            return Response({'detail': 'Brak pliku tab_file.'}, status=status.HTTP_400_BAD_REQUEST)
        if Path(f.name).suffix.lower() != '.gp':
            return Response({'detail': 'Edytor zapisuje tylko .gp.'}, status=status.HTTP_400_BAD_REQUEST)

        backup = None
        if song.tab_file and Path(song.tab_file.path).is_file():
            old = Path(song.tab_file.path)
            bdir = Path(settings.MEDIA_ROOT) / 'songs' / 'backups'
            bdir.mkdir(parents=True, exist_ok=True)
            stamp = timezone.localtime().strftime('%Y%m%d-%H%M%S')
            dst = bdir / f'{old.stem}-{stamp}{old.suffix}'
            shutil.move(str(old), dst)
            backup = dst.relative_to(Path(settings.MEDIA_ROOT)).as_posix()

        song.tab_file.save(f.name, f, save=False)
        song.tab_sha256 = ''  # nowa treść = nowy hash (liczony w save)
        song.save(update_fields=['tab_file', 'updated_at', 'tab_sha256'])
        data = SongDetailSerializer(song, context={'request': request}).data
        data['backup'] = backup
        return Response(data)
