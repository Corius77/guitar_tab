from django.apps import AppConfig


class CoopConfig(AppConfig):
    default_auto_field = 'django.db.models.BigAutoField'
    name = 'apps.coop'
    verbose_name = 'Coop (wymiana z kolegą przez relay)'

    def ready(self):
        from django.db.backends.signals import connection_created
        from django.db.models.signals import pre_delete

        # Sync coop chodzi w wątku obok requestów: WAL (czytanie nie blokuje pisania)
        # i czekanie na zapis zamiast natychmiastowego „database is locked”.
        def sqlite_pragmas(sender, connection, **kwargs):
            if connection.vendor == 'sqlite':
                with connection.cursor() as c:
                    c.execute('PRAGMA journal_mode=WAL')
                    c.execute('PRAGMA busy_timeout=20000')

        connection_created.connect(sqlite_pragmas, dispatch_uid='coop-sqlite-pragmas')

        from apps.practice.models import VideoTake

        def unshare_on_delete(sender, instance, **kwargs):
            from .models import SharedTake
            share = SharedTake.objects.filter(take=instance).first()
            if share:
                from .actions import unshare_take
                unshare_take(share)

        pre_delete.connect(unshare_on_delete, sender=VideoTake, dispatch_uid='coop-unshare-take')
