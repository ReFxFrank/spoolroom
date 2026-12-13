# Changelog

All notable changes to SPOOLROOM are listed here, newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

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

