# OpenAthlete Side Tools

[![Docker image](https://img.shields.io/badge/ghcr.io-openathlete--side--tools-2496ED?logo=docker&logoColor=white)](https://github.com/schwaxi/openathlete-side-tools/pkgs/container/openathlete-side-tools)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![GitHub release](https://img.shields.io/github/v/release/schwaxi/openathlete-side-tools)](https://github.com/schwaxi/openathlete-side-tools/releases)

**Unofficial companion tools for self-hosted [OpenAthlete](https://github.com/openathleteorg/openathlete)** – a small self-hosted
web app for athletes and coaches that fills the gaps around OpenAthlete's own API:

- 📅 **Plan sync** – send planned OpenAthlete sessions to Garmin Connect as structured workouts (or as plain text) and
  races as Garmin calendar events, kept in sync automatically
- ✏️ **Bulk editor** – change sport, equipment and names of many activities at once, with saved rules
- 📥 **Garmin history import** – full Garmin data export (ZIP, incl. multisport) and “fetch new activities”
- 🏷️ **Activity names & gear from Garmin** – keeps names and equipment in sync through the Garmin Gateway

![Plan-Sync tab with preview](docs/plan-sync-preview.png)

> Not affiliated with or endorsed by the OpenAthlete project. Tested with a self-hosted OpenAthlete 1.x instance on Unraid.
> The user interface is in German (contributions for other languages welcome).
> 🇩🇪 Deutsche Anleitung: [ANLEITUNG.md](ANLEITUNG.md) · Garmin bridge (required): [Garmin Gateway](https://github.com/schwaxi/garmin-gateway)

## Features

**Bulk editing**
- Filter activities by name (substring, whole word, `*`/`?` wildcards or regex), sport, equipment and date range
- Change the **sport type**, assign or remove **equipment** (bike/shoe) and **rename** many activities at once
  - search & replace in names
  - name templates with placeholders: `{name} {nr} {datum} {tag} {monat} {jahr} {km} {rad} {sport}`
    (running number with start value, zero padding and order)
- **Live preview** of every change (old → new) before anything is written
- **Undo** the last run
- **Rules** by name tag, e.g. every activity containing `M9` → sport *Velomobile* + bike *Velomobil M9*.
  Rules are saved and can be re-applied after each sync with one click.
- Change log in `data/aenderungen.log`

**Garmin history import**
- OpenAthlete's Garmin Personal API import accepts at most 28 days per request and 3 requests per 15 minutes.
  The editor splits any date range into 28-day chunks and works through them while respecting those limits.
- Runs **server-side**: you can close the browser
- Pause, resume, retry failed chunks. Survives container restarts (log in again and resume).
- Chunks with more than 1000 activities are automatically split in half
- Optionally applies your rules to the imported range when done

**Garmin data export import (incl. multisport)**
- Imports the full ZIP from Garmin Connect's "Export your data", without unpacking it
  (ZIP64 supported, nested ZIPs handled)
- Upload the ZIP straight from the browser (streamed, with progress), or drop it into `data/import`
- Activity names are taken from Garmin's activity list in the export (matched by start time)
- **Multisport activities** (triathlon, duathlon …), which OpenAthlete rejects, are split into
  one activity per leg, including transitions (imported as *Other*)
- Uses OpenAthlete's file import (`POST /activity-import/fit|gpx|tcx`); duplicates are refused by OpenAthlete
- Pause, resume, retry failed files, list of failures with reasons

**Fetch new activities**
- One-click button in the header: imports everything since the last import and then applies your rules
- Optional: fetch automatically whenever the editor is opened (at most every 30 minutes)
- Lets you turn off OpenAthlete's hourly automatic Garmin sync and import on demand instead

**Activity names from Garmin**
- OpenAthlete only takes the Garmin name at import time; this keeps names in sync when you rename in Garmin Connect
- Queries the activity list through the [Garmin Gateway](https://github.com/schwaxi/garmin-gateway) (the gateway holds
your Garmin Personal API key and reads Garmin's official Personal API), matched by start time
- Only names changed in Garmin are applied; names you changed in OpenAthlete are kept
- Preview list for the whole history, plus automatic sync of the last N days on "Fetch new activities"
- Split multisport legs keep their suffix ("New name – Bike")

**Gear from the Garmin export**
- Reads the gear list and the activity ↔ gear links from the export (`*_gear.json`)
- Creates shoes and bikes in OpenAthlete (or maps them to existing ones), retired gear gets a "(ausgemustert)" suffix
- Sets the gear on the matching activities (by start time) and optionally takes over Garmin's default gear
- Never replaces a default already set in OpenAthlete; re-running creates no duplicates

**Plan sync (OpenAthlete → Garmin)**
- Sends planned OpenAthlete sessions as Garmin workouts over the Garmin Gateway: either **structured**
  (warm-up, repeats, intervals, cool-down with pace, power, heart rate, cadence targets) or **as text**
  (one block over the planned duration with the whole description in the workout text)
- Selectable look-ahead (default 14 days); races become Garmin calendar events (up to one year ahead, as Garmin requires)
- Sport mapping: running → running, cycling/velomobile → cycling, swimming → swimming, strength → strength training,
  everything else → cardio (the OpenAthlete sport decides, not the session name)
- Settings in the **Plan-Sync** tab: mode, look-ahead, race look-ahead, name suffix (appended as `Name [OA]`, default `OA`, empty = none), check interval, daily full sync time (default 03:00)
- **Preview** shows what would happen without sending anything; **Sync now** runs immediately
- Everything stays in sync by itself: checks every N minutes, updates changed sessions in place, moves them when the date
  changes and removes what this tool created when it leaves the plan or the window. State is kept in `data/plan-sync/state.json`
- The OpenAthlete refresh token is stored in `data/plan-sync-auth.json` (mode 600) on login, so automatic sync keeps
  working without a browser; the password is never stored

## How it works

The editor logs in with your OpenAthlete account and uses **OpenAthlete's own API**,
the same endpoints the web app uses (`PATCH /event/:id`, `POST /provider/garmin-personal/sync`).
It never writes to the database directly, so OpenAthlete recalculates records and training
load after a sport change, exactly as if you had edited the activity in the app.

Your password is only used to obtain a token and is never stored. The short-lived access token (1 h) is kept in memory only;
the rotated refresh token (30 days, renewed on every use) lives in `data/plan-sync-auth.json` (mode 600) and is the single
token source for both the browser session and the background plan sync.

**Stay logged in:** the browser session is stored in `data/session.json` (only the SHA-256 hash of the session cookie,
mode 600) and the cookie is valid for 90 days, so container restarts and updates no longer log you out. The scheduler keeps
the stored OpenAthlete login fresh by renewing its refresh token regularly. If the refresh token ever expires
(no renewal possible), the login page appears once.

## Installation

The [Garmin Gateway](https://github.com/schwaxi/garmin-gateway) (v0.2.0 or newer for plan sync) must run
as a container in the same Docker network `garmin-net` (create it once with `docker network create garmin-net`).
The gateway holds your Garmin Personal API key; the editor only gets the gateway URL, a shared token and the account name.

Add this service to your OpenAthlete `docker-compose.yml`:

```yaml
  editor:
    image: ghcr.io/schwaxi/openathlete-side-tools:latest
    environment:
      OA_API_URL: http://api:3000
      GARMIN_GATEWAY_URL: http://garmin-gateway:8080
      GARMIN_GATEWAY_TOKEN: ${GARMIN_GATEWAY_TOKEN:?}
      GARMIN_ACCOUNT: ${GARMIN_ACCOUNT:-default}
    volumes:
      - ./editor-data:/data
    ports:
      - "8096:8080"
    depends_on:
      api:
        condition: service_healthy
    restart: unless-stopped
    networks:
      - openathlete-network
      - garmin-net

networks:
  openathlete-network:
    driver: bridge
  garmin-net:
    external: true
```

Put the same `GARMIN_GATEWAY_TOKEN` as in the gateway's `.env` into the `.env` next to this Compose file.

Then run `docker compose up -d` and open `http://<your-server>:8096`.

A complete example for Unraid (Docker Compose Manager) is in
[examples/docker-compose.unraid.yml](examples/docker-compose.unraid.yml).

### Without the prebuilt image

The app has **no dependencies** besides Node.js 18+. You can mount the `app` folder into the
official Node image instead:

```yaml
  editor:
    image: node:22-alpine
    working_dir: /app
    command: ["node", "server.js"]
    environment:
      OA_API_URL: http://api:3000
      DATA_DIR: /data
    volumes:
      - ./openathlete-side-tools/app:/app:ro
      - ./editor-data:/data
    ports:
      - "8096:8080"
```

Or run it directly: `cd app && OA_API_URL=http://localhost:3000 node server.js`.

## Configuration

| Variable | Default | Description |
|---|---|---|
| `OA_API_URL` | `http://api:3000` | OpenAthlete API, reachable from the editor container |
| `PORT` | `8080` | Port inside the container |
| `DATA_DIR` | `/data` (image) | Where rules, the change log, the import state, setup, the plan-sync state, the stored refresh token and the session file are kept |
| `GARMIN_GATEWAY_URL` | `http://garmin-gateway:8080` | Address of the Garmin Gateway |
| `GARMIN_GATEWAY_TOKEN` | – (required for names sync) | Bearer token of the gateway |
| `GARMIN_ACCOUNT` | `default` | Account name inside the gateway |
| `GARMIN_THROTTLE_MS` | `900000` | Window of OpenAthlete's import rate limit (3 per window) |
| `GARMIN_POLL_MS` | `10000` | How often the import status is polled |
| `GARMIN_NAMES_GAP_MS` | `300` | Pause between requests to the gateway's activity list |

## Requirements

- A self-hosted OpenAthlete instance (tested against the 1.x API)
- The [Garmin Gateway](https://github.com/schwaxi/garmin-gateway) in the same Docker network `garmin-net` with
  your Garmin Personal API key stored in the gateway
- For the Garmin import: `GARMIN_PERSONAL_API_ENABLED=true` on the OpenAthlete API and a
  Garmin Personal API key entered under *Settings → Connectors*

## Security notes

- Only expose the editor on your local network. It has no own user management and relies on
  your OpenAthlete login.
- Write requests from other origins are rejected. The session cookie is `HttpOnly` and `SameSite=Strict`.

## Compatibility

The editor depends on OpenAthlete's HTTP API. A major OpenAthlete update may change it.
If something breaks after an update, please open an issue.

## License

[MIT](LICENSE)
