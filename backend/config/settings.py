from pathlib import Path
from datetime import timedelta
from decouple import config

BASE_DIR = Path(__file__).resolve().parent.parent

SECRET_KEY = config('SECRET_KEY')
DEBUG = config('DEBUG', default=False, cast=bool)
ALLOWED_HOSTS = config('ALLOWED_HOSTS', default='localhost').split(',')

INSTALLED_APPS = [
    'django.contrib.admin',
    'django.contrib.auth',
    'django.contrib.contenttypes',
    'django.contrib.sessions',
    'django.contrib.messages',
    'django.contrib.staticfiles',
    # third-party
    'rest_framework',
    'rest_framework_simplejwt',
    'rest_framework_simplejwt.token_blacklist',
    'corsheaders',
    'django_filters',
    # local
    'apps.accounts',
    'apps.songs',
    'apps.practice',
    'apps.coop',
]

MIDDLEWARE = [
    'corsheaders.middleware.CorsMiddleware',
    'django.middleware.security.SecurityMiddleware',
    'django.contrib.sessions.middleware.SessionMiddleware',
    'django.middleware.common.CommonMiddleware',
    'django.middleware.csrf.CsrfViewMiddleware',
    'django.contrib.auth.middleware.AuthenticationMiddleware',
    'django.contrib.messages.middleware.MessageMiddleware',
    'django.middleware.clickjacking.XFrameOptionsMiddleware',
]

ROOT_URLCONF = 'config.urls'

TEMPLATES = [
    {
        'BACKEND': 'django.template.backends.django.DjangoTemplates',
        'DIRS': [],
        'APP_DIRS': True,
        'OPTIONS': {
            'context_processors': [
                'django.template.context_processors.debug',
                'django.template.context_processors.request',
                'django.contrib.auth.context_processors.auth',
                'django.contrib.messages.context_processors.messages',
            ],
        },
    },
]

WSGI_APPLICATION = 'config.wsgi.application'

DATABASES = {
    'default': {
        'ENGINE': config('DB_ENGINE', default='django.db.backends.sqlite3'),
        'NAME': BASE_DIR / config('DB_NAME', default='db.sqlite3'),
    }
}

AUTH_PASSWORD_VALIDATORS = [
    {'NAME': 'django.contrib.auth.password_validation.UserAttributeSimilarityValidator'},
    {'NAME': 'django.contrib.auth.password_validation.MinimumLengthValidator'},
    {'NAME': 'django.contrib.auth.password_validation.CommonPasswordValidator'},
    {'NAME': 'django.contrib.auth.password_validation.NumericPasswordValidator'},
]

LANGUAGE_CODE = 'en-us'
TIME_ZONE = 'UTC'
USE_I18N = True
USE_TZ = True

STATIC_URL = '/static/'
STATIC_ROOT = BASE_DIR / 'staticfiles'

MEDIA_URL = '/media/'
MEDIA_ROOT = Path(config('MEDIA_ROOT', default=str(BASE_DIR / 'media')))  # druga instancja do testów coop = inny katalog

DEFAULT_AUTO_FIELD = 'django.db.models.BigAutoField'
AUTH_USER_MODEL = 'accounts.User'

# ── REST Framework ────────────────────────────────────────────────────────────
REST_FRAMEWORK = {
    'DEFAULT_AUTHENTICATION_CLASSES': (
        'rest_framework_simplejwt.authentication.JWTAuthentication',
    ),
    'DEFAULT_PERMISSION_CLASSES': (
        'rest_framework.permissions.IsAuthenticatedOrReadOnly',
    ),
    'DEFAULT_FILTER_BACKENDS': (
        'django_filters.rest_framework.DjangoFilterBackend',
        'rest_framework.filters.SearchFilter',
        'rest_framework.filters.OrderingFilter',
    ),
    'DEFAULT_PAGINATION_CLASS': 'rest_framework.pagination.PageNumberPagination',
    'PAGE_SIZE': 20,
}

# ── SimpleJWT ─────────────────────────────────────────────────────────────────
# Aplikacja jest do użytku osobistego — długie tokeny, brak rotacji,
# żeby raz zalogowany użytkownik nie musiał logować się ponownie miesiącami.
SIMPLE_JWT = {
    'ACCESS_TOKEN_LIFETIME': timedelta(days=30),
    'REFRESH_TOKEN_LIFETIME': timedelta(days=365 * 5),
    'ROTATE_REFRESH_TOKENS': False,
    'BLACKLIST_AFTER_ROTATION': False,
    'AUTH_HEADER_TYPES': ('Bearer',),
}

# ── CORS ──────────────────────────────────────────────────────────────────────
CORS_ALLOWED_ORIGINS = [
    'http://localhost:5173',
    'http://127.0.0.1:5173',
]
# druga instancja (test coop na :5174) — dopisz w .env: CORS_EXTRA_ORIGINS=http://localhost:5174
CORS_ALLOWED_ORIGINS += [o for o in config('CORS_EXTRA_ORIGINS', default='').split(',') if o]
CORS_ALLOW_CREDENTIALS = True

# ── File upload limits ────────────────────────────────────────────────────────
DATA_UPLOAD_MAX_MEMORY_SIZE = 52428800   # 50 MB
FILE_UPLOAD_MAX_MEMORY_SIZE = 52428800   # 50 MB

ALLOWED_SONG_EXTENSIONS = ['.gp5', '.gpx', '.gp4', '.gp3', '.gp']

# ── Nagrywanie treningów (kamera w przeglądarce + wtyczka VST3) ──────────────────────────────
# Strefa, w której liczymy "dzień" w dzienniku (TIME_ZONE zostaje UTC).
JOURNAL_TZ = config('JOURNAL_TZ', default='Europe/Warsaw')

CAPTURE = {
    # Obraz nagrywa przeglądarka, dźwięk wtyczka — ffmpeg tylko skleja.
    'FFMPEG_PATH': config('FFMPEG_PATH', default='ffmpeg'),
    # Pusty = autowybór przy przekodowaniu VP8/VP9 (nvenc → qsv → amf → libx264)
    'ENCODER': config('CAPTURE_ENCODER', default=''),
    'DEFAULT_AV_OFFSET_MS': config('DEFAULT_AV_OFFSET_MS', default=0, cast=int),
}

# Token dla pluginu (nagłówek X-Plugin-Token). Pusty = plugin wyłączony.
PLUGIN_TOKEN = config('PLUGIN_TOKEN', default='')
# Login usera, jako który działa plugin. Pusty = pierwszy superuser.
PLUGIN_USER = config('PLUGIN_USER', default='')

# ── Coop: wymiana z kolegą przez relay na Raspberry Pi (relay/app.py) ──────────────
# Puste = coop wyłączony. Token = ten, który relay ma w RELAY_TOKENS dla tej instancji.
COOP_RELAY_URL = config('COOP_RELAY_URL', default='')
COOP_TOKEN = config('COOP_TOKEN', default='')
# Login, którego postępy wysyłamy. Pusty = PLUGIN_USER albo pierwszy superuser.
COOP_USER = config('COOP_USER', default='')
COOP_SHARE_PROGRESS = config('COOP_SHARE_PROGRESS', default=True, cast=bool)
