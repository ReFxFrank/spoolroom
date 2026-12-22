# Changelog

All notable changes to SPOOLROOM are listed here, newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.7.1] - 2026-12-22

### Changed

- Print names in any other language get an English title next to them, also French, German, Spanish
  and others written in Latin letters ("Boule de noël · Christmas Ornament"). Before, only names in
  other scripts, such as Chinese, were translated. English names stay as they are. Each new print
  name is now sent to Claude once, which costs a small fraction of a cent. The switch in Settings ›
  Label photos turns it off.

## [0.7.0] - 2026-12-22

### Changed

- A new look for every screen: your spools in 3D, in their real colors and as full as they are, on a
  grey ground, light and dark. The running print and the AMS units are shown the same way, and
  changes are animated. Where a device can't show 3D you see drawn spools in the same colors, and
  with reduced motion nothing is animated. Settings › General › "3D spools on this device" turns 3D
  off.
- Home opens with the print that is running, or the last one; with several printers you pick which
  one. Without synced printers it opens with the kilograms on hand and your newest spools. What waits
  for you (run-out warnings, questions about printers, low staples, maintenance, drying) is one list,
  "Needs you".
- Inventory: spools stand on shelves on a phone. Elsewhere you can switch between Table and
  Shelf. Brand, material and the other filters are behind the filter button in the search field.
- A spool's page: Weigh, Move, Dry and the next step are buttons with an icon, the rest is under
  "More actions". You can turn the 3D spool with a finger.
- Stats opens with the grams used and a chart of grams per month in the filament's own colors.
- Shopping opens with the number of pieces to buy. An alert mentions push or Discord only when sending
  it failed.
- Settings opens with a list of its sections, most of them with their state.
- Pictures: your own photo comes first everywhere (on Printers it is in the slot's sheet). Store
  pictures of filament show only on the spool's and the product's page. Hotends and plates keep
  theirs in lists too.
- Printers: whether a spool has an RFID tag, its percent and where its grams come from are in the
  sheet that opens when you tap a slot.
- Maintenance: jobs that aren't due yet are folded behind "All jobs".

### Added

- Inventory: a Low filter for open and loaded spools with less than a quarter left.
- A spool's page: Use, a chart of the grams left over time.
- Pages of their own for an address that doesn't exist and for a screen that fails to load.

### Known issues

- When the graphics process of Chrome crashes while 3D spools are shown, Chrome can close the page
  too. This is rare; reload the page if it does. If it keeps happening on a device, turn off
  Settings › General › "3D spools on this device" there.

## [0.6.1] - 2026-12-14

### Changed

- Updates take effect by themselves: after a new version is deployed, an open app or tab switches
  to it at a safe moment (the next tap on a link, coming back to the app, or a minute idle on
  screen), never while you're typing, have a sheet open or have changed something on the page.
  Installed apps look for a new version when they come back to the front and every few minutes.
- Screens stay current: coming back to the app after 15 seconds or more re-reads the figures, and an
  open screen left idle refreshes once a minute (not while a field has focus or a sheet is open).
  No manual refresh or closing the app needed to see changes made on another device.

## [0.6.0] - 2026-12-13

### Added

- Run-out warning on the TV and in Home Assistant: a printing printer shows "S-0066 may run out
  around 70 %" in amber under its progress line on the Roku channel (new Roku zip needed; older ones
  ignore it), and Home Assistant gets `printers[].runout` and `summary.runoutWarningCount` with a
  "may run out" sensor in the example YAML.
- Projects: group prints into a project ("Garage shelves") from a print's page or by ticking several
  on Prints. Each project shows its prints, success rate (finished out of the prints that ended),
  grams, filament cost per currency ("N prints without a price" instead of a guess), time printed
  and filament by color. Prints can be filtered by project. Deleting a project only ungroups its
  prints.
- Sale alerts for staples: once a day SPOOLROOM reads each staple's store page (one request per
  product per day, a few seconds apart, an honest user agent) and sends a notification when the
  price drops by 5 % or 1.00 or the filament is back in stock, with the old price and what you last
  paid. The product page's Price watch card shows the price, stock, lowest seen and last paid, with
  Check now; Home's Staples card tags it On sale. Only prices a store publishes as Shopify product
  data or schema.org offers are read (Bambu Lab's US store included); other pages say "Can't watch
  this store". Push on and Discord off by default, with a per-person switch.
- Print queue: a list of models you plan to print next (**Add to queue** on Prints by model, Will
  it fit? or a print's page, or the queue's own form), each with how many times and a note, in the
  order you set. SPOOLROOM adds up the filament the queue needs from each model's last finished
  print (+5 % margin), shows per filament what is in stock and loaded in printers and what is
  missing, and **Add missing to Shopping list** files one item per short filament without
  duplicating what is already on the list. A finished print of a queued model on a synced printer
  counts by itself; Home shows the next few under "Up next".

## [0.5.0] - 2026-12-13

### Added

- Run-out warning: while a synced print runs, SPOOLROOM compares the grams it still needs (from
  the print's plan in Bambu Cloud, read at most 3 times in its first two minutes, or the last
  finished print of the same model) with what the loaded spool has left, and pushes "S-0042 may run
  out around 70 %" early. The running print's card on Printers shows it too. Nothing is sent to the
  printer. Push on and Discord off by default; the per-person print push switch covers it.
- Export to a spreadsheet: Settings › Export downloads spools, purchases, print history and usage
  as CSV files for Excel, Numbers or Google Sheets (UTF-8, local times, money as plain numbers with
  a currency column). Replaces the earlier spools and purchases CSV links, which still work.
- Will it fit?: pick a model you printed before (Prints by model, a print's page, or
  `/prints/fit`) and SPOOLROOM checks the spools loaded in each printer against the grams its last
  finished print used, with a 5 % margin you can turn off. Each filament reads fits, short by N g or
  not loaded, matched by product or by type and color name (third-party spools too), with spools
  from your shelves to load instead. Models never printed to the end show no guess.

## [0.4.0] - 2026-12-13

### Added

- Weekly summary: once a week (Sunday 18:00 server time by default; the owner picks the day and
  hour in Settings › Alerts) one push or Discord post with the week's prints, grams used, filament
  cost and money spent, what is low or runs out soonest, and maintenance coming up. A quiet week
  sends nothing. Push on and Discord off by default; each person can turn it off for themselves,
  and the owner can send a test to their own devices.
- Home Assistant link: read-only sensors for spool levels, low stock, how long each staple lasts,
  printers and their AMS slots, maintenance due and the last print. The owner makes a token in
  Settings › People › Home Assistant (shown once, revocable); Home Assistant's RESTful integration
  reads `/api/ha/v1/state` with it. Setup, a copy-paste `configuration.yaml` and the v1 contract:
  [docs/home-assistant.md](docs/home-assistant.md).

## [0.3.0] - 2026-12-13

### Added

- Runs-out forecast: SPOOLROOM works out how fast you use each filament (the last 60 days) and
  shows "about 3 weeks left" on the product page, Home's staples, the shopping list and any-brand
  staples. With too little history it says so instead of guessing. Staple rules get a third limit,
  "Days left under N days", so you are reminded before you run out.
- Print-done notifications: when a synced print finishes, fails or is cancelled, one push with the
  printer, the print name, how long it took, the grams taken from each spool and the filament cost;
  tapping it opens the print. Switches per kind in Settings › Alerts (push on, Discord off by
  default), and each person can turn print pushes off for themselves. Prints that ended before the
  upgrade are never announced.

## [0.2.0] - 2026-12-13

### Added

- Sample data: on a fresh install, **Load sample data** fills every screen with a made-up
  household (fictional brands, spools, purchases, usage history, staples, hotends, maintenance and
  drying) so you can try SPOOLROOM before entering your own. **Remove sample data** takes out
  exactly those rows and never anything you added. Alerts from sample data are never sent to
  phones or Discord.
- Owner account recovery: if the owner loses every passkey and the password, a command run on the
  server prints a one-time link (valid 30 minutes) to set a new password. Using it signs out every
  owner session, forgets remembered devices and turns off the owner's phone notifications, and
  Settings shows that a recovery happened. See [Self-hosting](docs/self-hosting.md).
- Roku: one channel zip now works with any server. On first start the TV asks for your SPOOLROOM
  address, checks it and then pairs; Options (*) can change it later. Building with `--site` still
  bakes an address in.
- Prebuilt Docker images for linux/amd64 and linux/arm64 on every release, so setup is download
  and start.

## [0.1.0] - 2026-12-13

First public release.

### Added

- Inventory of every spool from purchase to empty: status, location, remaining grams, weigh-ins,
  count mode, bulk moves, archive instead of delete and a full history.
- Scanning: barcodes and QR codes through the phone camera or a keyboard-style scanner, receiving
  a delivery, learned barcodes and printable spool labels.
- Filament catalogs (BambuStudio colors, Open Filament Database, SpoolmanDB) with a brand, line
  and color picker, official store pictures and your own photos.
- Label photos, order import and print name translation with Claude, using your own Anthropic key
  and a monthly spending cap.
- Read-only Bambu Lab printer sync: live AMS slots, RFID claims, grams per print, print history
  and cost.
- Shopping list, low-stock rules, alerts (in app, web push, Discord), reorder from past orders,
  drying log, hotends, build plates and maintenance by print hours, and stats.
- Installable phone app that keeps working offline and syncs its queued changes later.
- Households: passkey and password sign-in, one-use invite links, who-did-what attribution.
- Roku TV dashboard channel.
- Docker Compose install with automatic HTTPS, backup and restore scripts, and a
  prebuilt multi-architecture image (`linux/amd64`, `linux/arm64`).

