# Changelog

All notable changes to SPOOLROOM are listed here, newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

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

