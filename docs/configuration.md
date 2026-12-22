# Configuration

SPOOLROOM reads its settings from a `.env` file next to `docker-compose.yml`. `scripts/setup.sh`
writes one for you with fresh secrets; this page explains every key so you can change them.

After editing `.env`, apply it with:

```bash
docker compose up -d
```

> Keep `.env` private. It holds the keys to your account and your Bambu sign-in. It is listed in
> `.gitignore`; never commit it, paste it into a chat or attach it to an issue.

Most day-to-day settings are not in `.env` but in the app: **Settings** (general defaults,
3D spools on this device, labels, catalogs, drying, people, alerts, label photo spending cap, backups).

- [Required](#required)
- [Optional features](#optional-features)
- [Docker and Caddy](#docker-and-caddy)
- [Background jobs](#background-jobs)
- [Development and testing only](#development-and-testing-only)
- [Generating secrets by hand](#generating-secrets-by-hand)

## Required

| Key | Example | What it does |
| --- | --- | --- |
| `APP_URL` | `https://spoolroom.example.com` | The address people open. Used for passkeys, the check that requests really come from your site, and the QR codes on spool labels. Must be `https://` in production; `http://` is accepted only for `localhost`. The server refuses to start if it is missing or wrong. |
| `WEBAUTHN_RP_ID` | `spoolroom.example.com` | The passkey "relying party": the host name from `APP_URL` (or a parent domain you own). It must match `APP_URL`, or the server refuses to start. **Changing it later makes every existing passkey stop working**; sign in with your password and add new ones. |
| `WEBAUTHN_RP_NAME` | `SPOOLROOM` | The name your phone shows when it saves a passkey. |
| `SETUP_TOKEN` | 64 hex characters | Unlocks the first-run `/setup` page, where the owner account is created. Blank it after setup to turn `/setup` off. |
| `DATABASE_PATH` | `/data/spoolroom.db` | Where the SQLite file lives. Docker Compose fixes it to the data volume, so you only change it for development. |
| `SPOOLROOM_TZ` | `Europe/Berlin` | Time zone (IANA name) for dates such as "received on", "today" and "spend this month". The setup script fills in the server's own zone. Default: `UTC`. Changing it later shifts how existing dates display. |

`SESSION_SECRET` may appear in older `.env` files. This version doesn't use it (sessions are random
tokens stored in the database); leaving it in is harmless.

## Optional features

Each of these is off until its key is set, and Settings says so ("Not configured", "Not set up" or
"Needs setup").

### Claude: label photos, order import, print name translation

| Key | What it does |
| --- | --- |
| `ANTHROPIC_API_KEY` | **Your own** Anthropic API key ([console.anthropic.com](https://console.anthropic.com)). Turns on reading label photos, importing order confirmations and English titles for print names in other scripts. |

These three features only work when all of this is in place:

1. your own API key in `.env` (SPOOLROOM ships without one, and usage is billed to your Anthropic account);
2. the server can reach `api.anthropic.com` over HTTPS;
3. the switches in **Settings › Label photos** are on, and this month's spend is under your cap.

If any of these is missing, label photos and order import say why they can't be used, print names stay
as they are, and the rest of SPOOLROOM works as usual. Nothing else depends on them.

The key stays on the server: it is never logged and never sent to the browser. Photos and order
text are sent to Anthropic's API for reading and are **not stored** by SPOOLROOM. Spend is limited
by a **hard monthly cap** you set in **Settings › Label photos** (default $50, calendar month in
UTC), plus an hourly limit. The same page has the on/off switches.

### Bambu printer sync

| Key | What it does |
| --- | --- |
| `SPOOLROOM_SECRETS_KEY` | 64 hex characters. Encrypts your Bambu Cloud sign-in token at rest (AES-256-GCM). Without it printer sync stays off and Settings says why. Losing or changing it only means connecting the Bambu account again. |
| `SPOOLROOM_PRINTER_SYNC` | Set to `0` to turn the printer sync worker off on this server. |

Your Bambu password is never asked for or stored: you sign in with a code Bambu emails you. See
[Bambu printer sync](printer-sync.md).

### Phone notifications (web push)

| Key | What it does |
| --- | --- |
| `SPOOLROOM_VAPID_PUBLIC_KEY` | Web push public key: P-256, raw base64url, 87 characters. |
| `SPOOLROOM_VAPID_PRIVATE_KEY` | The matching private key: 43 characters. |
| `SPOOLROOM_VAPID_SUBJECT` | A contact for the push services, `https://` or `mailto:`. Your `APP_URL` is fine. |

Changing the key pair means every device has to turn notifications on again. Discord alerts don't
use `.env`: the owner pastes a webhook URL in **Settings › Alerts**.

## Docker and Caddy

| Key | Example | What it does |
| --- | --- | --- |
| `SPOOLROOM_IMAGE` | `ghcr.io/refxfrank/spoolroom:latest` | The prebuilt image to run. Set by the setup script. Use `:0.1.0` (a version number) to stay on one release. Leave it out or commented out to build the image from this folder with `docker compose up -d --build`. |
| `SPOOLROOM_DOMAIN` | `spoolroom.example.com` | The site name Caddy serves and gets a certificate for. Same host as `APP_URL`. |
| `SPOOLROOM_CADDYFILE` | `./ops/caddy/Caddyfile` | The Caddy configuration to mount. The setup script points it at the one in the repository. Servers deployed with `ops/deploy.sh` leave it unset (they use `/srv/spoolroom/shared/Caddyfile`). |

The Caddy configuration (`ops/caddy/Caddyfile`) adds automatic HTTPS, HTTP/3, compression, strict
security headers and sensible caching. If you already run a reverse proxy, see
[Self-hosting › Behind your own reverse proxy](self-hosting.md#behind-your-own-reverse-proxy).

## Background jobs

SPOOLROOM runs a few gentle background jobs inside the app. You rarely need these switches.

| Key | Default | What it does |
| --- | --- | --- |
| `SPOOLROOM_CATALOG_AUTO` | on | `0` stops the automatic filament catalog import 30 s after start. You can still press **Update now** in Settings. |
| `SPOOLROOM_IMAGES_AUTO` | on | `0` stops fetching official product pictures in the background. |
| `SPOOLROOM_IMAGES_DIR` | next to the database | Where pictures are stored (`images/official` is a cache, `images/own` holds your photos). |
| `SPOOLROOM_TRANSLATE_AUTO` | on | `0` stops translating print names (it also needs `ANTHROPIC_API_KEY` and the switch in Settings). |
| `SPOOLROOM_SALE_AUTO` | on | `0` stops the daily store page check for sale alerts. **Check now** on a product page still works. |

## Development and testing only

These exist for the test suites. Leave them unset on a real server; the fake ones are refused in
production.

| Key | Purpose |
| --- | --- |
| `SPOOLROOM_CATALOG_FIXTURES` | Read catalogs from local files instead of the network. |
| `SPOOLROOM_IMAGES_FIXTURES` | Answer picture fetches from a local `map.json`. |
| `SPOOLROOM_SALE_FIXTURES` | Answer sale alert store page fetches from a local `map.json`. |
| `SPOOLROOM_LABEL_PARSE_FAKE`, `SPOOLROOM_ORDER_PARSE_FAKE`, `SPOOLROOM_TRANSLATE_FAKE` | Answer Claude requests from canned JSON files. |
| `SPOOLROOM_BAMBU_API_URL`, `SPOOLROOM_BAMBU_MQTT_URL` | Point printer sync at a fake Bambu Cloud (localhost only). |
| `SPOOLROOM_E2E` | Marks the end-to-end test server. |
| `SPOOLROOM_CATALOG_AUTO_DELAY_MS`, `SPOOLROOM_IMAGES_DELAY_MS`, `SPOOLROOM_IMAGES_INTERVAL_MS`, `SPOOLROOM_IMAGES_GAP_MS`, `SPOOLROOM_TRANSLATE_DELAY_MS`, `SPOOLROOM_TRANSLATE_INTERVAL_MS`, `SPOOLROOM_SALE_DELAY_MS`, `SPOOLROOM_SALE_INTERVAL_MS`, `SPOOLROOM_SALE_GAP_MS` | Timing of the background jobs. |

## Generating secrets by hand

The setup script does all of this. If you write `.env` yourself:

```bash
openssl rand -hex 32        # SETUP_TOKEN, SPOOLROOM_SECRETS_KEY
```

Web push keys (P-256, raw base64url):

```bash
pem="$(openssl ecparam -name prime256v1 -genkey -noout)"
printf '%s\n' "$pem" | openssl ec -pubout -outform DER 2>/dev/null | tail -c 65 | openssl base64 -A | tr '+/' '-_' | tr -d '='; echo   # public
printf '%s\n' "$pem" | openssl ec -outform DER 2>/dev/null | head -c 39 | tail -c 32 | openssl base64 -A | tr '+/' '-_' | tr -d '='; echo   # private
```

Or, with Node.js: `npx web-push generate-vapid-keys`.
