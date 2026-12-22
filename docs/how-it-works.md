# How it works

The rules behind the numbers SPOOLROOM shows. Useful when a figure surprises you, and for anyone
changing the code. Code comments that mention these rules point here.

- [Data basics](#data-basics)
- [Grams left on a spool](#grams-left-on-a-spool)
- [Printer sync](#printer-sync)
- [Costs](#costs)
- [Print history](#print-history)
- [Stats](#stats)
- [Staples, shopping and alerts](#staples-shopping-and-alerts)
- [Offline sync](#offline-sync)
- [Catalogs and pictures](#catalogs-and-pictures)
- [Name translation](#name-translation)
- [Time zone](#time-zone)
- [Accessories and maintenance](#accessories-and-maintenance)
- [TV pairing](#tv-pairing)
- [Home Assistant tokens](#home-assistant-tokens)
- [Accessibility](#accessibility)
- [Security model](#security-model)

## Data basics

- **One SQLite file** holds everything (WAL mode, foreign keys on). Migrations in `drizzle/` run when
  the app starts and only ever add tables and columns.
- **Weights are grams** (decimals allowed), **money is integer cents** with a currency per purchase,
  **times are epoch milliseconds**, **hex colors are `#RRGGBB`** (AMS values may carry alpha).
- **Spools are never deleted.** Archive keeps them out of the way while their history, costs and
  stats stay correct. A product with spools can't be deleted either.
- **Third-party filament is first-class.** No feature requires a Bambu field, an RFID tag, an EAN-13
  barcode or a seeded catalog row.
- **Every change is an event** with who made it (the owner, a member, or "from the printer") and
  when, so history can always explain a number.

## Grams left on a spool

A spool's remaining grams come from a chain of events, newest figure first:

- A **weigh-in** (scale reading minus the empty spool weight) or a **remaining set by hand** is a
  person's figure, and **a person's figure always wins.** Nothing automatic overwrites it.
- **Print bookings** subtract each print's grams after that figure.
- For an RFID spool whose newest figure is not a person's, SPOOLROOM **follows the AMS's own
  estimate** when it drifts more than 5 % of the spool's net weight (at least 10 g) from SPOOLROOM's
  figure, but never for a slot a running or not-yet-booked print uses.
- After a weigh-in, if the AMS later disagrees by more than that tolerance, the spool's page and
  **AMS cross-check** on Printers offer **Use AMS value** instead of changing anything on their own.
- **Empty** sets the spool to 0 g and keeps what it had, so **Not empty** on the spool's page, or
  **Put back in use** at its AMS slot, can restore it.

## Printer sync

- One subscribe-only MQTT connection to Bambu Cloud per account, run inside the app. It never
  crashes the web server; every failure is caught and retried with backoff.
- **Read-only:** only `src/lib/printer-sync/request-allowlist.ts` can publish, and only two frozen
  status-request messages, at most once per 5 minutes per printer (10 for the P1 series), and only
  with the owner's switch on. A test and a lint rule fail the build on any other publish.
- **Sign-in:** Bambu's email code only; no Bambu password exists anywhere in SPOOLROOM. The token
  is encrypted with AES-256-GCM using `SPOOLROOM_SECRETS_KEY`, kept out of JSON backups, and never
  used past its expiry (about 90 days; warning 7 days ahead).
- **HTTP to Bambu Cloud** uses an honest user agent and an hourly cap (60 calls). A Cloudflare
  challenge pauses automatic calls for 6 hours, `429` honors `Retry-After`, server errors back off
  exponentially. Cooldowns survive restarts. There are no workarounds for blocks.
- **Slots:** an RFID tag links a slot to its spool. A tag-less spool stays assigned until the slot
  reports a different tray; putting the same third-party tray back restores its spool if that spool
  is still free.
- **Booking a print:** the slicer's grams per slot from the one Bambu Cloud task lookup per print,
  scaled by progress for failed or cancelled prints and split at an AMS backup switch. Each booking
  carries the print's task id, so it can never be booked twice. A slot's share is skipped when a
  person weighed that spool after the print started using it (the scale already saw that use).
- **Run-out warning:** up to 3 Bambu Cloud task lookups in the first 2 minutes of a print (once per
  print) give its planned grams per slot (else the last finished print of the same model on the same
  slots). Needed from now = plan x (1 - progress); left now = the spool's remaining minus what this
  print has used so far; a warning goes out once per print and slot when left now is under needed
  plus a margin (5 %, at least 5 g). The check itself reads only the database.
- **Restore or wipe** turns running prints into review items, so nothing points at spools from the
  old database.

## Costs

A spool's cost is its share of its purchase total:

- The **purchase total** is the stored total, else subtotal + shipping + tax − discount, else the
  sum of its spool prices plus extras.
- It is split **by spool price** when every spool of the purchase is priced, otherwise **by net
  grams**. A spool without a purchase costs its own price.
- **Cost of some grams** = grams × spool cost ÷ the spool's net grams when new.
- Fractions of a cent are summed and rounded once per currency. Unknown prices are left out of
  totals and shown as "no price", never as zero.

## Print history

- **What a print used** is the per-slot grams Bambu Cloud reports for it (scaled for failed prints).
  The print's total counts every line, booked to a spool or not, since the filament was used either way.
- Each line says why it was booked or not ("No spool was in AMS 1 slot 2 when the print started.").
- The printer reports a cancelled print the same way as a failed one, so the filter is "Failed or
  cancelled". A print whose end SPOOLROOM never saw is "End not seen".
- **Models** group prints by name: Unicode NFKC, trimmed, whitespace collapsed, lower-cased. Nothing
  else is stripped. Success rate = finished ÷ (finished + failed or cancelled).

## Stats

Everything is computed from purchases, spools and events on each request; nothing is cached.

- **Months** are calendar months in the server's [time zone](#time-zone).
- **Spend per month:** each purchase's total in the month it was ordered (else received, else
  created), per currency. A priced spool without a purchase counts its own price.
- **Grams used:** each spool's events in time order. **A drop is use** in the month it happened,
  whatever caused it (print, weigh-in, AMS reading, marked empty). **A rise is a correction**: it takes
  grams back from that spool's most recent use first, and is never counted as use. A spool's starting
  weight is never use. So a print booked at 150 g followed by a weigh-in 30 g heavier counts 120 g.
- **Cost per kg by brand:** what the brand's spools cost ÷ their net weight when new, for spools with
  a known cost.
- **Most-used colors:** grams used per product, top 8.
- **Used per month** stacks the same 8 colors and puts the rest under "Other colors".
- Charts are plain HTML and CSS. The charts by month open as a table with **Show as table**; the
  lists show each value next to its bar. Only grams by color are drawn in filament colors;
  materials, brands and money are not.

## Staples, shopping and alerts

- A **staple** fires when the sealed count is below its minimum and/or the grams on hand are below its gram
  minimum. **Ordered spools cover the shopping list** but not the
  on-hand count, so you still see the alert until the order arrives.
- An **any-brand staple** sums every non-archived product of one material and color name (by name,
  never by hex). It is separate from product staples, and suggests the product you bought last.
- One evaluator opens and clears alerts and automatic shopping items, keyed by subject, so each
  subject has at most one open alert and one list item. On first run it takes a quiet baseline instead
  of alerting about everything at once. It runs every 60 seconds and after stock changes.
- Delivery: in-app badge always; web push per device; Discord if configured. Each is attempted once
  with a timeout and its result shown on the alert. Read state is per person; dismissing is shared.

## Offline sync

- Everyday writes (weigh-in, set remaining, status, dried, move, bulk move, receive by scan, count
  mode, drying, maintenance done, shopping ticks) go through one endpoint, `POST /api/offline/write`,
  online and offline alike.
- Each change gets a unique key when it is made. The server stores keys for 30 days and answers a
  repeat with the stored result, so a retried request never writes twice. Changes older than 30 days
  are refused.
- Changes replay oldest first; one that fails holds back later changes **for the same spool** only.
  Backoff runs from 5 seconds to 5 minutes. A signed-out session keeps the queue and asks to sign in.
- **Changes apply at the time they were made**, not when they synced. For remaining grams the
  newest figure wins; an older late weigh-in is kept in history only.
- A change belongs to the person who made it and is only sent by that person's session.
- Offline reading: the service worker keeps recently viewed everyday pages (network first, 14 days,
  at most 120 pages) and a snapshot of the spool list for offline scans. All of it is deleted on
  sign-out.

## Catalogs and pictures

- **Catalogs** are imported from BambuStudio's filament color table, the Open Filament Database and
  SpoolmanDB (in that order of preference when they overlap), automatically after start and from
  **Settings › Catalogs › Update now**. A catalog color becomes one of your products only when you use
  it. Your own edits to a product always win over a re-import. Sources and licenses:
  [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md).
- **Never invented:** a hex, code, barcode or care interval that a source doesn't show is left blank.
- **Pictures:** your own photo always comes first. Without one, filament is shown as a spool in its
  own color, as full as the spool is, in 3D where the device can; the maker's store picture shows
  only on the spool's and the product's page (and in the TV's slots). Hotends and plates show the
  store picture, else a drawing.
  Store pictures come from the product's store page (Shopify product data, structured data or
  `og:image`) through a guarded fetcher: HTTPS only, public addresses only (checked at connect time),
  manual redirects, timeouts and size caps. Images are re-encoded to WebP (256 px and 1200 px) and
  served only to signed-in users.
- **Bambu store links** for Bambu filament come from a checked table of the US store's product pages;
  a link someone set by hand is never replaced.

## Name translation

Print names in other languages (French, German, Chinese, Russian, …) get a short English title from
Claude Haiku in the background, one name every 20 seconds. Each distinct name is sent once ever, and
Claude also decides whether it is English already; such a name stays as it is. It shares the label photo switch,
spending cap and spend log, and has its own switch and hourly limit. Failures back off and give up
after three tries; without a key or with the cap reached, the original name is simply shown.

## Time zone

Dates without a time ("received on"), "today" defaults, displayed dates and "this month" use the
server's local time zone, `SPOOLROOM_TZ` (default UTC). UTC would put evening entries on the next day
for most people, so set it to your zone; the setup script does. Changing it later shifts how
existing dates display.

## Accessories and maintenance

- **Print hours** come from the printer's print jobs (a running job counts at most 72 hours) plus a
  starting figure you can enter. A hotend or plate counts only the hours it was installed, so moving
  it to another printer keeps its hours.
- **Jobs** come due by print hours: due soon at 90 % of the interval, overdue past it.
- **Suggested jobs** are SPOOLROOM's own starting intervals. Makers' guides describe the care step
  (linked on each suggestion) but rarely give hours, so the screens say "SPOOLROOM suggests", never
  that a maker does. Suggestions are only offered; you add or dismiss them.
- The printer-reported nozzle is compared with the hotend you recorded, and a mismatch asks which
  hotend is on now.

## TV pairing

One channel zip works for every server: on first start the TV asks for its SPOOLROOM address and
checks it with the public `GET /api/tv/hello` (it only answers that this is SPOOLROOM) before it
saves it; a build can also bake the address in. The Roku channel then uses a device-code flow
([TV API](tv-api.md)): the TV shows a short code, the owner
approves it in Settings, and the TV receives a view-only token. Only SHA-256 hashes of tokens are
stored, wrong codes are throttled, and requests are rate limited per address, per network and per TV.
TV routes never read cookies or sessions; revoking a TV takes effect on its next refresh.

## Home Assistant tokens

The owner makes a named token in Settings › People › Home Assistant; it is shown once and only its
SHA-256 is stored. It opens `GET /api/ha/v1/state` and nothing else, never a session: the route
ignores cookies, is rate limited per address and network first and per token after the token
checks out, and writes nothing but the token's last-used time (at most once a minute). The answer is
built from the same rules as Home, the shopping list and the TV (staples, the runs-out forecast,
maintenance due, printer sync's online rule), with no prices, names or serial numbers. Tokens are
not in the JSON backup. Details: [Home Assistant](home-assistant.md).

## Accessibility

Every screen is checked with axe (WCAG 2.2 AA) on phone and desktop, light and dark, in the test
suite. Targets are at least 44 px on phones, inputs use 16 px text there (no zoom on iPhone), charts
by month have tables, and colors are never the only signal. 3D pictures are hidden from screen
readers: the text next to them says the same. With reduced motion set on the device, nothing is
animated.

## Security model

- **Accounts:** one owner and invited household members. Passkeys (WebAuthn) first, argon2id
  passwords as fallback, throttled per account and per address, sessions stored in the database
  and revocable. `/setup` needs the one-time `SETUP_TOKEN` and only works until an owner exists.
- **Owner recovery:** no email reset. A command run on the server (`ops/recover-owner.mjs` in the
  app container) prints a one-time `/recover/<token>` link, valid 30 minutes; only its SHA-256 is
  stored. Using it sets a new owner password and signs every other owner session out, and Settings
  shows when it happened. Anyone who can run it already has the server, so it adds no new way in.
- **Authorization:** every data read and write checks the session on the server; owner-only actions
  check the owner role, and a test lists every one of them. The request proxy is only a first gate.
- **Requests:** state-changing routes check `Origin` against `APP_URL`; uploads are size-capped.
- **Secrets** live only in the server's `.env`; API keys and printer tokens never reach the browser
  or the logs.
- **No telemetry,** and outside services are contacted only for features you turn on.
- **Containers** run as a non-root user with a read-only file system and all capabilities dropped.
