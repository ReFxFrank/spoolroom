# Bambu printer sync

SPOOLROOM can follow your Bambu Lab printers through Bambu Cloud: which spool is in each AMS slot,
what each print used, and the print history. This page explains what it reads, what it never does,
and how to connect.

- [What you get](#what-you-get)
- [Read-only, by design](#read-only-by-design)
- [Connect your Bambu account](#connect-your-bambu-account)
- [The "Ask printers for a full status" switch](#the-ask-printers-for-a-full-status-switch)
- [How grams are booked](#how-grams-are-booked)
- [Printers and models](#printers-and-models)
- [Privacy](#privacy)
- [Troubleshooting](#troubleshooting)

## What you get

- **Live AMS slots** on the Printers screen, Home and the TV: the spool in each slot with its
  picture, color, hex and grams, and the printer's job and progress. On Printers, tap a slot for the
  rest: percent left, where the grams come from, what the AMS reports and whether there is an RFID tag.
- **RFID spools claimed automatically.** A Bambu spool's tag is matched to your inventory; a new one
  asks once to be claimed or added.
- **Third-party spools assigned once.** Tap the slot, pick the spool; the assignment stays until a
  different spool is loaded.
- **Grams per print,** booked to the right spools from Bambu Cloud's task history, and a **print
  history** with filament cost.
- **A run-out warning** while a print runs, when the spool in a slot may not hold what is still to
  print (see [Run-out warning](#run-out-warning)).
- **An AMS cross-check:** where the AMS's own remaining estimate and SPOOLROOM's grams disagree, a
  line under that printer's AMS says so and offers **Weigh it**. **AMS cross-check**, further down on
  Printers, lists those spools with **Use AMS value** as well.
- **The installed nozzle** as the printer reports it, compared with the hotend you recorded.
- **Print hours** for maintenance jobs, hotends and plates.

## Read-only, by design

SPOOLROOM **listens**; it does not control your printers.

- It never sends print, pause, stop, temperature, light, fan or any other command.
- It never writes RFID tags.
- It never uses LAN mode or Developer Mode, and doesn't need them turned on.
- It keeps one subscribe-only connection to Bambu Cloud per account, the same kind of report stream
  the Bambu apps receive.

The one exception is optional and off by default: see the next sections. This is enforced in code:
a single module (`src/lib/printer-sync/request-allowlist.ts`) is the only place that can publish,
it holds only the frozen status-request message, and a test plus a lint rule fail the build if
anything else tries to publish.

## Connect your Bambu account

You need `SPOOLROOM_SECRETS_KEY` in `.env` (the setup script adds it; see
[Configuration](configuration.md#bambu-printer-sync)). Then, as the owner:

1. Open **Settings › Printers** and enter your Bambu account email.
2. Bambu emails you a sign-in code. Type it in.
3. Your printers appear on the **Printers** screen. The first time, it asks a few setup questions
   (which spool is in which slot); after that it follows along on its own.

SPOOLROOM never asks for or stores your Bambu password. It stores only the sign-in token Bambu
returns, encrypted with `SPOOLROOM_SECRETS_KEY`. Bambu sign-ins expire after a while: SPOOLROOM warns
you 7 days before yours does (an alert and a note in Settings), and reconnecting is the same
email-code step. **Disconnect** removes the token at once.

Household members see everything on the Printers screen and can answer its questions (claim a
spool, assign a slot, review a print), but only the owner can connect or disconnect the account.

## The "Ask printers for a full status" switch

Some printers (the P1 series in particular) only send the parts of their status that changed, so
after a restart SPOOLROOM may not know every slot until something changes. Turning on **Ask printers
for a full status** in **Settings › Printers** lets SPOOLROOM send one standard status request (the
same `pushall` request the Bambu apps send):

- once per printer after SPOOLROOM (re)connects, and when you tap **Refresh** on the Printers screen
  (**Refresh from printer** in Settings › Printers);
- at most once every 5 minutes per printer (every 10 minutes for the P1 series).

It is **off by default**. Nothing else is ever sent.

## How grams are booked

When a print ends, SPOOLROOM reads the print's filament use per AMS slot from Bambu Cloud's task
history and books it to the spool in that slot:

- A finished print books the full amount. A failed or cancelled print is scaled by how far it got.
- A slot without a known spool is listed under **Needs your answer** on Printers, and booked when you
  tap **Pick the spool** and choose it.
- **A weigh-in always wins.** Weighing a spool sets its grams; later prints subtract from there.
- Each print is booked once, even after restarts or reconnects.

The full rules are in [How it works](how-it-works.md#printer-sync).

## Run-out warning

Shortly after a print starts, SPOOLROOM looks up the print's planned grams per AMS slot in Bambu
Cloud's task list: at most 3 times in the first 2 minutes (about 20 s, 60 s and 120 s after the
start), once per print, within the same hourly cap and backoff as every other call. Nothing is sent
to the printer. If Bambu Cloud gives no grams per slot, SPOOLROOM uses the last finished print of
the same model on the same slots, if there is one; otherwise it stays quiet for that print.

While the print runs, it compares what each slot still has to print with what the spool in that
slot has left (SPOOLROOM's estimate, minus what this print has already used). When it may not be
enough (with a small margin), you get one notification per print and slot, for example
"Workshop: S-0042 may run out around 70 %", with the grams needed and left, and
**Printers** shows the same line under that printer's AMS, with **Swap**, while it applies. If
another loaded spool of the same filament sits in the same printer, the message names it as the one
AMS backup may switch to (if you turned AMS backup on in the printer). Works the same for third-party
spools you assigned to a slot by hand.
A slot without a spool assigned in SPOOLROOM gets no warning.

## Printers and models

SPOOLROOM was built and tested with the **P1S with AMS** and the **P2S with AMS 2 Pro**. Other Bambu
printers that report through Bambu Cloud (X1, A1, H2 series, AMS lite, AMS HT) use the same report
format and are expected to work. If yours shows something odd, please
[open an issue](../CONTRIBUTING.md#reporting-bugs) with the printer model; **never include your
token, serial number or account email**.

## Privacy

- Traffic goes only between your server and Bambu Cloud, with an honest `SPOOLROOM/<version>` user
  agent, an hourly request cap, and backoff when Bambu's servers are busy, so SPOOLROOM never
  hammers them.
- The token is encrypted at rest and left out of JSON backups.

## Troubleshooting

**"Needs setup" or "Printer sync can't start on this server".** `SPOOLROOM_SECRETS_KEY` is missing or
malformed. Add the key to `.env` (64 hex characters, `openssl rand -hex 32`) and
`docker compose up -d`.

**The sign-in code doesn't arrive.** Check spam, wait a minute and request a new one. Codes expire
quickly.

**A printer says "Waiting", or its slots say "Not reported yet".** Printers send
their full state when something changes, such as a print starting or a spool being loaded. Turn on
**Ask printers for a full status** in **Settings › Printers**, then tap **Refresh** on Printers to get
it right away.

**"Reconnecting" or "Bambu Cloud is blocking SPOOLROOM for now".** SPOOLROOM backs off
on its own when Bambu's servers are slow or rate-limit it, and reconnects later. Nothing needs doing
unless it lasts hours; then check `docker compose logs app`.

**Grams look wrong.** Weigh the spool: a weigh-in resets its grams. On a print's page you can see
how each line was booked and why.
