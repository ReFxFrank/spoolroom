# Getting started

This guide takes you from nothing to SPOOLROOM running at your own address, installed on your
phone. Plan on about 10 minutes.

- [What you need](#what-you-need)
- [1. Point your domain at the server](#1-point-your-domain-at-the-server)
- [2. Get the code and run the setup script](#2-get-the-code-and-run-the-setup-script)
- [3. Start it](#3-start-it)
- [4. Create your account](#4-create-your-account)
- [5. Install it on your phone](#5-install-it-on-your-phone)
- [6. Turn on the optional features](#6-turn-on-the-optional-features)
- [7. Invite your household](#7-invite-your-household)
- [Try it on your computer first](#try-it-on-your-computer-first)
- [Next steps](#next-steps)

## What you need

| | |
| --- | --- |
| **A server** | Any Linux machine that stays on: a small VPS, a home server, a NAS that runs Docker (Intel/AMD or ARM). The app needs a few hundred MB of RAM; building from source instead of using the prebuilt image wants about 2 GB. |
| **Docker** | Docker Engine with the Compose plugin (`docker compose version` should work). |
| **A domain name** | A name such as `spoolroom.example.com` that you can point at the server. Passkeys and the phone app need HTTPS, and SPOOLROOM gets its certificate from Let's Encrypt automatically. |
| **Open ports** | 80 and 443 reachable from the internet, so Let's Encrypt can check the domain. |
| **bash, git, openssl** | Already on almost every Linux server. |

Running SPOOLROOM only on your home network, behind your own reverse proxy, or on a server you
manage from your PC? See [Self-hosting](self-hosting.md) for those setups.

## 1. Point your domain at the server

At your DNS provider, add an `A` record (and an `AAAA` record if the server has IPv6) for your
chosen name, pointing at the server's public IP address.

> **Using Cloudflare?** Set the record to **DNS only** (grey cloud) so Let's Encrypt can reach
> the server directly.

## 2. Get the code and run the setup script

On the server:

```bash
git clone https://github.com/ReFxFrank/spoolroom.git spoolroom
cd spoolroom
scripts/setup.sh spoolroom.example.com
```

Use your own domain, without `https://`. The script writes a `.env` file next to
`docker-compose.yml` with:

- the prebuilt Docker image to use (`SPOOLROOM_IMAGE`, taken from the GitHub account you cloned
  from);
- fresh random secrets for sign-in, the one-time setup token, the key that encrypts your Bambu
  sign-in and the key pair for phone notifications;
- your domain, and the server's time zone (used for dates such as "received on" and "this month").

If the script can't tell where you cloned from, it leaves `SPOOLROOM_IMAGE` commented out and
SPOOLROOM is built from source in step 3. Add `--from-source` to choose that yourself.

It never prints the secrets and never overwrites an existing `.env`. Every setting is explained in
[Configuration](configuration.md); you can edit `.env` any time and restart.

## 3. Start it

```bash
docker compose pull
docker compose up -d
```

This downloads the prebuilt image (a minute or so). Then:

```bash
docker compose ps                                  # app "healthy", caddy "running"
curl -s https://spoolroom.example.com/api/health   # {"status":"ok"}
```

**Building from source instead:** if `SPOOLROOM_IMAGE` is commented out in `.env` (or you ran
`setup.sh --from-source`), skip `pull` and run `docker compose up -d --build`. The first build
takes a few minutes.

The first HTTPS request can take a few seconds while Caddy fetches the certificate. If it doesn't
come, see [Troubleshooting](self-hosting.md#troubleshooting).

## 4. Create your account

1. Show your setup token on the server:

   ```bash
   grep ^SETUP_TOKEN= .env
   ```

2. Open `https://spoolroom.example.com/setup`, paste the token, choose a password and **add a
   passkey** (Face ID, Touch ID, Windows Hello or a security key). Passkeys are the fastest and
   safest way to sign in; the password is the fallback.
3. Turn `/setup` off now that you have an account: blank the token in `.env` and restart.

   ```bash
   sed -i 's/^SETUP_TOKEN=.*/SETUP_TOKEN=/' .env
   docker compose up -d
   ```

You are the **owner**: the only one who can change admin settings (people, the Bambu connection,
alerts, backups and restore). Add a passkey on a second device too. There is no password reset by
email: if you ever lose every passkey and the password, recovery takes a command on the server
([Self-hosting › Troubleshooting](self-hosting.md#troubleshooting), "Locked out").

## 5. Install it on your phone

SPOOLROOM is a Progressive Web App: it installs from the browser, gets its own icon, opens full
screen and keeps working offline.

- **iPhone / iPad (Safari):** open your SPOOLROOM address, tap **Share**, then **Add to Home Screen**.
- **Android (Chrome):** open it, tap the **⋮** menu, then **Install app**.
- **Desktop (Chrome, Edge):** click the install icon in the address bar.

Sign in once in the installed app and add a passkey for that device under **Settings › Passkeys**.

## 6. Turn on the optional features

Everything else works without these. Settings shows which ones aren't ready yet ("Not connected",
"Not configured" or "Not set up").

| Feature | What to do |
| --- | --- |
| **Bambu printer sync** (live AMS, grams per print, print history) | Already has its key from the setup script. Connect your Bambu account in **Settings › Printers**. Read [Bambu printer sync](printer-sync.md) first. |
| **Label photos, order import, print name translation** (Claude) | Needs **your own** Anthropic API key (usage is billed to you) and a server that can reach Anthropic's API. Create a key at [console.anthropic.com](https://console.anthropic.com), put it in `.env` as `ANTHROPIC_API_KEY=...`, run `docker compose up -d`. Set your monthly spending cap in **Settings › Label photos** (default $50). Without a key these three stay off. |
| **Phone notifications** | Already has its keys. On each phone, open **Settings › Alerts** and tap **Turn on notifications on this device**. On iPhone this works in the installed app (step 5). |
| **Discord alerts** | Paste a Discord channel webhook URL in **Settings › Alerts**. |
| **TV dashboard** | A Roku channel you build once and install yourself; on first start the TV asks for your SPOOLROOM address: see [roku/README.md](../roku/README.md). |

## 7. Invite your household

In **Settings › People**, under **Invite someone**, type the person's name and tap **Create invite
link**. Send them the link (it works once, for 24 hours); they open it, choose a sign-in name and add
a passkey and/or password. Household members can do everything except admin, and SPOOLROOM
notes who did what ("by Sam" in a spool's history).

## Try it on your computer first

No domain needed: this runs SPOOLROOM at `http://localhost:3000`, reachable only from your own
computer. You need Docker Desktop (Windows, macOS) or Docker Engine (Linux), plus bash (on Windows,
use Git Bash or WSL).

```bash
git clone https://github.com/ReFxFrank/spoolroom.git spoolroom
cd spoolroom
scripts/setup.sh --local
docker compose -f docker-compose.yml -f docker-compose.local.yml pull app
docker compose -f docker-compose.yml -f docker-compose.local.yml up -d app
```

(From source: `scripts/setup.sh --local --from-source`, then the same `up` command with `--build`
and without `pull`.)

Then open `http://localhost:3000/setup` (use `localhost`, not `127.0.0.1`, or passkeys won't work).
The phone app and phone notifications need a real domain with HTTPS.

On a brand-new install, **Home** offers **Load sample data**: a made-up household of about 40
spools, orders, printers and six months of history, so you can look at every screen before you add
your own. **Remove sample data** on Home (tap it twice) takes it out again (see
[Sample data](user-guide.md#sample-data)).

To move to a real server later, download a backup in **Settings** and restore it on the new install
([Backups](self-hosting.md#backups)).

## Next steps

- [User guide](user-guide.md): adding spools, scanning, labels, printers, shopping and stats.
- [Self-hosting](self-hosting.md): updates, backups and what to do when something breaks.
