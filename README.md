<div align="center">

<img src="public/icons/icon-192.png" width="88" height="88" alt="">

# SPOOLROOM

**Your 3D printer filament, from the box to the last gram.**

A self-hosted web app that tracks every spool you own, reads your Bambu Lab AMS live,
books the grams each print uses and tells you what to buy next. Installs on your phone
like an app and works offline.

[Get started](docs/getting-started.md) ·
[User guide](docs/user-guide.md) ·
[Configuration](docs/configuration.md) ·
[Self-hosting](docs/self-hosting.md) ·
[Development](docs/development.md)

<br>

<img src="docs/images/inventory-desktop.png" alt="The Inventory screen on a desktop: a table of spools with color swatches, hex codes, product, spool code, status, grams remaining and location" width="900">

</div>

<br>

<table>
  <tr>
    <td width="25%"><img src="docs/images/home-phone.png" alt="Home on a phone: counts of sealed, open and loaded spools, and recently added spools"></td>
    <td width="25%"><img src="docs/images/printers-phone.png" alt="Printers on a phone: four AMS slots with spool pictures, swatches, grams and RFID badges"></td>
    <td width="25%"><img src="docs/images/prints-phone.png" alt="Print history on a phone: each print with its printer, filament swatches, grams and cost"></td>
    <td width="25%"><img src="docs/images/menu-phone.png" alt="The More menu on a phone, grouped into Filament, Printers, Money and App"></td>
  </tr>
</table>

<sub>Screenshots show the app's test data.</sub>

## Why SPOOLROOM

Most filament trackers want you to type everything in. SPOOLROOM tries to do the typing for you:
scan the barcode on the box, take a photo of the label, paste the order confirmation, or let the
printer report what is loaded. You confirm; it remembers.

It is built around Bambu Lab printers, but **third-party filament is first-class everywhere**: no
feature needs an RFID tag, a Bambu barcode or a Bambu catalog entry.

## Features

**Inventory**
- Every spool with its color (swatch, color name and hex), material, location, grams left and full history
- Spool codes (`S-0042`) and printable QR labels; scan a label to open the spool
- Count mode to enter the spools you already own in seconds, weigh-ins, bulk move, a drying log, archive instead of delete
- Pictures: your own photo, the maker's store picture, or a drawn spool in the real color

**Adding spools without typing**
- Scan box barcodes with the phone camera or a USB scanner; unknown barcodes are learned once
- About 20,000 colors from BambuStudio, the Open Filament Database and SpoolmanDB behind brand → line → color pickers
- Optional, with your own Anthropic API key: photograph a label and Claude reads brand, material, color, weight and barcode; paste an order email, screenshot or PDF to add the whole order. You confirm everything, and a hard monthly spending cap applies

**Bambu Lab printers (read-only)**
- Live AMS slots on every printer, RFID spools claimed automatically, third-party spools assigned once and remembered
- Grams per print from Bambu Cloud task history, booked to the right spools; failed prints scaled by progress
- Print history with filament cost per print and per model, with English titles for print names in other scripts (needs the Anthropic API key)
- SPOOLROOM only listens. It never sends commands, never writes RFID tags and never uses LAN or Developer Mode ([details](docs/printer-sync.md))

**Around the printer**
- Hotends and build plates: stock, what is installed where, print hours, a catalog of Bambu and popular third-party parts
- Maintenance jobs that come due by real print hours, with suggested intervals you can accept or change

**Shopping, alerts and money**
- Staples (one product, or any brand of a type and color) put themselves on the shopping list when stock runs low
- Alerts as an in-app badge, a phone notification or a Discord message
- Reorder from past orders; purchases with tax and shipping split over their spools
- Stats: spend per month, grams used by material, cost per kg by brand, most-used colors

**Everywhere**
- Installable app (PWA) for phone and desktop, light and dark, built phone-first
- Works offline: weigh-ins, moves, scans and ticks queue on the phone and sync later with their original times
- Household members: invite people with a link; they can do everything except admin
- A Roku TV channel shows printers, AMS slots, maintenance and low stock on the big screen; type your address on the TV once and pair it with a code ([roku/](roku/README.md))
- Home Assistant sensors for spool levels, low stock, runs-out forecasts, prints and maintenance, with a read-only token you can revoke ([Home Assistant](docs/home-assistant.md))

## Quick start

You need a server (any Linux machine or VPS) with **Docker** and a **domain name** pointed at it.
Ports 80 and 443 must be reachable for the automatic HTTPS certificate.

```bash
git clone https://github.com/ReFxFrank/spoolroom.git spoolroom && cd spoolroom
scripts/setup.sh spoolroom.example.com    # your domain; writes .env with fresh secrets
docker compose pull && docker compose up -d
```

This downloads the prebuilt image, so there is no build to wait for. To build it yourself
instead, run `scripts/setup.sh --from-source spoolroom.example.com` and `docker compose up -d --build`.

Open `https://spoolroom.example.com/setup`, enter the setup token (`grep ^SETUP_TOKEN= .env`),
choose a password and add a passkey. That's it.

Want to look around first? Run it on your own computer at `http://localhost:3000`:

```bash
scripts/setup.sh --local
docker compose -f docker-compose.yml -f docker-compose.local.yml pull app
docker compose -f docker-compose.yml -f docker-compose.local.yml up -d app
```

Want to look around first? On a fresh install, **Load sample data** on Home fills every screen with a
made-up household, and **Remove sample data** takes it out again.

The full walkthrough, with DNS, the optional features and installing the app on your phone,
is in **[Getting started](docs/getting-started.md)**.

> **Optional features need their own setup.** Label photos, order import and print name
> translation work only after you add **your own Anthropic API key** to the server's `.env` and the
> server can reach Anthropic's API. Printer sync needs your Bambu account connected, phone
> notifications need HTTPS and a one-tap opt-in per device, and Discord alerts need a webhook.
> Without them those features simply stay off; everything else works.
> See [Configuration](docs/configuration.md).

## Documentation

| Guide | What's in it |
| --- | --- |
| [Getting started](docs/getting-started.md) | Install, first sign-in, phone install, inviting your household |
| [User guide](docs/user-guide.md) | Every screen and workflow, from scanning to stats |
| [Bambu printer sync](docs/printer-sync.md) | Connecting your Bambu account, what is read, what is never sent |
| [Configuration](docs/configuration.md) | Every `.env` setting, what it turns on, how to generate it |
| [Self-hosting](docs/self-hosting.md) | Updates, backups and restore, logs, a dedicated server, reverse proxies, troubleshooting |
| [How it works](docs/how-it-works.md) | The rules behind grams, costs, stats, alerts and offline sync |
| [Development](docs/development.md) | Local setup, tests, project layout, conventions |
| [TV channel](roku/README.md) · [TV API](docs/tv-api.md) | The Roku channel and the API it uses |
| [Home Assistant](docs/home-assistant.md) | Read-only sensors for Home Assistant, a copy-paste setup and the API reference |

## Built with

Next.js 16 (App Router, React 19, TypeScript strict) · Tailwind CSS v4 · SQLite with Drizzle ORM ·
passkeys (WebAuthn) with an argon2id password fallback · Serwist service worker ·
Vitest and Playwright · Docker Compose with Caddy for automatic HTTPS.

One container and one SQLite file: no external database, no queue, no cloud account needed.

## Privacy and security

- **Your data stays on your server.** No analytics, no telemetry, no phoning home.
- The only outside services are ones you turn on: Bambu Cloud for printer sync, Anthropic's API for
  label photos, order import and name translation, push services for phone notifications, and Discord
  if you add a webhook. Catalogs and store pictures are fetched politely from public sources.
- Sign-in with passkeys first and an argon2id-hashed password as fallback, with throttled attempts and
  database-backed sessions. Secrets live only in `.env` on the server; the Bambu sign-in is encrypted at rest.
- **Your API keys stay yours.** This repository contains no keys. A key you add lives only in your own
  server's `.env`, which git ignores; SPOOLROOM never sends it to the browser, writes it to logs or puts
  it in backups, and uses it only for the Claude features you turn on.
- Found a security problem? Please see [SECURITY.md](SECURITY.md).

## Contributing

Bug reports, ideas and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE). Catalog data and fonts keep their own licenses: see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

SPOOLROOM is an independent project. It is not made by, affiliated with or endorsed by Bambu Lab,
BIQU, Roku, Anthropic or any filament brand; their names are used only to say what SPOOLROOM works with.
