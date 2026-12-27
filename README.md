# GuitarTab

A web app for browsing and practicing guitar tablatures — inspired by Songsterr. Supports Guitar Pro files (`.gp`, `.gp3`, `.gp4`, `.gp5`, `.gpx`), renders an interactive score, and automatically tracks your practice progress in the background.

> **Fun project, vibe-coded.** 🎸 A personal app for my own guitar practice, written largely by AI (vibe coding) — no production ambitions, no guarantees, just for fun.

## Screenshots

> *(add screenshots to `docs/` and update the paths below)*

## Features

### Player
- Guitar Pro tab rendering via **alphaTab**
- MIDI playback with SoundFont (Sonivox)
- Tempo (BPM) control — slider, keyboard shortcuts, reset to original
- Master volume control
- **Click metronome** (Web Audio API) — distinct sounds for downbeat vs. weak beats
- **Measure range loop** — type start/end measure numbers, toggle loop
- **Bar notes** — short note pinned to a bar (`N`), shown as a label on the tab
- Keyboard shortcuts (`Space`, `S`, `M`, `L`, `[`, `]`, `?` and more) with an in-player reference modal

### Library
- Browse, search, and sort tabs
- Upload your own Guitar Pro files (authenticated users)
- Tags: genre, difficulty level, play count

### Progress Tracking *(fully automatic — no manual input required)*
- Practice sessions recorded on every playback
- Loop events detected automatically (which measures you repeat most)
- **Measure heatmap** below the score — cool → warm → hot color gradient
- Per-song stats: session count, total time, best BPM%, song coverage
- **`/progress` dashboard**: streak, total practice time, 12-week activity heatmap, practiced songs list
- **`/journal` dziennik**: kalendarz-heatmapa, wpis dnia (notatki, nastrój/energia, tagi), ćwiczenia z BPM i minutami, wykres postępu tempa, nagrania wideo z wtyczki VST3 [Guitar Recorder](../guitar_recorder) (iPhone przez Camo + dźwięk z Element) z suwakiem synchronizacji A/V

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Frontend | React 18, Vite, React Router v7 |
| Player | alphaTab 1.8.2, Web Audio API |
| Backend | Django 5, Django REST Framework |
| Auth | JWT (SimpleJWT) |
| Database | SQLite (default) / PostgreSQL |
| CORS | django-cors-headers |

## Requirements

- Python 3.11+
- Node.js 18+
- npm 9+

## Installation

### 1. Clone the repository

```bash
git clone https://github.com/Corius77/guitar_tab.git
cd guitar_tab
```

### 2. Backend

```bash
cd backend
python -m venv venv

# Windows
venv\Scripts\activate
# macOS / Linux
source venv/bin/activate

pip install -r requirements.txt
```

Create a `.env` file from the example:

```bash
cp .env.example .env
```

Edit `.env` (at minimum set `SECRET_KEY`):

```env
SECRET_KEY=replace-with-a-random-secret-key
DEBUG=True
ALLOWED_HOSTS=localhost,127.0.0.1
DB_ENGINE=django.db.backends.sqlite3
DB_NAME=db.sqlite3
```

Apply migrations and optionally create an admin account:

```bash
python manage.py migrate
python manage.py createsuperuser   # optional
```

### 3. Frontend

```bash
cd ../frontend
npm install
```

## Running

#### Windows (script)

```bat
start.bat
```

Starts the backend and frontend in separate terminal windows.

#### Manual

```bash
# Terminal 1 — backend
cd backend
venv\Scripts\activate        # or: source venv/bin/activate
python manage.py runserver

# Terminal 2 — frontend
cd frontend
npm run dev
```

| Service | URL |
|---------|-----|
| Frontend | http://localhost:5173 |
| Backend API | http://127.0.0.1:8000/api/ |
| Admin panel | http://127.0.0.1:8000/admin/ |

## Project Structure

```
guitar_tab/
├── backend/
│   ├── apps/
│   │   ├── accounts/      # registration, JWT auth
│   │   ├── songs/         # Song model, upload, filtering
│   │   └── practice/      # practice sessions, heatmap data
│   ├── config/            # settings, urls, wsgi
│   ├── media/             # uploaded GP files
│   └── manage.py
├── frontend/
│   └── src/
│       ├── api/           # axios client, auth, songs, practice
│       ├── components/    # AlphaTabPlayer, MeasureHeatmap, Sidebar, …
│       ├── context/       # AuthContext
│       └── pages/         # HomePage, PlayerPage, ProgressPage, …
├── start.bat
└── stop.bat
```

## API Reference

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/api/auth/register/` | Register a new user |
| `POST` | `/api/auth/login/` | Log in (returns JWT) |
| `GET` | `/api/songs/` | List tabs (filtering, sorting, pagination) |
| `POST` | `/api/songs/` | Upload a Guitar Pro file |
| `GET` | `/api/songs/{id}/` | Song detail |
| `POST` | `/api/practice/sessions/` | Start a practice session |
| `PATCH` | `/api/practice/sessions/{id}/` | End session (with loop event data) |
| `GET` | `/api/practice/songs/{id}/stats/` | Per-song practice stats |
| `GET` | `/api/practice/dashboard/` | Overall progress dashboard |
| `GET` | `/api/practice/journal/?from=&to=` | Journal day summaries + streak |
| `GET/PUT` | `/api/practice/journal/{YYYY-MM-DD}/` | Journal day (entry, items, takes, tab sessions) |
| `POST` | `/api/practice/journal/{date}/items/` | Add item (`exercise` / `exercise_name` / `song`, `bpm`, `minutes`) |
| `PATCH/DELETE` | `/api/practice/journal-items/{id}/` | Edit / remove item |
| `GET/POST` | `/api/practice/exercises/` | Exercise catalog |
| `GET` | `/api/practice/exercises/{id}/progress/` | BPM over time |
| `GET` | `/api/practice/capture/state/?client=plugin\|browser` | Active take + who is online (also a heartbeat) |
| `POST` | `/api/practice/capture/toggle/` | REC/STOP (journal button, `R` key, plugin footswitch) |
| `GET` | `/api/practice/takes/?q=` | Latest 50 takes; with `q` every word matches take title / song title / artist (max 100) |
| `POST` | `/api/practice/takes/` / `takes/{id}/stop/` | Start (optional `title`, `song`) / stop a take |
| `POST` | `/api/practice/takes/{id}/video/` | Browser: camera video (`video`, `video_started_at`) |
| `POST` | `/api/practice/takes/{id}/audio/` | Plugin: WAV (`audio`, `audio_started_at`, …) |
| `POST` | `/api/practice/takes/{id}/process/` | Mux now without waiting for the missing part |
| `POST` | `/api/practice/takes/{id}/render/` | Export MP4: video + chosen plugin track + tab audio rendered in the browser (`track`, `plugin_gain`, `tab_gain`, `tab_audio`) |
| `POST` | `/api/practice/takes/{id}/tracks/{track_id}/video/` | MP4 of the take with another plugin track (DI, Amp…) as audio — built on demand, cached |
| `GET/PATCH/DELETE` | `/api/practice/takes/{id}/` | Take detail; changing `av_offset_ms` re-muxes; PATCH also takes the tab fragment (`measure_start/end`, `loop`, `bpm`, `track_index`, `tab_timeline`) |
| `GET/PUT` | `/api/practice/capture/settings/` | Default A/V offset |
| `POST` | `/api/practice/capture/calibrate/` | A/V calibration: camera recording of screen flashes (`video`, `video_started_at`, `flashes`) → camera delay, saved as the default offset |
| `GET` | `/api/practice/songs/{id}/bar-notes/` | Bar notes for a song |
| `PUT` | `/api/practice/songs/{id}/bar-notes/{bar}/` | Save a bar note (empty text deletes it) |
| `DELETE` | `/api/practice/songs/{id}/bar-notes/{bar}/` | Delete a bar note |
| `GET` | `/api/coop/status/` | Coop: relay configured?, last sync, queue |
| `POST` | `/api/coop/sync/` | Coop: start a background sync with the relay |
| `GET` | `/api/coop/news/` | Coop: last 50 news from the peer (takes, comments, challenges, results) |
| `POST` | `/api/coop/news/seen/` | Coop: mark news as read (`{ids}` or all) |
| `GET` | `/api/coop/overview/` | Coop: my vs peer's minutes (14 days), peer's songs |
| `GET` | `/api/coop/songs/{id}/heat/` | Coop: peer's bar plays on this song (matched by tab file sha256) |
| `POST` | `/api/coop/peer-songs/{id}/import/` | Coop: add the peer's tab to my library |
| `GET` | `/api/coop/shared-takes/` | Coop: which of my takes are shared (`{take_id: uid}`) |
| `POST/DELETE` | `/api/coop/takes/{id}/share/` | Coop: share a take with the peer (again = resend files) / unshare |
| `GET` | `/api/coop/feed/` | Coop: my shared takes + peer's takes, with comments |
| `POST` | `/api/coop/comments/` | Coop: comment on a take (`take_uid`, `text`, optional `t` in seconds) |
| `DELETE` | `/api/coop/comments/{uid}/` | Coop: delete my comment |
| `GET/POST` | `/api/coop/challenges/` | Coop: challenges (fragment + target BPM); POST creates one |
| `PATCH` | `/api/coop/challenges/{uid}/` | Coop: close/reopen my challenge |
| `GET` | `/api/coop/songs/{id}/peer-takes/` | Coop: peer's takes on this song with downloaded WAV (duet in the player) |
| `POST` | `/api/coop/duet/` | Coop: render a duet MP4 (`take_id` or `uid`, plus `with_uid`) — side by side, audio mixed, aligned by tab position |
| `POST` | `/api/songs/{id}/tab-file/` | Replace the tab file (.gp from the editor; old one moved to `media/songs/backups/`) |

## Keyboard Shortcuts

> Press `?` inside the player to open the full reference modal.

| Key | Action |
|-----|--------|
| `Space` | Play / Pause |
| `S` | Stop |
| `=` / `+` | BPM +5 / +1 |
| `-` / `_` | BPM −5 / −1 |
| `R` | Reset BPM |
| `↑` / `↓` | Volume ±5% |
| `M` | Toggle metronome |
| `L` | Toggle loop |
| `X` | Clear loop |
| `[` / `]` | Loop start −1 / +1 |
| `{` / `}` | Loop end −1 / +1 |
| `N` | Note for the current bar |
| `D` | Duet (coop) — pod tabem gra nagranie kolegi z tego utworu, idzie za kursorem |
| `E` | Edycja tabu — klik w nutę, `0–9` próg (dwie cyfry szybko = 10–30), `←/→` beat, `Ctrl+←/→` takt, `↑/↓` struna, `Del` nuta, `Shift+Del` beat, `I` wstaw pauzę, `−`/`+` wartość, `.` kropka, `R` pauza, `Ctrl+Z/Y` cofnij/ponów, `Ctrl+S` zapisz (.gp, stary plik do `media/songs/backups/`) |
| `G` | Nowy wygląd tabu (własny silnik, eksperyment) / alphaTab |
| `W` | „Więcej” — edycja, notatki, zapisane pętle, głośność metronomu, film, statystyki |
| `V` | Show / hide YouTube video |
| `Y` | Backing track z YouTube zamiast syntezatora — audio filmu idzie za tabem (pętle, BPM, metronom działają) |
| `K` | AUTO-REC — record a video take to the journal on every Play |
| `P` | Hide / show the camera preview (recording keeps going) — also on `/journal` |
| `O` | Hide / show the floating AUTO-REC panel (recording keeps going; REC button blinks while a take records) |

## License

MIT

## Nagrywanie treningów (kamera w przeglądarce + wtyczka VST3)

Obraz nagrywa strona `/journal` (kamera, np. iPhone przez Camo), dźwięk wtyczka [Guitar Recorder](../guitar_recorder) w Element. Backend trzyma stan nagrania i skleja oba kawałki ffmpegiem (`ffmpeg` w PATH). W `backend/.env`:

```
PLUGIN_TOKEN=<losowy ciąg>        # ten sam wpisujesz w ustawieniach wtyczki
# opcjonalnie: FFMPEG_PATH=..., CAPTURE_ENCODER=h264_amf, PLUGIN_USER=<login>, JOURNAL_TZ=Europe/Warsaw
```

**AUTO-REC na tabie** (przycisk REC w pasku playera, klawisz `K`): każde Play nagrywa osobny take z utworem i nagranym fragmentem (takty, pętla, tempo, przebieg pozycji w tabie). W `/journal` nagrania są pogrupowane utwór → fragment → podejścia. Pod wideo widać nagrany fragment tabu z kursorem, który idzie za nagraniem. Opcjonalnie syntezator gra tab pod nagraniem.

Szczegóły: `../guitar_recorder/README.md`.

## Coop z kolegą (relay na Raspberry Pi)

Każdy ma swoją instancję apki, a postępy wymieniają się przez mały relay (`relay/`, instrukcja instalacji na Pi w `relay/README.md`). W `backend/.env` ustaw `COOP_RELAY_URL` i `COOP_TOKEN`. Apka synchronizuje się przy starcie i co 5 minut. Strona **Coop** porównuje minuty z ostatnich 14 dni i pokazuje utwory kolegi; jego tab można dodać do swojej biblioteki jednym klikiem. Na tabie przy **ŚLADY** przełącznik „moje / kolega” pokazuje, które takty ćwiczył kolega. Przy take'u w dzienniku jest „Udostępnij koledze”: zakładka **Nagrania** pokazuje udostępnione take'i obu stron z tabem pod wideo i komentarzami (można je przypiąć do miejsca w nagraniu). Zakładka **Wyzwania** to fragment w docelowym BPM; zalicza go sam take z AUTO-REC, który obejmuje fragment w co najmniej tym tempie.

**Nowości:** liczba przy „Coop” w panelu bocznym mówi, ile rzeczy od kolegi czeka; lista jest na stronie **Coop** i na ekranie **Dziś**. „Ćwicz” przy wyzwaniu i „Zagraj duet” przy nagraniu otwierają tab od razu na właściwych taktach i w tempie.

**Duet:** w playerze przycisk **DUET** (`D`) puszcza pod tabem nagranie kolegi z tego utworu, a jego dźwięk idzie za kursorem jak podkład. Take nagrany w tym czasie przez AUTO-REC pamięta, z czym był, i można z niego zrobić MP4 z obydwoma nagraniami obok siebie (na razie przy tym samym BPM).

**Instalacja u kolegi:** `setup.bat` w katalogu głównym (Python, Node i ffmpeg muszą być zainstalowane), potem `start.bat`.
