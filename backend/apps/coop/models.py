"""Coop: wymiana z kolegą przez relay (relay/app.py na Raspberry Pi).

Każda instancja apki wrzuca swoje zdarzenia do relaya (OutboxEvent = lokalna kolejka,
działa też bez sieci) i ściąga zdarzenia kolegi (kursor w CoopState). To, co przyszło od
kolegi, trzymamy osobno (Peer*), żeby nie mieszało się z moimi statystykami.
"""
from django.db import models
from django.utils import timezone


class CoopState(models.Model):
    """Jeden wiersz (pk=1): kursor relaya i ostatni stan synchronizacji."""
    cursor = models.BigIntegerField(default=0)          # ostatni pobrany seq z relaya
    me = models.CharField(max_length=50, blank=True)    # moja nazwa wg relaya (z tokenu)
    last_sync_at = models.DateTimeField(null=True, blank=True)
    last_ok_at = models.DateTimeField(null=True, blank=True)
    last_error = models.TextField(blank=True)
    relay_used = models.BigIntegerField(null=True, blank=True)
    relay_max = models.BigIntegerField(null=True, blank=True)

    @classmethod
    def get(cls):
        return cls.objects.get_or_create(pk=1)[0]


class OutboxEvent(models.Model):
    PENDING, SENT, FAILED = 'pending', 'sent', 'failed'
    type = models.CharField(max_length=40)
    data = models.JSONField(default=dict)
    # [{uuid, path (absolutna), name, size, sha256}] — wysyłane przed zdarzeniem
    files = models.JSONField(default=list, blank=True)
    status = models.CharField(max_length=10, default=PENDING, db_index=True)
    attempts = models.PositiveIntegerField(default=0)
    last_error = models.TextField(blank=True)
    relay_seq = models.BigIntegerField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    sent_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ['id']

    def __str__(self):
        return f'{self.type} #{self.pk} ({self.status})'


class PushedSnapshot(models.Model):
    """Co już wysłaliśmy (klucz → skrót treści) — zdarzenie idzie tylko, gdy coś się zmieniło."""
    key = models.CharField(max_length=200, unique=True)
    digest = models.CharField(max_length=64)
    updated_at = models.DateTimeField(auto_now=True)


class PeerFile(models.Model):
    """Plik od kolegi (tab, później nagrania): ściągany z relaya, potem potwierdzany (ack)."""
    PENDING, DONE, EXPIRED, FAILED = 'pending', 'done', 'expired', 'failed'
    uuid = models.CharField(max_length=32, unique=True)
    peer = models.CharField(max_length=50)
    name = models.CharField(max_length=255)
    size = models.BigIntegerField(default=0)
    sha256 = models.CharField(max_length=64, blank=True)
    path = models.CharField(max_length=500, blank=True)  # względem MEDIA_ROOT
    status = models.CharField(max_length=10, default=PENDING, db_index=True)
    error = models.TextField(blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        return f'{self.peer}: {self.name} ({self.status})'


class PeerDaySummary(models.Model):
    peer = models.CharField(max_length=50)
    date = models.DateField()
    minutes = models.PositiveIntegerField(default=0)
    sessions = models.PositiveIntegerField(default=0)
    takes = models.PositiveIntegerField(default=0)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-date']
        constraints = [models.UniqueConstraint(fields=['peer', 'date'], name='uniq_peer_day')]


class PeerSongProgress(models.Model):
    """Postęp kolegi na utworze — utwór poznajemy po sha256 pliku tabu (Song.tab_sha256)."""
    peer = models.CharField(max_length=50)
    song_sha = models.CharField(max_length=64, db_index=True)
    title = models.CharField(max_length=255, blank=True)
    artist = models.CharField(max_length=255, blank=True)
    total_bars = models.PositiveIntegerField(null=True, blank=True)
    bar_plays = models.JSONField(default=dict)        # {"takt": ile razy grany}
    total_seconds = models.PositiveIntegerField(default=0)
    sessions = models.PositiveIntegerField(default=0)
    best_bpm_percent = models.FloatField(null=True, blank=True)
    last_practiced = models.DateTimeField(null=True, blank=True)
    file = models.ForeignKey(PeerFile, null=True, blank=True, on_delete=models.SET_NULL)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-last_practiced']
        constraints = [models.UniqueConstraint(fields=['peer', 'song_sha'], name='uniq_peer_song')]


# ── Etap 2: take'i, komentarze, wyzwania ─────────────────────────────────────
# Wspólne id (uid, uuid4 hex) nadaje ten, kto obiekt tworzy — tak samo po obu stronach.
# author/player '' = ja (nazwa z relaya może się pojawić dopiero po pierwszym syncu).

class SharedTake(models.Model):
    """Mój take udostępniony koledze."""
    take = models.OneToOneField('practice.VideoTake', on_delete=models.CASCADE, related_name='coop_share')
    uid = models.CharField(max_length=32, unique=True)
    shared_at = models.DateTimeField(auto_now=True)

    def __str__(self):
        return f'take {self.take_id} → {self.uid}'


class PeerTake(models.Model):
    """Take kolegi (kopia lokalna). Pliki ściągane jak taby (PeerFile)."""
    uid = models.CharField(max_length=32, unique=True)
    peer = models.CharField(max_length=50)
    song_sha = models.CharField(max_length=64, blank=True, db_index=True)
    song_title = models.CharField(max_length=255, blank=True)
    song_artist = models.CharField(max_length=255, blank=True)
    title = models.CharField(max_length=120, blank=True)
    measure_start = models.PositiveIntegerField(null=True, blank=True)
    measure_end = models.PositiveIntegerField(null=True, blank=True)
    loop = models.BooleanField(default=False)
    bpm = models.PositiveIntegerField(null=True, blank=True)
    track_index = models.SmallIntegerField(null=True, blank=True)
    tab_mix = models.CharField(max_length=8, blank=True)
    tab_timeline = models.JSONField(default=list, blank=True)
    media_started_at = models.FloatField(null=True, blank=True)   # epoch ms dla t=0 MP4
    audio_started_at = models.FloatField(null=True, blank=True)   # epoch ms pierwszej próbki WAV
    duration_seconds = models.FloatField(null=True, blank=True)
    note = models.TextField(blank=True)
    duet_with = models.CharField(max_length=32, blank=True)      # uid take'a, pod który grał (mój albo jego)
    recorded_at = models.DateTimeField(null=True, blank=True)
    video = models.ForeignKey(PeerFile, null=True, blank=True, on_delete=models.SET_NULL, related_name='+')
    audio = models.ForeignKey(PeerFile, null=True, blank=True, on_delete=models.SET_NULL, related_name='+')
    thumb = models.ForeignKey(PeerFile, null=True, blank=True, on_delete=models.SET_NULL, related_name='+')
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-recorded_at']

    def __str__(self):
        return f'{self.peer}: {self.song_title} t.{self.measure_start}-{self.measure_end}'


class TakeComment(models.Model):
    uid = models.CharField(max_length=32, unique=True)
    take_uid = models.CharField(max_length=32, db_index=True)   # SharedTake.uid albo PeerTake.uid
    author = models.CharField(max_length=50, blank=True)        # '' = ja
    text = models.TextField()
    t_seconds = models.FloatField(null=True, blank=True)        # miejsce w wideo
    created_at = models.DateTimeField()

    class Meta:
        ordering = ['created_at']


class Challenge(models.Model):
    """Wyzwanie: fragment utworu w docelowym BPM. Zaliczają je oboje (każdy swój wynik)."""
    uid = models.CharField(max_length=32, unique=True)
    author = models.CharField(max_length=50, blank=True)        # '' = ja
    song_sha = models.CharField(max_length=64, db_index=True)
    song_title = models.CharField(max_length=255, blank=True)
    song_artist = models.CharField(max_length=255, blank=True)
    measure_start = models.PositiveIntegerField()
    measure_end = models.PositiveIntegerField()
    target_bpm = models.PositiveIntegerField()
    due = models.DateField(null=True, blank=True)
    note = models.CharField(max_length=300, blank=True)
    closed = models.BooleanField(default=False)
    created_at = models.DateTimeField()

    class Meta:
        ordering = ['closed', '-created_at']


class ChallengeResult(models.Model):
    challenge = models.ForeignKey(Challenge, on_delete=models.CASCADE, related_name='results')
    player = models.CharField(max_length=50, blank=True)        # '' = ja
    bpm = models.PositiveIntegerField()
    take_uid = models.CharField(max_length=32, blank=True)      # gdy take udostępniony
    done_at = models.DateTimeField()

    class Meta:
        constraints = [models.UniqueConstraint(fields=['challenge', 'player'], name='uniq_challenge_player')]


class CoopNews(models.Model):
    """Co przyszło od kolegi (lista nowości i licznik przy „Coop”). Tworzą to handlery w sync.py."""
    TAKE, COMMENT, CHALLENGE, RESULT = 'take', 'comment', 'challenge', 'result'
    kind = models.CharField(max_length=12)
    ref = models.CharField(max_length=32)                       # uid take'a / komentarza / wyzwania
    peer = models.CharField(max_length=50)
    data = models.JSONField(default=dict)                       # to, co pokazuje lista
    created_at = models.DateTimeField(default=timezone.now)     # kiedy dotarło do mnie
    seen_at = models.DateTimeField(null=True, blank=True, db_index=True)

    class Meta:
        ordering = ['-created_at', '-id']
        constraints = [models.UniqueConstraint(fields=['kind', 'ref', 'peer'], name='uniq_coop_news')]

    def __str__(self):
        return f'{self.peer}: {self.kind} {self.ref}'
