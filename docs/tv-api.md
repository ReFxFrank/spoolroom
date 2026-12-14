# SPOOLROOM TV API (Roku channel contract)

Status: **implemented on both sides.** The Roku channel in `roku/` is built
against it and `roku/mock/server.mjs` implements it with fictional data. The
SPOOLROOM server implements it in `src/lib/tv/**` and `src/app/api/tv/**`
(approval in Settings › People › TVs); `pnpm test:tv-contract` runs the
channel's contract tests against the real server. Server-side choices:
docs/how-it-works.md, "TV pairing (server)".

The TV is a **read-only viewer**. It pairs once with a short code that the owner
approves on their phone (a simplified version of the OAuth 2.0 device
authorization grant, RFC 8628), then keeps one **view-only, revocable TV
token**. The TV never sees a password, passkey, session cookie or member data,
and the token is never a user session.

## Endpoints

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/tv/hello` | none | "This is SPOOLROOM": checks an address typed on the TV (added 2026-12-13) |
| `POST` | `/api/tv/pair/start` | none | Get a pairing code to show on the TV |
| `POST` | `/api/tv/pair/poll` | poll token (in body) | Wait for the owner's approval; receive the TV token once |
| `GET` | `/api/tv/dashboard` | `Authorization: Bearer <token>` | Dashboard snapshot, or `401` when the token is revoked/unknown |
| `POST` | `/api/tv/unpair` | `Authorization: Bearer <token>` | The TV forgets itself ("Unpair this TV"); best effort |
| `GET` | `/api/tv/pictures/<key>` | `Authorization: Bearer <token>` | JPEG thumb of a slot picture on the dashboard (added 2026-12-12) |

Base URL: your own SPOOLROOM address (`APP_URL`, like `https://spoolroom.example.com`). A
channel built without `--site` asks for it on the TV and checks it with `GET /api/tv/hello`
(below); one built with `--site` has it baked in.

## Rules for every route

- JSON in and out (`Content-Type: application/json; charset=utf-8`), field
  names exactly as written here (camelCase). Every response sends
  `Cache-Control: no-store`.
- **Proxy:** add `/api/tv/` to the public paths (`src/lib/auth/public-paths.ts`).
  The TV has no session cookie; these handlers authenticate the TV token
  themselves. They must **ignore session cookies entirely** (a TV token never
  unlocks anything else, and a session never unlocks these routes).
- **Origin check:** Roku's HTTP client (`roUrlTransfer`) sends no `Origin`
  header. These routes are not cookie-authenticated, so CSRF does not apply:
  exempt `/api/tv/*` from the `Origin` == `APP_URL` check in
  `src/lib/auth/origin.ts` (or accept a missing `Origin` on exactly these routes).
- **Errors:** `{ "error": "<short user-facing English>" }` with `400` (bad
  body), `401` (missing/unknown/revoked token, dashboard and unpair only),
  `415` (a POST whose `Content-Type` is not `application/json`),
  `429` (rate limited; send `Retry-After` in seconds), `5xx`. The TV shows the
  `error` text for 4xx, so keep it short and plain.
- **POST bodies are `Content-Type: application/json`** (the channel always
  sends it). The server answers `415` to anything else before it counts the
  request, so a web page can't make a visitor's browser call these routes (a
  cross-site request without a CORS preflight can only be `text/plain`, a form
  or multipart, and these routes answer no preflight).
- **Times:** `generatedAt` and `expiresAt` are epoch ms, like the rest of
  SPOOLROOM, but the TV acts only on relative values (`expiresInSec`,
  `intervalMs`, `refreshMs`). TV clocks can be off, and BrightScript integers
  are 32-bit.
- **Text** is already user-facing English. **Hex colors** are uppercase
  `#RRGGBB` or `null`, never invented (an AMS `RRGGBBAA` value is cut to
  `#RRGGBB`). The TV draws `null` as a neutral "No hex" checker.
- **Weights** grams, **percentages** 0-100 (numbers, may be fractional).
- Unknown extra fields are ignored by the TV, so the server can add fields
  without a new TV build. Removing or renaming fields needs one.

## `GET /api/tv/hello`

No token, no body. Added 2026-12-13 for channels that ask for the server address on the TV.

Response `200`:

```json
{ "app": "spoolroom", "tvApi": 1 }
```

| Field | Notes |
| --- | --- |
| `app` | Always `"spoolroom"`. The TV accepts a typed address only when this matches. |
| `tvApi` | The contract's version, an integer (1). It goes up only for a change an older channel can't read (a field removed or renamed); new optional fields keep it. The TV needs at least 1. |

Nothing else: no app version, no name, no data, no database access. Rate limited to 30 per IP
per minute (`429` with `Retry-After`), `Cache-Control: no-store`. Any other answer (`404` from a
server that isn't SPOOLROOM, a SPOOLROOM too old to have this route, an HTML page, a
certificate error) makes the TV say the address isn't SPOOLROOM or can't be reached, and it saves
nothing.

### The address on the TV

- **Manifest:** `spoolroom_server` empty or a placeholder (`example.com` / `.net` / `.org`, a
  `.test` name) means "ask on the TV". `npm run build -- --site https://<address>` writes a real
  one (the TV then skips the screen and offers no way to change it); a dev build
  (`--server http://<pc-ip>:8787`) points it at the mock.
- **What can be typed:** `https://` only, the origin only (no path, query or user name; a
  trailing `/` is dropped, as is `:443`). `http://` is accepted only for a private-network or
  loopback host (`10.x`, `172.16-31.x`, `192.168.x`, `127.x`, `localhost`), for a dev server.
  No scheme typed means `https://`.
- **Saved:** after `/api/tv/hello` answers as above, in the registry (`roRegistrySection
  "spoolroom"`, key `server`). Tokens are kept per server origin, so a token is only ever sent
  to the server it came from.
- **Change server address** (Options `*` on the dashboard or the pairing screen, only when the
  address was typed on the TV): `POST /api/tv/unpair` (best effort), forget the token and the
  address, show the address screen again with the old address to edit.

## `POST /api/tv/pair/start`

Request:

```json
{ "deviceName": "Bedroom Roku TV", "deviceModel": "Roku TV (7000X)", "deviceId": "6f2c...e1" }
```

| Field | Type | Notes |
| --- | --- | --- |
| `deviceName` | string, 1-100 chars, required | `roDeviceInfo.GetFriendlyName()`: the name the owner gave the TV, or a model description. Shown to the owner when they approve. |
| `deviceModel` | string, up to 100, optional | `GetModelDisplayName()` + model number. |
| `deviceId` | string, up to 128, optional | `GetChannelClientId()`: stable per device and channel. The server may use it to replace an older pairing of the same TV. Not a secret. |

Response `200`:

```json
{ "pairCode": "ACD479", "pollToken": "sptvp_…", "expiresAt": 1797072000000, "expiresInSec": 600, "intervalMs": 5000 }
```

| Field | Notes |
| --- | --- |
| `pairCode` | 6 characters from `ACDEFHJKMNPRTUVWXY3479` (22 characters; no `0 O Q 1 I L 2 Z 5 S 6 G 8 B`). Unique among unexpired pending codes. The TV shows it as `ACD 479`; the server normalizes the owner's input (uppercase, strip spaces and dashes). |
| `pollToken` | At least 32 random bytes, base64url, prefix `sptvp_`. Secret between this TV and the server; store only its SHA-256. |
| `expiresAt` | Epoch ms, about 10 minutes ahead. |
| `expiresInSec` | Same expiry, relative (the TV uses this; it clamps to 30-3600). |
| `intervalMs` | How often the TV polls (suggested 5000; the TV clamps to 2000-60000). |

The server should rate-limit this route (for example per IP, and a small cap
on pending codes) so the code space can't be flooded. SPOOLROOM caps pending
codes per IP and per network block; when its overall pool is full it retires
the oldest code of the busiest network instead of refusing everyone, and the
owner can cancel every waiting code in Settings › People › TVs (those TVs read
`expired` and ask for a new code).

## `POST /api/tv/pair/poll`

Request: `{ "pollToken": "sptvp_…" }`

Response `200`, one of:

```json
{ "status": "pending" }
{ "status": "approved", "token": "sptv_…" }
{ "status": "expired" }
```

- `pending`: the owner hasn't approved yet. The TV polls again after `intervalMs`.
- `approved`: returned **exactly once**. The server creates the TV token at
  this moment (so the plaintext is never stored), records its SHA-256 on the
  TV row, and marks the pairing consumed. Every later poll with the same
  `pollToken` answers `expired`.
- `expired`: the code timed out, was used, was declined, or the poll token is
  unknown. The TV immediately asks `pair/start` for a new code.

Polling faster than `intervalMs / 2` may be answered with `429`.

### Approval (server side, owner only)

Settings › People › TVs (`requireOwner()`, add the action to
`src/lib/auth/__tests__/owner-only.test.ts`):

1. "Add a TV": the owner types the code shown on the TV.
2. The server finds the pending, unexpired pairing with that code (throttle
   wrong codes, like sign-in attempts) and shows `deviceName` / `deviceModel`
   so they can confirm it is their TV.
3. "Approve" creates the TV row (editable name, model, device id, paired at,
   last seen, revoked at) and marks the pairing approved. The token itself is
   minted on the TV's next poll (above). "Decline" makes the code `expired`.
4. The TVs list shows name, model, paired at, last seen, and **Revoke**.
   Revoking sets `revokedAt`; the TV gets `401` on its next refresh and shows
   the pairing screen again.

## `GET /api/tv/dashboard`

Header: `Authorization: Bearer sptv_…`

- `200` with the body below.
- `401` (with `WWW-Authenticate: Bearer`) when the header is missing or the
  token is unknown or revoked. The TV deletes its stored token and shows the
  pairing screen. **Only `401` does that**; any other failure keeps the token.
- Other errors (`5xx`, timeouts): the TV keeps showing the last data with an
  offline banner and retries with backoff (5 s, 10 s, 20 s … up to 5 min).

The server should update the TV's `lastSeenAt` (throttled) and must not put
anything in the body that a guest in the room shouldn't see on the TV:
printers, spools, stock. No member names, emails, prices, tokens or URLs.

```json
{
  "generatedAt": 1797071400000,
  "refreshMs": 15000,
  "printers": [
    {
      "id": "prn_p1s",
      "name": "Workshop P1S",
      "model": "Bambu Lab P1S",
      "online": true,
      "state": "printing",
      "jobName": "Benchy fleet x4 - PETG",
      "progressPct": 42,
      "remainingMin": 74,
      "layer": 130,
      "totalLayers": 310,
      "runout": { "spoolCode": "S-0057", "slotLabel": "A2", "atPercent": 80, "text": "S-0057 may run out around 80 %" },
      "amsUnits": [
        {
          "id": "ams_p1s_0",
          "label": "AMS A",
          "model": "ams",
          "humidityPct": 18,
          "tempC": 27,
          "slots": [
            {
              "index": 0,
              "label": "A1",
              "state": "spool",
              "active": false,
              "picture": { "key": "3f9a0c1d2e4b5a6978c0d1e2f3a4b5c6", "url": "/api/tv/pictures/3f9a0c1d2e4b5a6978c0d1e2f3a4b5c6" },
              "spool": {
                "code": "S-0042",
                "brand": "Bambu Lab",
                "line": "PLA Basic",
                "material": "PLA",
                "type": "PLA",
                "colorName": "Jade White",
                "hex": "#FFFFFF",
                "remainingG": 812,
                "remainingPct": 81,
                "source": "weighed"
              }
            },
            { "index": 2, "label": "A3", "state": "unknown", "active": false, "unclaimed": { "material": "PETG", "type": "PETG", "colorName": "", "hex": "#3A7D44" } },
            { "index": 3, "label": "A4", "state": "empty", "active": false }
          ]
        }
      ],
      "externalSpool": { "index": 254, "label": "Ext", "state": "spool", "active": false, "spool": { "…": "same shape as above" } }
    }
  ],
  "lowStock": [
    { "productName": "Bambu Lab PLA Matte Charcoal", "material": "PLA", "type": "PLA Matte", "colorName": "Charcoal", "hex": "#000000", "spoolsLeft": 1, "totalRemainingG": 72 },
    { "productName": "PLA Matte Charcoal · any brand", "material": "PLA", "type": "PLA Matte", "colorName": "Charcoal", "hex": "#000000", "spoolsLeft": 1, "totalRemainingG": 240, "anyBrand": true }
  ],
  "alerts": [{ "kind": "warning", "message": "Bambu Lab PETG HF Lake Blue: no spare spool left. Reorder?" }],
  "maintenance": [
    { "title": "Clean the carbon rods", "target": "Workshop P1S", "state": "overdue", "hoursOver": 12 },
    { "title": "Replace the hotend", "target": "0.4 mm hardened steel hotend", "state": "due_soon", "hoursLeft": 4.5 }
  ],
  "accessoryLowStock": [
    { "kind": "hotend", "title": "0.4 mm hardened steel hotend", "inStock": 0, "minInStock": 1 },
    { "kind": "build_plate", "title": "Textured PEI", "inStock": 1, "minInStock": 2 }
  ]
}
```

### Fields

Top level:

| Field | Type | Notes |
| --- | --- | --- |
| `generatedAt` | number | Epoch ms. Informational. |
| `refreshMs` | number | When to fetch again. Default 15000; the TV clamps to 5000-600000. |
| `printers` | array | Empty until printers are connected (Phase 5); the TV shows "No printers yet". |
| `lowStock` | array | Filament running low: product staple rules (too few sealed spools, or fewer grams on hand than the rule's grams limit), then any-brand staples (a rule per filament type + color summed across brands). An any-brand row has the optional `anyBrand: true` (added 2026-12-13; older channels ignore it and draw it like any row): `productName` is `"<type> <color> · any brand"`, `type`/`colorName` the rule's, `material` the type's first word, `hex` the swatch of the product bought last (the shopping item's suggestion), `spoolsLeft`/`totalRemainingG` summed over every matching product. A product staple and an any-brand rule are separate rows. Shown in the compact view's bottom strip with `accessoryLowStock` after them; with `maintenance` the strip has 3 chips, else 4, then "+N more". All three empty = strip hidden. |
| `alerts` | array | Up to 2 shown. Empty = none. |
| `maintenance` | array? | Maintenance jobs due soon or overdue (added 2026-12-12, optional: an older server omits it, an older channel ignores it). Overdue first, then due soon, most used first: the order of the app's Maintenance screen and Home's "Printer upkeep" card, which use the same function (`dueSummary`). At most 20. Empty or missing = nothing shown. |
| `accessoryLowStock` | array? | Hotend and build plate specs with fewer spares in stock than their reorder minimum (added 2026-12-12, optional). The same list as Home's "Reorder:" line (`reorderAlerts`). Kept out of `lowStock`, whose items are always filament (an older channel draws every `lowStock` item with a swatch). Empty or missing = nothing shown. |

Printer:

| Field | Type | Notes |
| --- | --- | --- |
| `id` | string | Stable. |
| `name` | string | the owner's name for it. |
| `model` | string | Display text, e.g. `Bambu Lab P2S`. |
| `online` | boolean | True only while SPOOLROOM's printer sync is connected and has a fresh report from the printer; a last known picture never counts. `false` comes with `state` `offline`, no job fields and no active slot (an alert usually says why). |
| `state` | `idle` \| `printing` \| `paused` \| `finished` \| `failed` \| `offline` | Missing → `offline` / `idle` from `online`. |
| `jobName` | string? | Omit when there is no job. |
| `jobNameEnglish` | string? | English title of `jobName` when that name is in another script (CJK, Cyrillic, ...) and the server has translated it (Claude, in the background, cached). Omitted for Latin-script names, names not translated yet, and when translation is off or over its monthly cap. Added 2026-12-12, backward compatible: older channels ignore it. |
| `progressPct` | number? | 0-100. The bar shows only with a job, or while printing/paused. |
| `remainingMin` | number? | Shown as "1 h 12 min left". |
| `layer`, `totalLayers` | number? | Shown as "Layer 130 / 310" when both are present. |
| `amsUnits` | array | Empty for a printer without AMS. |
| `runout` | object? | Run-out warning, while a print runs (`printing` or `paused`) and a slot's spool may not hold what is still to print; the same warning the Printers screen shows (SPOOLROOM's estimate). The soonest slot when several apply. Fields: `spoolCode` (`S-0066`), `slotLabel` (the slot's `label`, e.g. `A2`), `atPercent` (1-100, 100 = near the end), `text` (ready to draw: `S-0066 may run out around 70 %`). No prices, names or serials. Omitted otherwise. Added 2026-12-13, backward compatible: older channels ignore it. The channel draws `text` in amber under the progress line. |
| `externalSpool` | slot? | The external spool holder, same shape as a slot. Compact view shows it only with a spool in it; detailed view always. |

AMS unit:

| Field | Type | Notes |
| --- | --- | --- |
| `id` | string | |
| `label` | string | e.g. `AMS A`, `AMS 1`. |
| `model` | `ams` \| `ams_lite` \| `ams2_pro` \| `ams_ht` \| other | The TV names the four known values ("AMS 2 Pro" …) and prints anything else as given. |
| `humidityPct`, `tempC` | number? | Shown when present. |
| `slots` | array | In tray order. |

Slot:

| Field | Type | Notes |
| --- | --- | --- |
| `index` | number | 0-based tray index (external holder: any number, e.g. 254). |
| `label` | string | `A1`… as the printer shows it. |
| `state` | `empty` \| `spool` \| `unknown` | `spool`: SPOOLROOM has a spool there. `empty`: the printer reports the tray empty. `unknown`: SPOOLROOM can't name a spool; without `unclaimed` it means the tray hasn't been read yet. `spool` without a `spool` object is drawn as unknown. |
| `active` | boolean | True for the slot feeding the printer (orange outline, "IN USE"), only while the printer is `printing` or `paused`. |
| `spool` | object? | Only when `state` is `spool`. |
| `picture` | object? | Only with `state` `spool` (added 2026-12-12, optional): the spool's product picture, own photo first, else the official store picture (the web app's rule). `key` (32 hex digits, a content hash: a key's image never changes, so the TV caches by key) and `url` (`/api/tv/pictures/<key>`, on the same server, fetched with the TV token). Missing = no picture; the tile shows the swatch only. Unclaimed trays never have one. |
| `unclaimed` | object? | Only with `state` `unknown`: the AMS has read the tray but SPOOLROOM has no spool for it (an RFID spool nobody added, a third-party roll not assigned). `material`, `colorName` (strings, `""` when unknown), `hex` (`#RRGGBB` from the AMS, or null), optional `type` (the filament type from the AMS tray type and sub-brand, e.g. `PLA Matte`; see Spool `type`). The TV shows "Not in SPOOLROOM" with that swatch, type, color name and hex. Added 2026-12-12; an older channel build ignores it and shows "Unknown". |

Spool (third-party filament is first-class: only `code` and `source` are always known):

| Field | Type | Notes |
| --- | --- | --- |
| `code` | string | `S-0042`. |
| `brand`, `line`, `material`, `colorName` | string | `""` when unknown. Never required to be Bambu. |
| `type` | string? | The filament type the TV labels the tile with (added 2026-12-12, optional: an older server omits it and the TV falls back to `material`, then `line`). SPOOLROOM's `filamentType(material, line)` (`src/lib/inventory/filament-type.ts`): the line when it names a variant of the material (`PLA` + `PLA Matte` → `PLA Matte`, `PETG` + `PETG HF` → `PETG HF`), else the material (`PLA` + `PLA Basic` → `PLA`), so a hand-entered material `PLA Matte` and a catalog `PLA` + line `PLA Matte` read the same. `""` when nothing is known. `material` keeps its meaning (the raw material). |
| `hex` | `#RRGGBB` \| null | Never invented. |
| `colors` | `#RRGGBB`[]? | Multi-color filament (2+ values), drawn as equal stripes. |
| `remainingG` | number? | Grams of filament left. |
| `remainingPct` | number? | 0-100, draws the small bar. |
| `source` | `weighed` \| `estimate` \| `ams` | Where the amount comes from. |

Low-stock item: `productName`, `material`, `colorName` (strings), `hex`
(`#RRGGBB` or null), `spoolsLeft` (integer), `totalRemainingG` (number),
optional `type` (as on a spool; added 2026-12-12).

**Text in any script.** Names (`name`, `jobName`, `colorName`, `productName`)
are sent as stored, in any script; MakerWorld print names are often Chinese,
Japanese or Korean. The channel draws them with its bundled CJK font, shows a
missing CJK character as 〓 and leaves out what it can't draw (emoji, other
scripts); a `jobName` with nothing drawable reads "Print (name not shown)".
When `jobNameEnglish` is present the channel shows it after the name ("厨房手机支架 · Kitchen Phone Stand").
The server does not filter them (`roku/README.md`, "Fonts").

Alert: `kind` (`info` \| `warning` \| `error`), `message` (string).

Maintenance job (added 2026-12-12):

| Field | Type | Notes |
| --- | --- | --- |
| `title` | string | The job as the owner named it, e.g. `Clean the carbon rods`. Any script. |
| `target` | string | What it is for: the printer's name, or the hotend / plate (`0.4 mm hardened steel hotend (spare)`). |
| `state` | `due_soon` \| `overdue` | Print hours since it was last done against its interval: overdue at 100 %, due soon from 90 %. Jobs that are fine are not sent. |
| `hoursLeft` | number? | Only with `due_soon`: print hours until it is due (1 decimal). |
| `hoursOver` | number? | Only with `overdue`: print hours past the interval (1 decimal, `0` when it just became due). |

No notes, no "done by" names. The TV is read-only: nothing on it marks a job done.

Accessory low-stock item (added 2026-12-12): `kind` (`hotend` \| `build_plate`),
`title` (the spec, e.g. `0.4 mm hardened steel hotend`, `Textured PEI`), `inStock`
(integer, spares not installed on a printer), `minInStock` (integer, the reorder minimum;
always more than `inStock`).

## `GET /api/tv/pictures/<key>`

Header: `Authorization: Bearer sptv_…`. Added 2026-12-12.

- `200` `image/jpeg`: the picture's thumb (at most 256 px on the long edge), re-encoded from
  SPOOLROOM's WebP as a baseline JPEG on the tile color `#1E1E22` (Roku's Poster documents JPEG
  and PNG; WebP depends on the Roku OS version). `Cache-Control: private, max-age=604800, immutable`.
- `404` (JSON error, `no-store`) for any key that isn't a slot picture on the dashboard right now
  (a spool in a printer slot): the token can't browse other pictures. Also when the file is gone.
- `401` / `429` / `503` as for the dashboard. Rate limits: 120 per TV and 480 per IP per minute.

The TV downloads each new key once (to `tmp:/`, with the header) and keeps it while the channel runs.

## `POST /api/tv/unpair`

Header: `Authorization: Bearer sptv_…`, body `{}` (`application/json`). Response `204`.
Revokes that TV token (sets `revokedAt`, the TV disappears from Settings ›
People › TVs or shows as removed). Idempotent; an unknown token may get `204`
or `401`. The TV clears its token whatever the answer, so the server must not
rely on this call (TVs get unplugged).

## TV token

- Opaque, at least 32 random bytes base64url, prefix `sptv_` (easy to spot in
  logs and secret scanners). Store only `sha256(token)`.
- Grants exactly three things: `GET /api/tv/dashboard`, `GET /api/tv/pictures/<key>` (slot
  pictures on that dashboard only) and `POST /api/tv/unpair`.
  It is not a session, has no member or owner identity, and no other route
  accepts it.
- No expiry by default (a wall display should keep working); revocable at any
  time from Settings › People › TVs.
- The TV keeps it only in its registry (`roRegistrySection "spoolroom"`, key
  per server origin) and never prints or logs it.

## What the TV does (for the server side)

| Situation | TV behaviour |
| --- | --- |
| No server address (build without `--site`) | Shows "Your SPOOLROOM address"; `GET /api/tv/hello` on Connect (10 s timeout), saves it only when it says SPOOLROOM. |
| No token | `pair/start`, show the code, poll every `intervalMs`. |
| Code expires | Calls `pair/start` again by itself. |
| `approved` | Saves the token, fetches the dashboard right away. |
| `200` dashboard | Redraws, waits `refreshMs` (clamped 5 s - 10 min). |
| `401` dashboard | Deletes the token, shows the pairing screen. |
| Other failure | Keeps the last data, shows an offline banner, backs off 5 s → 5 min. |
| Pairing failure | Shows "Can't reach SPOOLROOM", backs off the same way (at least 30 s after a `429`). |
| Timeouts | 15 s for pairing calls, 20 s for the dashboard, 5 s for unpair. |
| "Unpair this TV" | `POST /api/tv/unpair` (best effort), deletes the token, shows a new code. |
| "Change server address" | The same unpair, then forgets the address and shows the address screen. |

## Roku platform notes (research behind the client)

Roku's documentation site refuses automated fetches, so these were read
through its search-indexed pages and a public mirror of the docs
([Econify/roku-docs](https://github.com/Econify/roku-docs), a copy of
developer.roku.com). Anything marked *unverified* was not confirmed in an
official source and needs a real Roku.

- **Structure:** `manifest`, `source/main.brs` (creates the `roSGScreen` and
  scene), `components/*.xml` + `.brs` (SceneGraph components). Zip with the
  manifest at the root. [Developer setup](https://developer.roku.com/docs/developer-program/getting-started/developer-setup.md),
  [Manifest](https://developer.roku.com/docs/developer-program/getting-started/architecture/channel-manifest.md).
- **Networking only in a Task:** `roUrlTransfer` "can only be used in a Task
  node", and `ParseJson()` "should only be used in a Task node".
  [BrightScript support](https://developer.roku.com/docs/developer-program/core-concepts/scenegraph-brightscript/brightscript-support.md).
  A long-lived Task that observes its own fields with a port is the documented
  "continuous server" pattern. [Task](https://developer.roku.com/docs/references/scenegraph/control-nodes/task.md).
- **HTTPS:** `SetCertificatesFile("common:/certs/ca-bundle.crt")` (Roku's
  built-in CA bundle) verifies the server certificate.
  `InitClientCertificates()` only sends Roku's *client* certificate (mutual
  TLS) and is deprecated: "Apps must remove InitClientCertificates() by April
  1, 2027" ([Roku developer forum guide](https://forum.developer.roku.com/t/guide-verifying-roku-requests-with-getdeviceattestation/11642)),
  so the channel does not call it. An async transfer object must stay
  referenced until its `roUrlEvent` arrives; `RetainBodyOnError(true)` keeps
  error bodies. [ifUrlTransfer](https://developer.roku.com/docs/references/brightscript/interfaces/ifurltransfer.md),
  [ifHttpAgent](https://developer.roku.com/docs/references/brightscript/interfaces/ifhttpagent.md).
- **JSON:** `ParseJson(text, "i")` returns case-insensitive associative arrays
  (Roku OS 9.4+); without the flag they are case-sensitive.
  [Global utility functions](https://developer.roku.com/docs/references/brightscript/language/global-utility-functions.md).
  *Unverified:* how a device parses integers above 2^31 (like `generatedAt`);
  the channel never reads that field.
- **Registry:** `roRegistrySection` `Read/Write/Delete/Exists`; writes are
  committed by `Flush()`. Data survives reboots and is removed when the channel
  is uninstalled; about 32 KB per channel.
  [roRegistrySection](https://developer.roku.com/docs/references/brightscript/components/roregistrysection.md),
  [roRegistry](https://developer.roku.com/docs/references/brightscript/components/roregistry.md).
  *Unverified:* whether the registry survives replacing a sideloaded dev
  channel with a newer zip (the README says the owner may have to pair again).
- **Resolution:** `ui_resolutions=fhd` gives a 1920x1080 coordinate space;
  Roku suggests sizes and positions in multiples of 3 so the 2/3 scale to 720p
  stays on whole pixels. [Specifying display resolution](https://developer.roku.com/docs/developer-program/core-concepts/specifying-display-resolution.md).
- **Channel images:** `mm_icon_focus_fhd` 540x405, `mm_icon_focus_hd`
  290x218, `mm_icon_focus_sd` 246x140, `splash_screen_fhd` 1920x1080,
  `splash_screen_hd` 1280x720 (manifest doc tables). Custom manifest keys are
  read with `roAppInfo.GetValue()`. [ifAppInfo](https://developer.roku.com/docs/references/brightscript/interfaces/ifappinfo.md).
- **Fonts:** a Label's `font` can be a Font node whose `uri` is "any
  TrueType/OpenType font file" in the package, with `size` and
  `fallbackGlyph` ("String representation of a Unicode character to display
  when an unsupported glyph is encountered", e.g. `"u0020"`).
  [Font](https://developer.roku.com/docs/references/scenegraph/typography/font.md).
  The roFontRegistry page warns that "font files can quickly get very large"
  and suggests 50 KB or less, which a CJK font can't meet; texture memory
  (20-60 MB by device) is the tighter limit for images, and glyphs are drawn
  into it as needed. [roFontRegistry](https://developer.roku.com/docs/references/brightscript/components/rofontregistry.md),
  [Memory management](https://developer.roku.com/docs/developer-program/performance-guide/memory-management.md).
  **Package size:** Roku's certification criteria cap a published channel
  package at 4 MB (quoted in the [developer forum](https://forum.developer.roku.com/t/package-file-size-limit/8342);
  the criteria page itself was not readable here); older forum posts mention a
  2 MB sideload limit that was later lifted. The channel zip is about 2.2 MB
  with the 2.47 MB font subset. *Unverified:* that this TV loads the CFF
  (OpenType) subset and honors `fallbackGlyph` in that format, and the memory
  the font takes on a low-end Roku.
- **Back key:** `Scene.backExitsScene=false` stops Back from closing the
  scene, so the channel can ask first. [Scene](https://developer.roku.com/docs/references/scenegraph/scene.md).
- **Screensaver:** the Video node's `disableScreenSaver` field: "Set this to
  true to suppress the screensaver".
  [Video](https://developer.roku.com/docs/references/scenegraph/media-playback-nodes/video.md).
  The channel keeps an idle, hidden Video node with that flag. *Unverified:*
  that it works without playing anything (community reports say a Video node
  must exist, not that it must play:
  [forum thread](https://forum.developer.roku.com/t/how-to-keep-the-screen-on-when-displaying-photos/9334)).
  `roAppManager.UpdateLastKeyPressTime()` is not an option: `roAppManager`
  cannot be used in SceneGraph apps, and the same thread reports certification
  rejecting it. A Roku TV's own power-saving timer is separate and not
  controllable by a channel.
- **Developer mode and sideloading:** see `roku/README.md` (remote sequence,
  `rokudev` user, one sideloaded channel at a time).
- **Publishing later:** Roku ended non-certified "private" channels in 2022
  ([Roku developer blog](https://blog.roku.com/developer/beta-channels)). The
  replacement for a small audience is a **beta app** in the free developer
  dashboard: up to 20 testers, deleted and disabled 120 days after it is
  created, updatable within that window. [App publishing guide](https://developer.roku.com/docs/developer-program/publishing/channel-publishing-guide.md).
  *Unverified:* the current per-account beta limit (2021 posts said 10).
  Sideloading has no such expiry, so it stays the plan.
- **Tooling:** [BrighterScript](https://github.com/rokucommunity/brighterscript)
  (`bsc`, validation and staging), [bslint](https://github.com/rokucommunity/bslint)
  (lint rules), [@rokucommunity/brs](https://github.com/rokucommunity/brs)
  (off-device interpreter used by the tests).
