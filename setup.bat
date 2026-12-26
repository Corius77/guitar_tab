@echo off
setlocal
rem Pierwsza instalacja apki (np. u kolegi do coopa). Bezpieczne do ponownego uruchomienia.
rem Wymaga: Python 3.11+, Node 18+, ffmpeg w PATH (albo FFMPEG_PATH w backend\.env).
cd /d "%~dp0"

echo == Sprawdzam narzedzia ==
where python >nul 2>nul || (echo [BLAD] Brak Pythona w PATH - zainstaluj z python.org i zaznacz "Add to PATH". & goto :fail)
where npm >nul 2>nul || (echo [BLAD] Brak Node/npm w PATH - zainstaluj z nodejs.org. & goto :fail)
where ffmpeg >nul 2>nul || echo [UWAGA] Brak ffmpeg w PATH - nagrania wideo nie beda sie sklejac. Zainstaluj ffmpeg albo wpisz FFMPEG_PATH w backend\.env.

echo.
echo == Backend ==
cd backend
if not exist venv (
  python -m venv venv || goto :fail
)
call venv\Scripts\activate || goto :fail
python -m pip install -q --upgrade pip
pip install -q -r requirements.txt || goto :fail

if not exist .env (
  copy .env.example .env >nul
  rem losowy SECRET_KEY zamiast przykladowego
  python -c "import secrets,re,io;p='.env';s=io.open(p,encoding='utf-8').read();s=re.sub(r'(?m)^SECRET_KEY=.*$','SECRET_KEY='+secrets.token_urlsafe(50),s);io.open(p,'w',encoding='utf-8').write(s)"
  echo Utworzono backend\.env - dopisz COOP_RELAY_URL i COOP_TOKEN, gdy dostaniesz je od wlasciciela relaya.
)

python manage.py migrate || goto :fail
python -c "import os,django;os.environ.setdefault('DJANGO_SETTINGS_MODULE','config.settings');django.setup();from django.contrib.auth import get_user_model as g;raise SystemExit(0 if g().objects.filter(is_superuser=True).exists() else 1)"
if errorlevel 1 (
  echo.
  echo Zaloz swoje konto - login i haslo do apki:
  python manage.py createsuperuser || goto :fail
)
cd ..

echo.
echo == Frontend ==
cd frontend
call npm install --no-fund --no-audit || goto :fail
cd ..

echo.
echo Gotowe. Start: start.bat  (apka: http://localhost:5173)
echo Coop: wpisz w backend\.env COOP_RELAY_URL i COOP_TOKEN, potem zrestartuj backend.
echo Wtyczka VST3: PLUGIN_TOKEN i PLUGIN_USER w backend\.env (README, sekcja o nagrywaniu).
pause
exit /b 0

:fail
echo.
echo Instalacja przerwana - popraw blad powyzej i uruchom setup.bat jeszcze raz.
pause
exit /b 1
