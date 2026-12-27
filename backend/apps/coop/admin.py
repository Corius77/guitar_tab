from django.contrib import admin

from .models import CoopNews, CoopState, OutboxEvent, PeerDaySummary, PeerFile, PeerSongProgress, PushedSnapshot


@admin.register(OutboxEvent)
class OutboxEventAdmin(admin.ModelAdmin):
    list_display = ['id', 'type', 'status', 'attempts', 'created_at', 'sent_at', 'last_error']
    list_filter = ['status', 'type']


@admin.register(PeerFile)
class PeerFileAdmin(admin.ModelAdmin):
    list_display = ['peer', 'name', 'size', 'status', 'created_at']
    list_filter = ['status', 'peer']


admin.site.register([CoopNews, CoopState, PushedSnapshot, PeerDaySummary, PeerSongProgress])
