"""Uwierzytelnianie pluginu VST3 statycznym tokenem z .env.

Aplikacja jest jednoosobowa — plugin nie loguje się JWT, tylko wysyła
nagłówek X-Plugin-Token i działa jako PLUGIN_USER (albo pierwszy superuser).
"""
import hmac

from django.conf import settings
from django.contrib.auth import get_user_model
from rest_framework import authentication, exceptions


class PluginTokenAuthentication(authentication.BaseAuthentication):
    header = 'HTTP_X_PLUGIN_TOKEN'

    def authenticate(self, request):
        token = request.META.get(self.header)
        if token is None:
            return None  # niech spróbuje JWT
        expected = settings.PLUGIN_TOKEN
        if not expected or not hmac.compare_digest(token, expected):
            raise exceptions.AuthenticationFailed('Zły token pluginu.')

        User = get_user_model()
        if settings.PLUGIN_USER:
            user = User.objects.filter(username=settings.PLUGIN_USER).first()
        else:
            user = User.objects.filter(is_superuser=True).order_by('id').first()
        if user is None:
            raise exceptions.AuthenticationFailed('Brak usera dla pluginu (PLUGIN_USER).')
        return (user, None)

    def authenticate_header(self, request):
        return 'X-Plugin-Token'
