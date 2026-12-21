# SimpleTV

A self-hosted **Stremio addon** that works like Debridio's video addon. It finds movie and
series torrents on public indexes and streams them through **your own debrid account**.

The configure page copies [Debridio's addon page](https://portal.debridio.com/addons/debridio):
the same fields, in the same order, with the same defaults, and install URLs built the
same way (a base64-encoded JSON config placed in the URL path).
These details were taken from Debridio's **publicly served JavaScript** using the
[REA (Reverse Engineer Anything)](https://github.com/morluto/rea) workflow.
No login or private data was used.

## Features

| Setting | What it does |
| --- | --- |
| **Provider** | Real-Debrid, AllDebrid, Premiumize, TorBox, Debrid-Link |
| **Provider API Key** | Your debrid API key. It is stored only in the install URL. |
| **Disable Uncached Content** | Hides streams the provider reports as not cached (works only with TorBox and Premiumize) |
| **Maximum Size (GB)** | Hides releases larger than this size |
| **Max Return Per Quality** | Limits how many streams are shown for each resolution |
| **Exclude Quality** | Hides release types (CAM, TeleSync, TeleCine and SCR are excluded by default) |
| **Resolutions** | Drag to reorder. The order is the sort priority; unchecked resolutions are hidden. |
| **Preferred Languages** | Releases in these languages are sorted first within each resolution |

The page has three buttons:
- **Install** opens `stremio://…` directly.
- **Copy Install URL** copies the HTTPS manifest URL.
- **Copy Chillio URL** copies the manifest URL without `.json`.

Stream sources: YTS and EZTV (looked up by IMDb ID), The Pirate Bay API and Knaben
(looked up by title). Cinemeta provides the titles.

## Run locally

```bash
npm install
npm run build      # builds the React configure UI (web/ → web/dist)
npm start          # http://localhost:7000/configure
```

For development:
- `npm run dev` runs the server with auto-reload.
- `npm run dev:web` runs the Vite dev server for the UI.

Run the tests with `npm test`.

### Settings and privacy

The configure page saves your settings on the server, encrypted with AES-256-GCM, and gives you an install link that holds only a random id (`/c_…/manifest.json`). Your debrid key never appears in a link. Set an edit password to change settings later at `/c_…/configure` (the installed addon picks them up without reinstalling), or delete the install there.

Requests are rate limited per viewer IP, TorBox calls stay under TorBox's limits (300 requests a minute and 60 new torrents an hour per key), and logs have keys removed. `GET /health` reports status; `GET /metrics` shows request counts and latency (it needs `?code=` when `ACCESS_CODE` is set).

## Deploy

Stremio needs **HTTPS** for addons that aren't on your own machine. Any Node host works
(Render, Railway, Fly.io, or a VPS behind Caddy), or you can use Docker:

```bash
docker build -t simpletv .
docker run -p 7000:7000 -e PUBLIC_URL=https://your-domain simpletv
```

| Env var | Purpose |
| --- | --- |
| `PORT` | Listen port (default `7000`) |
| `PUBLIC_URL` | Public base URL used in stream and resolve links (needed behind some proxies) |
| `YTS_HOSTS` | Comma-separated YTS API mirrors to try in order |
| `ACCESS_CODE` | Turns on invite-only mode. Comma-separated codes; people need one to create an install. |
| `ALLOW_LEGACY_CONFIG` | Whether old base64 install links (with the key inside) still work. Default: yes, unless `ACCESS_CODE` is set. |
| `CONFIG_SECRET` | Server key for encrypting stored settings. If unset, a random key is created next to the database (`secret.key`); keep that file with the database. |
| `DB_PATH` | SQLite database file (default `data/simpletv.db`; `/app/data/simpletv.db` in Docker). It only holds a cache of search results, so losing it is safe. |
| `REFRESH` | `off` stops the background job that re-scrapes popular titles every 30 minutes. |
| `ALLOW_HTTP_ADDONS` | `1` also allows plain `http://` extra addons (default: https only). Private and local addresses are always refused. |
| `TORZNAB_URLS` | Your own Jackett/Prowlarr: comma-separated Torznab API URLs with their `apikey` (e.g. `http://jackett:9117/api/v2.0/indexers/all/results/torznab/api?apikey=...`). Searched by IMDb id first. |
| `KITSU_META_URL` | Where anime `kitsu:` ids are mapped to IMDb (default: the public Kitsu Stremio addon). |

## How it works

```
Stremio ──► /<cfg>/manifest.json
        ──► /<cfg>/stream/<type>/<imdb[:s:e]>.json   scrape → filter → cache-check → sort
        ──► /resolve/<cfg>/<infohash>[/s/e]          add to debrid → pick file → 302 to direct link
```

Code layout:
- `server/sources/`: one file per torrent source. A source is `{ id, tasks(ctx) }`, and adding one is one file plus one line in `sources/index.js`.
- `server/pipeline/`: the stream stages (`enrich`, `filter`, `sort`, `limit`, `format`), composed in `server/addon.js`.
- `server/debrid.js`: the debrid providers.

`<cfg>` is base64(JSON) with Debridio's field names: `provider`, `providerKey`,
`disableUncached`, `maxSize`, `maxReturnPerQuality`, `resolutions`, `excludedQualities`
and `preferredLang`.
To change settings, open `https://host/<cfg>/configure`. The form loads with your current settings filled in.

> [!NOTE]
> Real-Debrid, AllDebrid and Debrid-Link have removed their public cache-check APIs.
> Their streams show no ⚡ or ⏳ icon. If a torrent isn't cached yet, it is added to your
> account, and playback works once the download finishes.

## Disclaimer

This addon hosts no content. It only searches public indexes and forwards links to the
debrid service you choose. You are responsible for following the laws in your country
and your debrid provider's terms.

### TV playback and languages (1.3.0)

Confirmed TorBox hits use `/playback/` with the same identity checks as `/resolve/`.
The new route requires a content ID and enforces cached-only preparation even
when the user normally allows downloads. Keep both paths behind the reverse
proxy and exclude private URLs from access logs. Older links still work.

Audio names and flags are release claims. A track read overrides them when available.
MULTI and the Indian flag alone do not identify Hindi. The public index stores
audio labels per episode. It never stores private addon playback URLs.

Saved TorBox configurations can opt into AIOStreams Instant TB in the extra
addons section. Only the configured AIOStreams ElfHosted host and its own
HTTPS playback URLs are accepted. AIOStreams reports availability. The
server does not open these URLs or assert a separate TorBox cache hit.
Treat the manifest as private. This option is off by default.
