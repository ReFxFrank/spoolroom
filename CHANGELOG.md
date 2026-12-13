# Changelog

All notable changes to SPOOLROOM are listed here, newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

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

