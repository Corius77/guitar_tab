# Relay coop (Raspberry Pi)

Skrzynka pośrednia między dwiema instancjami apki. Każda apka wrzuca tu swoje zdarzenia (postępy, a później take'i) i pliki, a druga je ściąga, kiedy sama jest włączona. Komputery nie muszą działać w tym samym czasie, ale Pi musi być online.

Relay nie zna apki: trzyma JSON-y i pliki, a nadawcę rozpoznaje po tokenie.

## Instalacja na Pi

```bash
# 1. pliki (z repo: relay/app.py, requirements.txt, guitar-relay.service, .env.example)
mkdir -p ~/guitar-relay && cd ~/guitar-relay
#    skopiuj tu pliki, np. scp relay/* pi@raspberrypi:~/guitar-relay/
python3 -m venv venv
venv/bin/pip install -r requirements.txt

# 2. dane na pendrive/dysku USB, nie na karcie SD
sudo mkdir -p /mnt/usb/relay && sudo chown pi:pi /mnt/usb/relay
#    (pendrive w /etc/fstab, żeby montował się przy starcie)

# 3. tokeny: po jednym na instancję
python3 -c "import secrets;print(secrets.token_urlsafe(32))"   # 2x
cp .env.example .env && nano .env          # RELAY_TOKENS=seba:...,kolega:...

# 4. usługa
sudo cp guitar-relay.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now guitar-relay
curl http://127.0.0.1:8765/health          # {"ok":true,...}
```

W `guitar-relay.service` popraw `User` i ścieżki, jeśli użytkownik na Pi nie nazywa się `pi`.

## Wystawienie do internetu

Wystaw relay tym samym tunelem, którego używa serwer MCP, jako drugą trasę do `http://localhost:8765`.

Dla Cloudflare Tunnel dopisz w `~/.cloudflared/config.yml`, nad końcowym `- service: http_status:404`:

```yaml
  - hostname: relay.twojadomena.pl
    service: http://localhost:8765
```

Potem wykonaj `cloudflared tunnel route dns <nazwa-tunelu> relay.twojadomena.pl` i `sudo systemctl restart cloudflared`.

Sprawdzenie spoza domu (np. z telefonu na LTE): `https://relay.twojadomena.pl/health`.

Uvicorn słucha tylko na `127.0.0.1`, więc z zewnątrz relay jest osiągalny wyłącznie przez tunel. Pliki idą w kawałkach po 32 MB, bo darmowy Cloudflare ma limit 100 MB na jedno żądanie.

## W apce (każda instancja)

W `backend/.env` ustaw:

```
COOP_RELAY_URL=https://relay.twojadomena.pl
COOP_TOKEN=<token tej instancji z RELAY_TOKENS>
```

Potem zrestartuj backend. Apka sama robi sync przy starcie i co 5 minut. Na stronie **Coop** jest też przycisk do ręcznej synchronizacji.

## Limity i sprzątanie

- `RELAY_MAX_GB` (domyślnie 20): po przekroczeniu relay zwraca `507`, a apka pokazuje „pośrednik pełny”.
- Plik znika z relaya, gdy odbiorca potwierdzi pobranie (`ack`). Niepotwierdzone pliki kasuje po `RELAY_TTL_DAYS` (domyślnie 30).
- Zdarzenia (małe JSON-y) zostają w `relay.sqlite3`.

## API

Każde żądanie poza `/health` wymaga nagłówka `Authorization: Bearer <token>`.

| | |
|---|---|
| `GET /health` | czy żyje |
| `GET /me` | moja nazwa, koledzy, zajętość |
| `POST /events` / `GET /events?after=<seq>` | wysłanie zdarzenia / zdarzenia innych od danego `seq` |
| `PUT /files/{uuid}/chunks/{n}` | kawałek pliku (≤ 32 MB) |
| `GET /files/{uuid}/status` | które kawałki już są (wznawianie wysyłki) |
| `POST /files/{uuid}/complete` | `{size, sha256}` → sprawdza i zamyka plik |
| `GET /files/{uuid}` | pobranie (obsługuje `Range`) |
| `POST /files/{uuid}/ack` | odbiorca ma plik → relay go kasuje |
