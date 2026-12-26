from django.contrib.auth import get_user_model
from django.db import models

from apps.songs.models import Song

User = get_user_model()


class PracticeSession(models.Model):
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name='practice_sessions')
    song = models.ForeignKey(Song, on_delete=models.CASCADE, related_name='practice_sessions')
    started_at = models.DateTimeField(auto_now_add=True)
    ended_at = models.DateTimeField(null=True, blank=True)
    duration_seconds = models.PositiveIntegerField(null=True, blank=True)
    bpm_percent = models.FloatField(null=True, blank=True)
    total_bars = models.PositiveIntegerField(null=True, blank=True)

    class Meta:
        ordering = ['-started_at']

    def __str__(self):
        return f'{self.user} – {self.song} @ {self.started_at:%Y-%m-%d}'


class LoopEvent(models.Model):
    session = models.ForeignKey(
        PracticeSession, on_delete=models.CASCADE, related_name='loop_events'
    )
    measure_start = models.PositiveIntegerField()
    measure_end = models.PositiveIntegerField()
    loop_count = models.PositiveIntegerField(default=1)

    class Meta:
        ordering = ['measure_start']


class SavedLoop(models.Model):
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name='saved_loops')
    song = models.ForeignKey(Song, on_delete=models.CASCADE, related_name='saved_loops')
    name = models.CharField(max_length=100)
    measure_start = models.PositiveIntegerField()
    measure_end = models.PositiveIntegerField()
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['measure_start', 'name']

    def __str__(self):
        return f'{self.name} ({self.measure_start}–{self.measure_end})'


class BarNote(models.Model):
    """Krótka notatka przypięta do taktu — jedna na takt (per user + utwór)."""
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name='bar_notes')
    song = models.ForeignKey(Song, on_delete=models.CASCADE, related_name='bar_notes')
    measure = models.PositiveIntegerField()
    text = models.CharField(max_length=200)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['measure']
        constraints = [
            models.UniqueConstraint(fields=['user', 'song', 'measure'], name='uniq_bar_note'),
        ]

    def __str__(self):
        return f'{self.song} t.{self.measure}: {self.text[:30]}'


def recording_upload_path(instance, filename):
    return f'recordings/{instance.user_id}/{instance.song_id}/{filename}'


class Recording(models.Model):
    FORMAT_WEBM = 'webm'
    FORMAT_WAV = 'wav'
    FORMAT_CHOICES = [
        (FORMAT_WEBM, 'WebM/Opus'),
        (FORMAT_WAV, 'WAV'),
    ]

    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name='recordings')
    song = models.ForeignKey(Song, on_delete=models.CASCADE, related_name='recordings')
    file = models.FileField(upload_to=recording_upload_path)
    format = models.CharField(max_length=8, choices=FORMAT_CHOICES, default=FORMAT_WEBM)
    mime_type = models.CharField(max_length=64, blank=True)
    duration_seconds = models.FloatField(null=True, blank=True)
    size_bytes = models.PositiveIntegerField(null=True, blank=True)
    bpm_percent = models.FloatField(null=True, blank=True)
    name = models.CharField(max_length=100, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-created_at']

    def __str__(self):
        return f'{self.user} – {self.song} ({self.created_at:%Y-%m-%d %H:%M})'


# ── Dziennik gry ──────────────────────────────────────────────────────────────

class JournalEntry(models.Model):
    """Jeden dzień w dzienniku. Tworzony sam przy pierwszym take'u/pozycji dnia."""
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name='journal_entries')
    date = models.DateField()
    title = models.CharField(max_length=120, blank=True)
    notes = models.TextField(blank=True)
    mood = models.PositiveSmallIntegerField(null=True, blank=True)    # 1–5
    energy = models.PositiveSmallIntegerField(null=True, blank=True)  # 1–5
    tags = models.CharField(max_length=200, blank=True)               # po przecinku
    minutes_override = models.PositiveIntegerField(null=True, blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-date']
        constraints = [
            models.UniqueConstraint(fields=['user', 'date'], name='uniq_journal_day'),
        ]

    def __str__(self):
        return f'{self.user} – {self.date}'


class Exercise(models.Model):
    CATEGORY_CHOICES = [
        ('technika', 'Technika'),
        ('utwor', 'Utwór'),
        ('improwizacja', 'Improwizacja'),
        ('teoria', 'Teoria'),
        ('inne', 'Inne'),
    ]

    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name='exercises')
    name = models.CharField(max_length=100)
    category = models.CharField(max_length=16, choices=CATEGORY_CHOICES, default='technika')
    archived = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['name']
        constraints = [
            models.UniqueConstraint(fields=['user', 'name'], name='uniq_exercise_name'),
        ]

    def __str__(self):
        return self.name


class JournalItem(models.Model):
    """Co ćwiczyłem danego dnia: ćwiczenie albo utwór, tempo, minuty."""
    entry = models.ForeignKey(JournalEntry, on_delete=models.CASCADE, related_name='items')
    exercise = models.ForeignKey(
        Exercise, on_delete=models.SET_NULL, null=True, blank=True, related_name='items'
    )
    song = models.ForeignKey(
        Song, on_delete=models.SET_NULL, null=True, blank=True, related_name='journal_items'
    )
    bpm = models.PositiveSmallIntegerField(null=True, blank=True)
    minutes = models.PositiveSmallIntegerField(null=True, blank=True)
    note = models.CharField(max_length=300, blank=True)
    position = models.PositiveSmallIntegerField(default=0)

    class Meta:
        ordering = ['position', 'id']


def take_upload_path(instance, filename):
    return f'takes/{instance.user_id}/{instance.created_at:%Y-%m}/{filename}'


class VideoTake(models.Model):
    """Nagranie: obraz z przeglądarki (kamera iPhone/Camo) + WAV z wtyczki w Element."""
    STATUS_RECORDING = 'recording'
    STATUS_PROCESSING = 'processing'
    STATUS_READY = 'ready'
    STATUS_FAILED = 'failed'
    STATUS_CHOICES = [
        (STATUS_RECORDING, 'Nagrywanie'),
        (STATUS_PROCESSING, 'Przetwarzanie'),
        (STATUS_READY, 'Gotowe'),
        (STATUS_FAILED, 'Błąd'),
    ]

    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name='video_takes')
    entry = models.ForeignKey(
        JournalEntry, on_delete=models.SET_NULL, null=True, blank=True, related_name='takes'
    )
    song = models.ForeignKey(
        Song, on_delete=models.SET_NULL, null=True, blank=True, related_name='video_takes'
    )
    title = models.CharField(max_length=120, blank=True)
    status = models.CharField(max_length=12, choices=STATUS_CHOICES, default=STATUS_RECORDING)
    # Czy w chwili startu był ktoś, kto dośle swój kawałek (wtyczka → WAV, przeglądarka → obraz).
    expects_audio = models.BooleanField(default=False)
    expects_video = models.BooleanField(default=False)
    # Instancje wtyczki online przy starcie (id) — każda dośle swoją ścieżkę (TakeAudioTrack)
    expected_tracks = models.JSONField(default=list, blank=True)
    error = models.TextField(blank=True)

    audio_file = models.FileField(upload_to=take_upload_path, blank=True)
    video_raw = models.FileField(upload_to=take_upload_path, blank=True)   # z przeglądarki
    video_file = models.FileField(upload_to=take_upload_path, blank=True)
    thumbnail = models.FileField(upload_to=take_upload_path, blank=True)
    # Ostatni eksport: obraz + wybrana ścieżka wtyczki + dźwięk tabu (solo/podkład)
    render_file = models.FileField(upload_to=take_upload_path, blank=True)

    duration_seconds = models.FloatField(null=True, blank=True)
    sample_rate = models.PositiveIntegerField(null=True, blank=True)
    # Czasy zegarowe (epoch ms) pierwszej próbki audio / pierwszej klatki wideo
    audio_started_at = models.FloatField(null=True, blank=True)
    video_started_at = models.FloatField(null=True, blank=True)
    av_offset_ms = models.IntegerField(default=0)
    # Ile ucięto z początku sklejonego MP4 (AUTO-REC: klip zaczyna się, gdy rusza tab — bez odliczania)
    trim_start_ms = models.FloatField(default=0)

    # Fragment taba nagrany w tym take'u (AUTO-REC z playera). Pusty dla REC z dziennika.
    measure_start = models.PositiveIntegerField(null=True, blank=True)
    measure_end = models.PositiveIntegerField(null=True, blank=True)
    loop = models.BooleanField(default=False)
    bpm = models.PositiveIntegerField(null=True, blank=True)
    track_index = models.SmallIntegerField(null=True, blank=True)   # null = wszystkie ścieżki
    # Co grał tab podczas take'a: 'solo' (tylko track_index), 'backing' (bez niego), 'all'
    tab_mix = models.CharField(max_length=8, blank=True)
    # [[epoch_ms, tick, playing 0/1, speed], ...] — pozycja w tabie w czasie (zegar przeglądarki)
    tab_timeline = models.JSONField(default=list, blank=True)
    # Coop duet: uid take'a kolegi (PeerTake), który grał pod tabem w trakcie nagrania
    duet_with = models.CharField(max_length=32, blank=True)

    rating = models.PositiveSmallIntegerField(null=True, blank=True)  # 1–5
    note = models.TextField(blank=True)
    created_at = models.DateTimeField()

    class Meta:
        ordering = ['-created_at']

    def __str__(self):
        return f'{self.user} – take {self.created_at:%Y-%m-%d %H:%M} ({self.status})'

    def waiting_for(self) -> list[str]:
        """Brakujące kawałki: 'audio' (któraś oczekiwana instancja wtyczki) / 'video' (przeglądarka)."""
        out = []
        if self.expected_tracks:
            have = set(self.tracks.values_list('instance', flat=True))
            if set(self.expected_tracks) - have:
                out.append('audio')
        elif self.expects_audio and not self.audio_file:
            out.append('audio')
        if self.expects_video and not self.video_raw:
            out.append('video')
        return out


class TakeAudioTrack(models.Model):
    """Ścieżka z jednej instancji wtyczki (np. DI przed TONE3000, Amp za nim).

    Główna ścieżka jest też w VideoTake.audio_file (ten sam plik) — ona idzie do MP4.
    Inną można odsłuchać z obrazem: wersja MP4 sklejana na żądanie (variant_file).
    """
    take = models.ForeignKey(VideoTake, on_delete=models.CASCADE, related_name='tracks')
    instance = models.CharField(max_length=64, blank=True)   # '' = stara wtyczka (jedna instancja)
    label = models.CharField(max_length=40, blank=True)
    is_main = models.BooleanField(default=True)
    file = models.FileField(upload_to='takes/tracks/%Y-%m/')
    started_at = models.FloatField(null=True, blank=True)    # epoch ms pierwszej próbki
    sample_rate = models.PositiveIntegerField(null=True, blank=True)
    duration_seconds = models.FloatField(null=True, blank=True)
    variant_file = models.FileField(upload_to='takes/tracks/%Y-%m/', blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-is_main', 'created_at']
        unique_together = [('take', 'instance')]

    def __str__(self):
        return f'take {self.take_id} – {self.label or self.instance or "wtyczka"}'


class CaptureSettings(models.Model):
    """Ustawienia nagrywania per user (na razie tylko domyślne przesunięcie A/V)."""
    user = models.OneToOneField(User, on_delete=models.CASCADE, related_name='capture_settings')
    default_av_offset_ms = models.IntegerField(default=0)

    @classmethod
    def for_user(cls, user):
        from django.conf import settings as dj
        obj, _ = cls.objects.get_or_create(
            user=user, defaults={'default_av_offset_ms': dj.CAPTURE['DEFAULT_AV_OFFSET_MS']}
        )
        return obj
