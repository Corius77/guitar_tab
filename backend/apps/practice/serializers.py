from rest_framework import serializers

from .models import (
    TakeAudioTrack,
    BarNote, Exercise, JournalEntry, JournalItem, LoopEvent, PracticeSession,
    Recording, SavedLoop, VideoTake,
)


class LoopEventSerializer(serializers.ModelSerializer):
    class Meta:
        model = LoopEvent
        fields = ['measure_start', 'measure_end', 'loop_count']


class StartSessionSerializer(serializers.ModelSerializer):
    class Meta:
        model = PracticeSession
        fields = ['id', 'song', 'started_at']
        read_only_fields = ['id', 'started_at']


class EndSessionSerializer(serializers.Serializer):
    ended_at = serializers.DateTimeField()
    bpm_percent = serializers.FloatField(required=False, allow_null=True)
    total_bars = serializers.IntegerField(required=False, allow_null=True, min_value=1)
    loop_events = LoopEventSerializer(many=True, required=False, default=list)


class SavedLoopSerializer(serializers.ModelSerializer):
    class Meta:
        model = SavedLoop
        fields = ['id', 'name', 'measure_start', 'measure_end', 'created_at']
        read_only_fields = ['id', 'created_at']


class BarNoteSerializer(serializers.ModelSerializer):
    class Meta:
        model = BarNote
        fields = ['measure', 'text', 'updated_at']
        read_only_fields = ['measure', 'updated_at']


class RecordingSerializer(serializers.ModelSerializer):
    file_url = serializers.SerializerMethodField()

    class Meta:
        model = Recording
        fields = [
            'id', 'file', 'file_url', 'format', 'mime_type',
            'duration_seconds', 'size_bytes', 'bpm_percent',
            'name', 'created_at',
        ]
        read_only_fields = ['id', 'file_url', 'created_at']
        extra_kwargs = {
            'file': {'write_only': True},
        }

    def get_file_url(self, obj):
        if not obj.file:
            return None
        request = self.context.get('request')
        url = obj.file.url
        return request.build_absolute_uri(url) if request else url


def _abs_url(request, f):
    if not f:
        return None
    url = f.url
    return request.build_absolute_uri(url) if request else url


class ExerciseSerializer(serializers.ModelSerializer):
    class Meta:
        model = Exercise
        fields = ['id', 'name', 'category', 'archived', 'created_at']
        read_only_fields = ['id', 'created_at']


class JournalItemSerializer(serializers.ModelSerializer):
    exercise_name = serializers.CharField(source='exercise.name', read_only=True, default=None)
    song_title = serializers.CharField(source='song.title', read_only=True, default=None)

    class Meta:
        model = JournalItem
        fields = [
            'id', 'exercise', 'exercise_name', 'song', 'song_title',
            'bpm', 'minutes', 'note', 'position',
        ]
        read_only_fields = ['id']

    def validate_exercise(self, value):
        user = self.context['request'].user
        if value is not None and value.user_id != user.id:
            raise serializers.ValidationError('Nie twoje ćwiczenie.')
        return value


class VideoTakeSerializer(serializers.ModelSerializer):
    video_url = serializers.SerializerMethodField()
    audio_url = serializers.SerializerMethodField()
    thumbnail_url = serializers.SerializerMethodField()
    has_raw_video = serializers.SerializerMethodField()
    waiting_for = serializers.SerializerMethodField()
    song_title = serializers.CharField(source='song.title', read_only=True, default=None)
    song_artist = serializers.CharField(source='song.artist', read_only=True, default=None)
    song_file_url = serializers.SerializerMethodField()
    media_started_at = serializers.SerializerMethodField()
    tracks = serializers.SerializerMethodField()
    render_url = serializers.SerializerMethodField()

    class Meta:
        model = VideoTake
        fields = [
            'id', 'title', 'status', 'error', 'song', 'song_title', 'song_artist', 'song_file_url',
            'video_url', 'audio_url', 'thumbnail_url', 'has_raw_video', 'waiting_for',
            'duration_seconds', 'sample_rate', 'av_offset_ms',
            'measure_start', 'measure_end', 'loop', 'bpm', 'track_index', 'tab_mix', 'tab_timeline', 'render_url',
            'media_started_at', 'tracks', 'duet_with',
            'rating', 'note', 'created_at',
        ]
        read_only_fields = [
            'id', 'status', 'error', 'video_url', 'audio_url', 'thumbnail_url',
            'has_raw_video', 'waiting_for', 'duration_seconds', 'sample_rate', 'created_at',
            'song_file_url', 'media_started_at', 'tracks', 'render_url',
        ]

    def get_song_file_url(self, obj):
        return _abs_url(self.context.get('request'), obj.song.tab_file) if obj.song else None

    def get_media_started_at(self, obj):
        from .capture import media_t0_epoch
        return media_t0_epoch(obj)

    def validate_tab_timeline(self, value):
        if not isinstance(value, list) or len(value) > 50000:
            raise serializers.ValidationError('Lista punktów (max 50k).')
        for p in value:
            if not isinstance(p, list) or len(p) != 4 or not all(isinstance(x, (int, float)) for x in p):
                raise serializers.ValidationError('Punkt = [epoch_ms, tick, playing, speed].')
        return value

    def get_video_url(self, obj):
        return _abs_url(self.context.get('request'), obj.video_file)

    def get_audio_url(self, obj):
        return _abs_url(self.context.get('request'), obj.audio_file)

    def get_thumbnail_url(self, obj):
        return _abs_url(self.context.get('request'), obj.thumbnail)

    def get_has_raw_video(self, obj):
        return bool(obj.video_raw)

    def get_waiting_for(self, obj):
        # Tylko gdy take czeka na kawałek ('audio' z wtyczki / 'video' z przeglądarki)
        if obj.status != obj.STATUS_PROCESSING:
            return []
        return obj.waiting_for()

    def get_render_url(self, obj):
        return _abs_url(self.context.get('request'), obj.render_file) if obj.render_file else None

    def get_tracks(self, obj):
        req = self.context.get('request')
        main = obj.audio_file.name if obj.audio_file else None
        return [{
            'id': t.id, 'label': t.label or 'wtyczka', 'is_main': t.file.name == main,
            'url': _abs_url(req, t.file), 'duration_seconds': t.duration_seconds,
            'variant_url': _abs_url(req, t.variant_file) if t.variant_file else None,
        } for t in obj.tracks.all()]

    def validate_rating(self, value):
        if value is not None and not 1 <= value <= 5:
            raise serializers.ValidationError('Ocena 1–5.')
        return value


class JournalEntrySerializer(serializers.ModelSerializer):
    class Meta:
        model = JournalEntry
        fields = ['date', 'title', 'notes', 'mood', 'energy', 'tags', 'minutes_override', 'updated_at']
        read_only_fields = ['date', 'updated_at']

    def _check_scale(self, value):
        if value is not None and not 1 <= value <= 5:
            raise serializers.ValidationError('Skala 1–5.')
        return value

    validate_mood = _check_scale
    validate_energy = _check_scale
