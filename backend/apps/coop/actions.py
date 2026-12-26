"""Moje akcje w coop (udostępnienie take'a, komentarz, wyzwanie) → zdarzenia w kolejce."""
import uuid as uuidlib
from pathlib import Path

from django.utils import timezone

from .models import Challenge, SharedTake, TakeComment
from .sync import enqueue, file_entry


def new_uid() -> str:
    return uuidlib.uuid4().hex


def take_payload(take, uid: str) -> dict:
    from apps.practice.capture import media_t0_epoch
    song = take.song
    return {
        'uid': uid,
        'song_sha': song.tab_sha256 if song else '',
        'song_title': song.title if song else '',
        'song_artist': song.artist if song else '',
        'title': take.title, 'measure_start': take.measure_start, 'measure_end': take.measure_end,
        'loop': take.loop, 'bpm': take.bpm, 'track_index': take.track_index, 'tab_mix': take.tab_mix,
        'tab_timeline': take.tab_timeline or [], 'media_started_at': media_t0_epoch(take),
        'audio_started_at': take.audio_started_at, 'duration_seconds': take.duration_seconds,
        'note': take.note, 'recorded_at': take.created_at.isoformat(),
        # duet: uid take'a kolegi, pod który grałem — u niego to jego własny take (SharedTake.uid)
        'duet_with': take.duet_with,
    }


def share_take(take) -> SharedTake:
    """Udostępnia (albo wysyła ponownie — np. po wygaśnięciu na relayu albo nowym sklejeniu)."""
    if take.status != take.STATUS_READY:
        raise ValueError('Take jeszcze nie jest gotowy.')
    share, _ = SharedTake.objects.get_or_create(take=take, defaults={'uid': new_uid()})
    files = []
    for role, f in (('video', take.video_file), ('audio', take.audio_file), ('thumb', take.thumbnail)):
        if f:
            try:
                if Path(f.path).is_file():
                    files.append(file_entry(f.path, Path(f.name).name, role))
            except (ValueError, NotImplementedError):
                pass
    if not files:
        raise ValueError('Take nie ma plików do wysłania.')
    enqueue('take_share', take_payload(take, share.uid), files=files)
    share.save()   # shared_at = teraz
    return share


def unshare_take(share: SharedTake):
    enqueue('take_unshare', {'uid': share.uid})
    share.delete()


def add_comment(take_uid: str, text: str, t_seconds=None) -> TakeComment:
    c = TakeComment.objects.create(uid=new_uid(), take_uid=take_uid, author='', text=text,
                                   t_seconds=t_seconds, created_at=timezone.now())
    enqueue('comment', {'uid': c.uid, 'take_uid': take_uid, 'text': text, 't': t_seconds,
                        'created_at': c.created_at.isoformat()})
    return c


def delete_comment(c: TakeComment):
    enqueue('comment_delete', {'uid': c.uid})
    c.delete()


def challenge_payload(ch: Challenge) -> dict:
    return {'uid': ch.uid, 'song_sha': ch.song_sha, 'song_title': ch.song_title, 'song_artist': ch.song_artist,
            'measure_start': ch.measure_start, 'measure_end': ch.measure_end, 'target_bpm': ch.target_bpm,
            'due': ch.due.isoformat() if ch.due else None, 'note': ch.note, 'closed': ch.closed,
            'created_at': ch.created_at.isoformat()}


def publish_challenge(ch: Challenge):
    enqueue('challenge', challenge_payload(ch))
