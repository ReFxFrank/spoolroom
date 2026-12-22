# Self-hosting

Everything you need to keep SPOOLROOM running: updates, backups, logs, other ways to host it, and
fixes for common problems. If you haven't installed it yet, start with
[Getting started](getting-started.md).

- [How it fits together](#how-it-fits-together)
- [Updating](#updating)
- [Backups](#backups)
- [Restore](#restore)
- [Logs and health](#logs-and-health)
- [Behind your own reverse proxy](#behind-your-own-reverse-proxy)
- [Home network only](#home-network-only)
- [Dedicated server, deployed from your PC](#dedicated-server-deployed-from-your-pc)
- [Security checklist](#security-checklist)
- [Troubleshooting](#troubleshooting)

## How it fits together

```
Internet ──80/443──> caddy (HTTPS certificate, security headers, compression)
                       └──> app:3000 (Next.js, runs as a non-root user, read-only file system)
                              └── /data  (Docker volume "spoolroom_data")
                                    ├── spoolroom.db       the SQLite database (everything you entered)
                                    └── images/own, images/official   your photos, and a cache of store pictures
```

| What | Where |
| --- | --- |
| Settings and secrets | `.env` next to `docker-compose.yml` |
| Database and pictures | Docker volume `spoolroom_data` |
| HTTPS certificates | Docker volume `spoolroom_caddy_data` (keep it, so certificates aren't re-issued) |
| Database changes (migrations) | Applied automatically when the app starts |

Background work (printer sync, catalog import, pictures, alerts, translation) runs inside the app
container. There is nothing else to schedule except backups.

## Updating

With the prebuilt image (the default; `SPOOLROOM_IMAGE` is set in `.env`):

```bash
cd spoolroom
scripts/backup.sh                 # a backup first, always
git pull                          # scripts and compose file
docker compose pull
docker compose up -d
docker compose ps                 # wait for "healthy"
```

`latest` is the newest release. To stay on one version, pin it in `.env`, for example
`SPOOLROOM_IMAGE=ghcr.io/refxfrank/spoolroom:0.1.0`, and change the number when you want to update.

If you build from source (`SPOOLROOM_IMAGE` is commented out), use `git pull` and
`docker compose up -d --build` instead of the `pull` and `up` lines.

The app applies any database changes when it starts. If an update goes wrong, go back to the
version you had (pin the previous number in `.env`, or `git checkout <previous tag>` when building
from source, then `docker compose up -d` / `up -d --build`) and [restore](#restore) the backup you
just took.

Read the release notes before updating; they list anything you need to do by hand (rarely more
than a new optional `.env` key).

## Backups

Your data is one SQLite file plus your own photos. There are two kinds of backup, and it's worth
having both.

### On the server: `scripts/backup.sh`

```bash
scripts/backup.sh                 # writes ./backups/spoolroom-<time>.db.gz (+ -photos.tar.gz)
```

It uses SQLite's online backup inside the running app, so it is safe while people use SPOOLROOM,
and checks the copy before saving it. Backups older than 14 days are deleted
(`SPOOLROOM_BACKUP_KEEP_DAYS` changes that). Run it nightly from cron:

```bash
crontab -e
# then add:
15 3 * * *  cd /home/you/spoolroom && scripts/backup.sh >> backups/backup.log 2>&1
```

Copy backups off the server now and then (another machine, cloud storage): a backup on the same
disk doesn't help if the disk dies.

### In the app: Settings › Your data

The owner can tap **Download backup (JSON)** to get a backup of everything entered in the app and restore it on any
SPOOLROOM install, for example when moving to a new server. It leaves out caches that rebuild on
their own (catalogs, store pictures, translations) and secrets: after restoring, connect your Bambu
account again and turn phone notifications back on. Own photo files are not inside the JSON; copy
them with `scripts/backup.sh` and restore them as shown below.

## Restore

### From a JSON backup

Sign in as the owner, open **Settings › Restore from backup**, choose the file and type `RESTORE`
to confirm. The current data is replaced.

### From a `scripts/backup.sh` database backup

```bash
cd spoolroom
gzip -t backups/spoolroom-<time>.db.gz          # check the file
docker compose stop app
docker compose run --rm --no-deps -T --entrypoint sh \
  -v "$PWD/backups/spoolroom-<time>.db.gz:/restore.db.gz:ro" app -c '
    set -e
    keep=/data/pre-restore-$(date +%s); mkdir -p "$keep"
    for f in spoolroom.db spoolroom.db-wal spoolroom.db-shm; do [ -e "/data/$f" ] && mv "/data/$f" "$keep/"; done
    gunzip -c /restore.db.gz > /data/spoolroom.db'
docker compose start app
```

The database you replaced is kept in the volume under `/data/pre-restore-<time>/` until you remove it.

### Your own photos

```bash
docker compose exec app mkdir -p /data/images
gunzip -c backups/spoolroom-<time>-photos.tar.gz | docker cp -a - "$(docker compose ps -q app):/data/images/"
docker compose restart app
```

## Logs and health

```bash
docker compose ps                         # state and health of both containers
docker compose logs -f --tail 200 app     # the app (printer sync, background jobs, errors)
docker compose logs --tail 100 caddy      # HTTPS certificates and requests
curl -s https://spoolroom.example.com/api/health
```

Logs are rotated by Docker (5 files of 10 MB per container). They never contain secrets, tokens,
photos or your Bambu sign-in.

## Behind your own reverse proxy

Already running Traefik, nginx, Caddy or a tunnel for other services? Skip the bundled Caddy and
start only the app:

1. Publish the app port to your proxy. For a proxy on the same machine, create
   `docker-compose.override.yml`:

   ```yaml
   services:
     app:
       ports:
         - "127.0.0.1:3000:3000"
   ```

2. Start only the app: `docker compose pull app && docker compose up -d app` (or `docker compose up -d --build app` when building from source).
3. Proxy `https://spoolroom.example.com` to `http://127.0.0.1:3000`. Your proxy must:
   - serve HTTPS (passkeys and the phone app need it) and pass the original `Host` header;
   - pass `X-Forwarded-For` so sign-in throttling sees real client addresses;
   - pass the `Authorization` header (the TV and [Home Assistant](home-assistant.md) send their tokens in it);
   - not buffer `/api/printer-sync/events` (a Server-Sent Events stream for live printer updates);
   - allow uploads up to 30 MB (label photos, order PDFs, backup restore).

`ops/caddy/Caddyfile` shows the full set of headers and cache rules the bundled setup uses; copy
what your proxy supports.

## Home network only

SPOOLROOM needs HTTPS on a real host name for passkeys and the installable phone app. On a home
network you can still get that without opening ports:

- a **tunnel** (Cloudflare Tunnel, Tailscale Funnel) in front of the app, as in
  [Behind your own reverse proxy](#behind-your-own-reverse-proxy); or
- **Tailscale** with HTTPS certificates for your tailnet name (`spoolroom.<tailnet>.ts.net`), and the
  app published to the tailnet only.

Set `APP_URL`, `WEBAUTHN_RP_ID` and `SPOOLROOM_DOMAIN` to that name. For a quick look on one
computer, `http://localhost` works too ([Getting started](getting-started.md#try-it-on-your-computer-first)).

## Dedicated server, deployed from your PC

For a VPS that runs only SPOOLROOM, `ops/` has a complete, hardened setup you drive from your own
computer over SSH. It is what the project itself runs in production:

- `ops/deploy.sh <ssh-alias> bootstrap` hardens a fresh Ubuntu 24.04/26.04 server: firewall
  (22/80/443 only), fail2ban, automatic security updates, Docker, a locked-down `spoolroom` system
  user, nightly backups with 14-day retention.
- `ops/deploy.sh <ssh-alias> init-env spoolroom.example.com` writes `/srv/spoolroom/shared/.env` with
  fresh secrets on the server itself, so they never pass through your PC.
- `ops/deploy.sh <ssh-alias>` ships your committed `HEAD`: a backup first, a new image per release,
  health-checked before it goes live, the last 5 releases kept.

| Command | What it does |
| --- | --- |
| `ops/deploy.sh <alias> status` | Current release, containers, health, latest backup |
| `ops/deploy.sh <alias> releases` | Releases on the server |
| `ops/deploy.sh <alias> rollback [id]` | Back to the previous (or a given) release, no rebuild |
| `ops/deploy.sh <alias> logs app 300` | Recent logs (`app` or `caddy`) |
| `ops/deploy.sh <alias> restart` | Re-create the containers after editing the server `.env` |
| `ops/deploy.sh <alias> backup` | A backup now |
| `ops/deploy.sh <alias> restore <file>` | Restore a backup from `/srv/spoolroom/backups` |
| `ops/deploy.sh <alias> recover-owner` | A one-time owner recovery link ([Locked out](#troubleshooting)); `--cancel` revokes it |

Setup, step by step:

1. Create the server with your SSH key for the `ubuntu` user (or any sudo user) and point your
   domain at it.
2. Add a host alias to `~/.ssh/config` on your PC:

   ```
   Host my-spoolroom
     HostName 203.0.113.10
     User ubuntu
     IdentityFile ~/.ssh/my_spoolroom_ed25519
     IdentitiesOnly yes
   ```

3. Run, from the repository on your PC (Git Bash or WSL on Windows):

   ```bash
   ops/deploy.sh my-spoolroom bootstrap
   ops/deploy.sh my-spoolroom init-env spoolroom.example.com
   ops/deploy.sh my-spoolroom
   ```

4. Read the setup token on the server and finish in the browser:

   ```bash
   ssh my-spoolroom 'sudo -u spoolroom grep ^SETUP_TOKEN= /srv/spoolroom/shared/.env'
   ```

   Open `https://spoolroom.example.com/setup`. Afterwards blank `SETUP_TOKEN` in
   `/srv/spoolroom/shared/.env` (`sudo -u spoolroom nano …`) and run `ops/deploy.sh my-spoolroom restart`.

Read `ops/deploy.sh` and `ops/server/*.sh` before running them: they change the server's firewall,
SSH and users, and assume a server dedicated to SPOOLROOM.

## Security checklist

- Blank `SETUP_TOKEN` once your account exists.
- Add a passkey on each device you use; the password is the fallback.
- Keep `.env` mode 600 and out of git (the setup script does both).
- Keep the server patched (`unattended-upgrades` on Ubuntu) and Docker up to date.
- Back up nightly and copy backups off the server.
- Only the owner can invite people, connect the Bambu account, change alerts and restore backups.
  Remove people you no longer share with in **Settings › People**; that signs them out everywhere.
- Revoke TVs and [Home Assistant](home-assistant.md) tokens you no longer use in **Settings › People**. Each one can read your inventory.

## Troubleshooting

**The site doesn't load or the certificate fails.** Check that the DNS record points at the server
(`dig +short spoolroom.example.com`), that ports 80 and 443 are open in every firewall (the server's
and your cloud provider's), and that a Cloudflare record is set to "DNS only". Then
`docker compose logs caddy` says what Let's Encrypt answered.

**The app container restarts or is "unhealthy".** `docker compose logs app` names the problem. The
usual ones: `APP_URL` is missing or not `https://`, or `WEBAUTHN_RP_ID` doesn't match the host in
`APP_URL`. Fix `.env` and `docker compose up -d`.

**"Setup is disabled".** `SETUP_TOKEN` is blank. Generate one (`openssl rand -hex 32`), put it in
`.env`, `docker compose up -d`, and blank it again after setup.

**Passkeys don't work.** They need HTTPS on the exact host in `WEBAUTHN_RP_ID` (or `http://localhost`,
not `127.0.0.1`). Changing the domain later means adding new passkeys; sign in with the password.

**"Not configured", "Not set up" or "Needs setup" next to a feature.** The matching `.env`
key is missing or malformed: [Configuration](configuration.md) lists them.

**Printer sync says it is waiting or reconnecting.** See
[Bambu printer sync › Troubleshooting](printer-sync.md#troubleshooting).

**The image build runs out of memory.** Add swap (2 GB is enough) or build on a bigger machine.

**Locked out.** There is no reset-by-email, on purpose: getting back into the owner account takes
shell access to the server. If you lost every passkey and the password, make a one-time recovery
link on the server, in the folder with `docker-compose.yml`:

```bash
docker compose exec app node /app/ops/recover-owner.mjs
```

(With the [dedicated server setup](#dedicated-server-deployed-from-your-pc), from your PC:
`ops/deploy.sh my-spoolroom recover-owner`, which runs
`sudo -u spoolroom bash /srv/spoolroom/current/ops/server/recover-owner.sh` on the server.)

It prints a link like `https://spoolroom.example.com/recover/<token>` once, to your terminal only.
The link works once and for 30 minutes, and making a new one cancels the older one. Open it in your
browser, choose a new password (and leave the box that also removes the owner's passkeys ticked if a device was
lost), then add a passkey on the next screen. Every other owner sign-in is signed out, the
owner's remembered devices are forgotten and alert notifications are turned off on all of the
owner's devices, so a lost phone stops getting them (turn them on again in **Settings › Alerts** on
each device you use); household members stay signed in and keep their notifications. **Settings › Password**
says when the account was recovered, so a recovery is never silent. Treat the link like a password:
don't paste it into chat or email. Made one you don't need? `docker compose exec app node
/app/ops/recover-owner.mjs --cancel`.

To avoid needing this: add a passkey on at least two devices (say, your phone and your computer)
and keep the password in a password manager. A household member who is locked out: the owner
removes them in **Settings › People** and sends a new invite.
