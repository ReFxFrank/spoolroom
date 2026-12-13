# SPOOLROOM on the Roku TV

A Roku channel that shows SPOOLROOM on the big screen: each printer
with its job and progress, every AMS slot with its filament color, hex, color
name and grams left, the slot that is feeding the printer, maintenance that
is due or overdue, low stock (filament, hotends and build plates) and
alerts. It is **read-only**: nothing can be changed from the TV (a
maintenance job is marked done in SPOOLROOM, not on the TV).

**Maintenance and low stock** share one strip at the bottom of the compact
view: "Maintenance" chips (red edge "Overdue by 12 h", amber "Due in 4 h",
the job and what it is for) and "Low stock" chips (filament with its swatch,
hex and spools left; hotends and plates with a small drawn icon and "No
spares, keep 1"). One kind alone gets up to four chips, both share three;
the rest is counted ("+3 more"). Nothing due and nothing low: no strip, and
the slot tiles take the room. The detailed view leaves the strip out.

**Item pictures** (the spool's own photo, else the store picture, as in the
app) show on the tall slot tiles, left of the color swatch; the swatch, color
name and hex stay. The channel downloads each picture once with the TV token
(`ApiTask`, to `tmp:/`, emptied when the channel closes); a spool without
a picture keeps the swatch-only tile, and the short tiles (many units on one
card) show no pictures.

It is not in the Roku Channel Store. You install it yourself ("sideloading")
from your PC, once, and update it the same way.


## Install it (one time)

### 1. Turn on developer mode on the Roku

1. Pick up the Roku remote (the Roku mobile app's remote also works).
2. Press, quickly and without pausing:
   **Home 3 times, Up 2 times, then Right, Left, Right, Left, Right.**
3. A **Developer settings** screen appears. It shows the Roku's address, like
   `http://192.168.1.50`. **Write it down**; that is the Roku's IP address.
4. Choose **Enable installer and restart**, then accept the Developer Tools
   License Agreement.
5. Make up a **web server password** and type it on the TV. It's your own
   password for the Roku's install page: keep it somewhere safe, and never put
   it in a chat or a file in this repo. (It is case-sensitive.)
6. The Roku restarts.

If the sequence doesn't open the screen, try again faster. Roku's guide also
expects a (free) Roku developer account on the Roku account the TV is linked
to; if developer mode won't turn on, sign in at
[developer.roku.com](https://developer.roku.com) with that account and enroll.

**Lost the IP address?** On the Roku: **Settings › Network › About**. It can
change after a router restart; a DHCP reservation in your router keeps it fixed.

### 2. Build the channel file on your PC

You need Node.js 20 or newer. In a terminal, from the SPOOLROOM folder:

```bash
cd roku
npm ci
npm run build
```

This checks the code (zero errors, zero warnings) and writes
**`roku/out/spoolroom-roku.zip`**. The zip works with any SPOOLROOM server: on first start the
TV asks for your address (step 4).

**Optional: bake your address in.** `npm run build -- --site https://spoolroom.example.com`
(your own address, the `APP_URL` in your `.env`) makes a zip that talks only to that server
and skips the address screen; it can't be pointed elsewhere from the TV. The build refuses the
placeholder addresses (`example.com`, `.test` names) for `--site`.

### 3. Upload it to the Roku

1. The PC and the Roku must be on the same home network.
2. In a browser on the PC, open `http://<the Roku's IP>` (for example
   `http://192.168.1.50`).
3. Sign in with user name **`rokudev`** and the web server password from step 1.
4. Click **Upload**, pick `roku/out/spoolroom-roku.zip`, then click
   **Install** (the button may read **Install with zip** or **Replace**,
   depending on the Roku's software).
5. SPOOLROOM starts on the TV and asks for your SPOOLROOM address (or, with an address baked
   in, shows a pairing code right away).

Only one sideloaded channel can be installed at a time; installing another
one replaces SPOOLROOM.

### 4. Type your SPOOLROOM address

1. The TV shows **Your SPOOLROOM address** with `https://` already filled in and an on-screen
   keyboard.
2. Type the address you open SPOOLROOM at on your phone, like `spoolroom.example.com`: move
   with the arrows, press **OK** on a key. The **.com**, **.net** and **.org** keys save
   presses; **Replay** (or the **Delete** key) removes the last character, **Clear** starts
   over.
3. Choose **Connect** (or press **Play**). The TV checks that the address answers as
   SPOOLROOM (`/api/tv/hello`) and then shows a pairing code. If it can't, it says why ("Can't
   reach ...", "answers, but it isn't a SPOOLROOM server") and you can fix the address.

Only `https://` addresses are accepted, just the address (no `/page` after it). Plain
`http://` works only for a server on your home network (`192.168.x`, `10.x`, `172.16-31.x`,
`localhost`), for testing. The TV remembers the address; it never needs it again unless you
change it.

### 5. Pair the TV

1. The TV shows a 6-character code, like `ACD 479`, and a countdown.
2. On your phone, open SPOOLROOM › **Settings › People › TVs** and type the
   code in **Code on the TV** (spaces and lowercase are fine), then tap
   **Find TV**.
3. SPOOLROOM shows the name and model the TV sent. If that's your TV, change
   **Name in SPOOLROOM** if you like and tap **Approve** (or **Decline**).
4. The TV switches to the dashboard within a few seconds.

Only you (the owner) can pair TVs; household members see "Ask <you> to pair a
TV". The TVs list shows each TV's name, model, paired date and when it was last
seen, with **Rename** and **Revoke** (tap twice). A revoked TV goes back to the
pairing screen on its next refresh.

Codes last about 10 minutes; a new one appears by itself. The TV only gets a
view-only key that you can revoke any time in Settings › People › TVs; it
never sees your password or passkey.

## Using it

| Remote | What it does |
| --- | --- |
| **OK** | Switch between the compact view (two printers side by side, maintenance and low stock) and the detailed view (one printer, bigger tiles, spool codes, brand, weighed / estimated) |
| **Left / Right** | Previous / next printer when they don't all fit (detailed view, or 3+ printers) |
| **\*** (Options) | Refresh now, **Unpair this TV**, or **Change server address** (only when the address was typed on the TV; it unpairs and asks for the address again) |
| **Replay** | Refresh now |
| **Back** | Asks before leaving the channel |

The dashboard refreshes every 15 seconds (SPOOLROOM can change that). If the
TV loses the connection, it keeps showing the last data with a yellow banner
("Can't reach SPOOLROOM … showing data from 3 min ago") and retries on its own.

**Screensaver:** the channel asks the Roku not to start the screensaver while
it is open. A Roku TV can still turn itself off after hours without a button
press (its power-saving setting, under the TV's Settings › System › Power);
that is up to the TV, not the channel.

**Revoke or move the TV:** Settings › People › TVs in SPOOLROOM → Revoke. The
TV goes back to the pairing screen on its next refresh. From the TV itself:
**\*** › Unpair this TV.

**Move it to another SPOOLROOM server** (or fix a typo in the address): **\*** › Change server
address, on the dashboard or the pairing screen. The pairing screen shows the address it talks to
in small print at the bottom left.

## Update it

1. Get the new code (`git pull`), then `cd roku`, `npm ci`, `npm run build` (add
   `-- --site https://<your SPOOLROOM address>` if you bake your address in).
2. Open `http://<the Roku's IP>`, sign in as `rokudev`, **Upload** the new
   `out/spoolroom-roku.zip` and click **Replace** (or **Install**).

The TV may ask for the address or to be paired again after an update; if so, do
steps 4 and 5 again. (The Roku normally keeps a channel's saved data, but this has
not been checked for sideloaded updates yet.) The pairing is kept per address, so a
TV given the same address it was paired with goes straight back to the dashboard.

The zip is about 2.2 MB since 2026-12-12: it carries a font for Chinese,
Japanese and Korean print names (see "Fonts" below). The upload works the same
way.

## Remove it

- **The channel:** on the install page (`http://<the Roku's IP>`, user
  `rokudev`) click **Delete**. Or, on the Roku home screen, highlight
  SPOOLROOM, press **\*** and choose **Remove channel**. Then revoke the TV in
  SPOOLROOM › Settings › People › TVs.
- **Developer mode:** press the same sequence (Home ×3, Up ×2, Right, Left,
  Right, Left, Right) and choose **Disable installer and restart**.

## For development

```bash
cd roku
npm ci
npm run build     # bsc compile + bslint, zero errors/warnings, then out/spoolroom-roku.zip (checked: manifest, source, components, images, fonts only); the TV asks for the address
npm run build -- --site https://spoolroom.example.com   # the same with the address baked in
npm test          # contract tests against the mock + BrightScript tests in an off-device interpreter
npm run mock      # mock SPOOLROOM TV API on http://0.0.0.0:8787 (fictional data, auto-approves pairing)
npm run images    # regenerate the channel posters, splash and mark (src/images)
npm run font      # rebuild src/fonts/SpoolroomCJK-Regular.otf (downloads Noto Sans CJK once, pinned by SHA-256)
npm run preview   # after a build: draws the dashboard, the address screen and pairing off-device to out/preview-*.png (needs the repo root's pnpm install and Chrome)
```

**Try the channel against the mock:** run `npm run mock` on your PC, find the
PC's LAN address (`ipconfig` on Windows), then
`npm run build -- --server http://<pc-ip>:8787` and upload that zip. The title
reads "SPOOLROOM (dev)". The pairing code is approved automatically after a few
polls. A dev build has the mock's address baked in, so it skips the address screen; to
try that screen against the mock, use a plain `npm run build` and type
`http://<pc-ip>:8787` on the TV (allowed because it is a home-network address). Mock controls: `POST /mock/offline` and `/mock/online` (banner),
`POST /mock/revoke` (401 → pairing screen). Rebuild without `--server` before
installing for real. A dev build keeps its own token: the real token is never
sent to the mock.

Layout:

| Path | What |
| --- | --- |
| `src/manifest` | Channel manifest; `spoolroom_server` (empty: the TV asks; `--site` / `--server` fill it in the zip), `spoolroom_keep_awake` |
| `src/source/main.brs` | Creates the screen and scene; exits when the scene asks |
| `src/components/MainScene.*` | Modes (address / pairing / dashboard), remote keys, dialogs, screensaver flag |
| `src/components/ApiTask.*` | The only network and registry code (a long-lived Task); owns the token and the server address (checks it with `/api/tv/hello`); downloads slot pictures to `tmp:/` |
| `src/components/ServerAddressView.*` | "Your SPOOLROOM address": its own on-screen keyboard for web addresses |
| `src/components/DashboardView.*` | Printers, AMS slot tiles, maintenance and low stock strip, alerts, offline banner |
| `src/components/PairingView.*` | Code, instructions, countdown |
| `src/components/ChoiceDialog.*` | Exit / options / unpair dialogs |
| `src/components/common/values.brs` | Safe JSON reads, hex rules, text formatting, address rules (`ParseServerAddress`, `BakedServer`) (shared) |
| `src/components/common/ui.brs` | Palette, labels (font choice, shrink-to-fit), panels, meters, swatches |
| `src/fonts/` | `SpoolroomCJK-Regular.otf` (Noto Sans CJK subset) and its license `OFL.txt` |
| `mock/server.mjs` | Mock TV API (no dependencies); slot pictures from `mock/pictures/` (drawn by `scripts/gen-mock-pictures.mjs`) |
| `scripts/build.mjs`, `scripts/zip.mjs` | Build and zip (no zip tool needed) |
| `scripts/gen-images.mjs` | Posters, splash and mark, drawn in code |
| `scripts/subset-font.mjs` | Builds the CJK font subset (`npm run font`) |
| `scripts/preview.mjs`, `test/brs/preview_probe.brs` | Off-device PNG previews of the dashboard, the address screen and pairing (`npm run preview`) |
| `test/fixtures.mjs` | Dashboard variants for the view tests and previews (CJK names, one printer, many units) |
| `test/` | `node --test` suites; `test/brs/*.brs` run in `@rokucommunity/brs` |

Rules the code follows (from docs/development.md):

- Swatches are solid fills (the exact hex as an opaque Rectangle color) on a
  neutral two-part ring, with the hex and color name always next to them.
  Nothing is blurred, tinted or translucent; dialogs use an opaque backdrop.
  An unknown hex is a neutral checker and the text "No hex", never a guess.
  The TV uses square chips because SceneGraph has no circle without image
  blending.
- Third-party filament needs nothing Bambu: every spool field except `code`
  and `source` may be empty.
- A tray the AMS has read but SPOOLROOM has no spool for (`slot.unclaimed`)
  shows "Not in SPOOLROOM" with the AMS's swatch, color name and hex; a tray
  not read yet shows "Unknown, not read yet".
- The token lives only in the registry, is read and written only in
  `ApiTask`, and is never printed (`bslint` fails the build on any `print`).

### Slot tiles

When a card has room (the usual one AMS per printer, side by side or alone),
slot tiles are tall: a wide swatch band, then the filament type ("PLA Matte",
"PETG HF", "PLA Silk+"), grams with a thicker bar (amber at 15 % or less), the
color name and the hex; the detailed view adds brand, spool code and where the
grams come from. An AMS with the external spool sits in one row of five
narrower tiles. Text shrinks to fit and wraps to a second line before it is
cut; only very long names get "...". When tall tiles don't fit (two AMS units
in the compact view, for example), the tiles fall back to the short strip and
"+N more" as before. The type label comes from the server's `type` field;
an older server without it shows the material.

### Fonts

The Roku system font draws Latin text only. Print, printer, spool and color
names with Chinese, Japanese or Korean characters are drawn with
`src/fonts/SpoolroomCJK-Regular.otf`, a subset of **Noto Sans CJK SC Regular**
(release Sans2.004, https://github.com/notofonts/noto-cjk), licensed under the
**SIL Open Font License 1.1** (`src/fonts/OFL.txt`, shipped in the zip).
Latin text, numbers and labels keep the system font. The subset has 12,617
characters: Latin, Greek, Cyrillic, punctuation, full-width forms, all kana,
the 2,350 Hangul syllables of KS X 1001, and 9,237 Han characters (GB 2312,
Big5 level 1, JIS X 0208 level 1). It is 2.47 MB (about 2.1 MB in the zip);
Roku's certification guideline caps a published channel package at 4 MB and its
font docs warn that fonts load into memory, so the full 16 MB font is out.

Characters the subset lacks: a rare Han or Hangul character shows as the
geta mark (〓), the usual stand-in for a missing CJK character, via the font's
`fallbackGlyph`; characters from other scripts and emoji are left out of the
text (so "🦖 Dino" reads "Dino"), and a print name with nothing left reads
"Print (name not shown)". Never boxes.

**Checked here:** `bsc` + `bslint` (0 errors, 0 warnings), the zip contents,
the mock against the contract, the views built and filled with the mock
data in an off-device BrightScript interpreter (the address screen driven with
remote keys there), the address rules, and `npm run preview` images
of those views (browser fonts standing in for Roku's). **Not checked on a Roku:**
the address screen's keys and focus on a real remote (and whether the Roku mobile
app's keyboard reaches it), the `/api/tv/hello` check and the saved address in
the registry, "Change server address",
how it looks (fonts, sizes, truncation; the shrink-to-fit uses
`boundingRect()` on the device and an estimate off-device), the bundled
OpenType (CFF) font and its `fallbackGlyph`, the HTTPS call to
the SPOOLROOM server, remote keys and focus, the dialogs (the interpreter has no
LabelList), the screensaver flag, registry persistence across updates, and
speed on a real device.

Sources: Roku's [developer setup](https://developer.roku.com/docs/developer-program/getting-started/developer-setup.md)
(remote sequence, `rokudev`, one sideloaded app), [channel manifest](https://developer.roku.com/docs/developer-program/getting-started/architecture/channel-manifest.md),
[app publishing guide](https://developer.roku.com/docs/developer-program/publishing/channel-publishing-guide.md)
(beta apps: 20 testers, 120 days); more in [`docs/tv-api.md`](../docs/tv-api.md#roku-platform-notes-research-behind-the-client).
