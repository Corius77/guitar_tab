"""Zaliczanie wyzwań: liczone u grającego, z jego take'ów (fragment pokryty, BPM ≥ cel)."""
from django.utils import timezone

from apps.practice.models import VideoTake

from .models import Challenge, ChallengeResult, SharedTake
from .snapshots import coop_user
from .sync import enqueue


def best_take(user, ch: Challenge):
    """Najszybszy gotowy take na tym utworze, który obejmuje cały fragment i ma BPM ≥ cel."""
    return (VideoTake.objects
            .filter(user=user, song__tab_sha256=ch.song_sha, status=VideoTake.STATUS_READY,
                    measure_start__lte=ch.measure_start, measure_end__gte=ch.measure_end,
                    bpm__gte=ch.target_bpm, created_at__gte=ch.created_at)
            .order_by('-bpm', 'created_at').first())


def check_challenges(user=None) -> int:
    user = user or coop_user()
    if not user:
        return 0
    done = 0
    for ch in Challenge.objects.filter(closed=False):
        take = best_take(user, ch)
        if not take:
            continue
        res = ChallengeResult.objects.filter(challenge=ch, player='').first()
        if res and res.bpm >= take.bpm:
            continue
        share = SharedTake.objects.filter(take=take).first()
        res, _ = ChallengeResult.objects.update_or_create(challenge=ch, player='', defaults={
            'bpm': take.bpm, 'take_uid': share.uid if share else '', 'done_at': timezone.now()})
        enqueue('challenge_result', {'challenge_uid': ch.uid, 'bpm': res.bpm, 'take_uid': res.take_uid,
                                     'done_at': res.done_at.isoformat()})
        done += 1
    return done
