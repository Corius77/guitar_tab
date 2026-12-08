from django.contrib import admin

from .models import (
    Exercise, JournalEntry, JournalItem, LoopEvent, PracticeSession, Recording, TakeAudioTrack, VideoTake,
)


class LoopEventInline(admin.TabularInline):
    model = LoopEvent
    extra = 0
    readonly_fields = ['measure_start', 'measure_end', 'loop_count']


@admin.register(PracticeSession)
class PracticeSessionAdmin(admin.ModelAdmin):
    list_display = ['user', 'song', 'started_at', 'duration_seconds', 'bpm_percent', 'total_bars']
    list_filter = ['user', 'song']
    inlines = [LoopEventInline]
    readonly_fields = ['started_at']


@admin.register(Recording)
class RecordingAdmin(admin.ModelAdmin):
    list_display = ['user', 'song', 'format', 'duration_seconds', 'size_bytes', 'created_at']
    list_filter = ['user', 'song', 'format']
    readonly_fields = ['created_at']


class JournalItemInline(admin.TabularInline):
    model = JournalItem
    extra = 0


@admin.register(JournalEntry)
class JournalEntryAdmin(admin.ModelAdmin):
    list_display = ['user', 'date', 'title', 'mood', 'energy']
    list_filter = ['user']
    inlines = [JournalItemInline]


@admin.register(Exercise)
class ExerciseAdmin(admin.ModelAdmin):
    list_display = ['name', 'category', 'user', 'archived']
    list_filter = ['category', 'archived']


@admin.register(VideoTake)
class VideoTakeAdmin(admin.ModelAdmin):
    list_display = ['id', 'user', 'title', 'status', 'duration_seconds', 'av_offset_ms', 'created_at']
    list_filter = ['status', 'user']


@admin.register(TakeAudioTrack)
class TakeAudioTrackAdmin(admin.ModelAdmin):
    list_display = ['id', 'take', 'label', 'instance', 'is_main', 'duration_seconds', 'created_at']
