# User guide

A tour of SPOOLROOM, screen by screen. On a phone the main screens sit in the bottom bar
(**Home, Inventory, Scan, Shopping, More**); on a computer they are in the sidebar, grouped into
**Filament**, **Printers** and **Money**, with **Settings** at the bottom.

- [The basics](#the-basics)
- [Adding spools](#adding-spools)
- [Scanning](#scanning)
- [Inventory and the spool page](#inventory-and-the-spool-page)
- [Locations and labels](#locations-and-labels)
- [Drying](#drying)
- [Printers and the AMS](#printers-and-the-ams)
- [Print history](#print-history)
- [Hotends, build plates and maintenance](#hotends-build-plates-and-maintenance)
- [Staples, shopping and reordering](#staples-shopping-and-reordering)
- [Purchases and order import](#purchases-and-order-import)
- [Alerts](#alerts)
- [Stats](#stats)
- [Sample data](#sample-data)
- [Offline](#offline)
- [Household members](#household-members)
- [TV dashboard](#tv-dashboard)
- [Home Assistant](#home-assistant)
- [Keyboard shortcuts](#keyboard-shortcuts)

## The basics

- **Product:** a filament you can buy, such as *Bambu Lab PLA Matte, Charcoal*: brand, line,
  material, color (name and hex), net weight, barcode and store link.
- **Spool:** one physical spool of a product, with its own code (`S-0042`), status, location and
  grams left. Statuses: **Ordered → Sealed → Open → Loaded** (in a printer) **→ Empty**, and
  **Archived** for spools you want out of the way. Spools are never deleted, so their history and
  costs stay correct.
- **Colors** always show as a solid swatch with the color name and hex next to it, so you never
  have to guess from a screen's color rendering.
- Every change is kept in the spool's history with who did it and when.

## Adding spools

Pick whichever is quickest for what's in front of you:

| You have | Do this |
| --- | --- |
| A box with a barcode | **Scan** it. A known barcode fills in brand, line and color; an unknown one asks once and is remembered. |
| A spool or box label | **Take a photo** (needs Claude, see [Configuration](configuration.md)). It reads brand, material, color, weight and barcode, shows how sure it is about each, and saves nothing until you confirm. |
| An order confirmation | **Purchases › Import** the email text, a screenshot or a PDF. Every line becomes an *ordered* spool. |
| A few spools already on your shelf | **Count** mode (Inventory › Count), see below. |
| Nothing but the spool | **Add spools** and pick brand → line → color from about 20,000 catalog colors, with swatches. Type a 5-digit Bambu code or a color name to jump straight to it. |
| A filament no catalog knows | Add it by hand: name, material, color and hex. Third-party filament works everywhere. |

Adding several of the same? Set the quantity; each spool gets its own code.

**Receive** (under Filament) is for deliveries: scan everything in the box and the matching
*ordered* spools become *sealed*, with the date. Items on the shopping list that the delivery covers
are ticked off.

## Scanning

The **Scan** button opens the camera (or press **S** on a computer). It reads EAN/UPC barcodes on
boxes and the QR codes on SPOOLROOM's own labels. A USB or Bluetooth barcode scanner works too:
scan anywhere in the app.

What happens next depends on what you scanned:

- **A spool label:** the spool's quick actions: weigh in, mark open or empty, move, dry, open the page.
- **A known product barcode:** add a spool of it, or receive an ordered one.
- **An unknown barcode:** link it to a product once; next time it's known. Mistakes can be fixed in
  **Settings › Learned barcodes**.

## Inventory and the spool page

**Inventory** lists every spool. Filter by status with the chips, search by code, brand, material,
color or batch, sort, and **Group by product** to see how many of each you have. On a computer it's
a table; on a phone, cards. Select several spools for bulk actions such as **Move** or **Dry**.

**Count** mode is the fastest way to enter spools you already own: pick the product, set how full
it is and where it lives, tap **Add**, repeat. The location stays set for the next spool, and it
works offline.

A spool's page has everything about it: the picture, color, grams left with a **weigh-in** (enter
the scale reading; the empty spool weight is subtracted), status buttons, location, purchase and
cost, drying, the prints it was used in, and the full history.

**Pictures:** each item shows your own photo if you added one, otherwise the maker's store
picture, otherwise a drawn spool in the filament's color. **Find picture** looks it up again, **Use a
link** takes a picture from a product page you paste.

## Locations and labels

**Locations** are your shelves, drawers, dry boxes and printers, nested as deep as you like
("Rack 2 › Shelf 3"). Printer AMS slots are locations too.

**Labels** prints QR labels for spools (several Avery sheet layouts, PDF). Scanning a label later
opens that spool. Each label shows the code, color and product.

## Drying

Start a drying session for one spool or several (spool page, bulk select, or a scan). Running
sessions show their progress on cards and on Home; **Done** records the drying date on each spool.
**Mark dried today** records a drying you did without a timer.

SPOOLROOM flags spools that have been open too long (30 days by default; change it per material in
**Settings › Drying**; spools kept in a dry box are exempt). The **Drying log** keeps the history.

## Printers and the AMS

With [Bambu printer sync](printer-sync.md) connected, **Printers** shows each printer's state, the
current job and progress, and every AMS slot with the spool in it: picture, swatch, hex, color
name, grams and whether that number is weighed, estimated or the AMS's own reading.

- **RFID spools** (Bambu filament) are matched to your inventory automatically; a spool SPOOLROOM
  doesn't know yet asks to be claimed or added.
- **Third-party spools** have no tag: tap the slot once and pick the spool. The choice sticks until
  the slot changes.
- A slot whose spool you marked empty, while the AMS still reads filament, offers **Put back in use**.
- **Refresh from printer** asks for an up-to-date status (only if you turned that on; see
  [Bambu printer sync](printer-sync.md)).
- While a print runs, a line such as "S-0042 may run out around 70 %" appears on the printer's
  card when the spool in a slot may not hold what is still to print (SPOOLROOM's estimate).

Without printer sync, record what's in each slot by hand under **Locations**.

## Print history

**Prints** lists every print by day with its printer, result, filament swatches, grams and filament
cost. Filter by printer, result or name. A print's page shows each spool's grams and why it was (or
wasn't) booked. **By model** groups repeated prints: how often, how often they succeed, and what
they cost. Print names in other scripts get an English title next to them (with Claude configured).

### Will it fit?

Before printing a model again, tap **Will it fit?** on its row in **By model** or on one of its
prints (or open `https://spoolroom.example.com/prints/fit` and pick the model). SPOOLROOM takes the
grams of the last print of that model that **finished**, adds a 5 % margin (at least 2 g; you can
turn it off) and checks each printer:

- For each filament, it looks for a loaded spool of the same product, then for the same filament
  type and color name from any brand (third-party spools count the same; a matching hex alone never
  does). Only the fullest matching spool counts: two half spools in the AMS aren't added up.
- Each filament reads **Fits**, **Short by N g** or **Not loaded**. When short or not loaded, it
  suggests spools from your shelves: "Load S-0071 (1,000 g, Shelf A)".
- Grams left are SPOOLROOM's estimate (weigh-ins, the AMS and booked prints), so weigh a spool
  that matters.
- A model that never printed to the end has no answer: failed or cancelled prints only count what
  they used before they stopped, so SPOOLROOM doesn't guess.

Printers you set up by hand work too, as long as their AMS slots are set up and the spools are in them.

### Projects

**Projects** (in **More**, next to Prints) add up what a whole job took, for example "Garage
shelves". Make one on the Projects screen, then add prints to it:

- on a print's page, pick the project in its **Project** card (or **New project…** to make one
  there), or
- on **Prints**, tap **Add to a project**, tick the prints and pick the project. A print belongs to
  one project at a time; adding it elsewhere moves it.

A project shows its prints, the **success rate** (finished out of the prints that ended; failed and
cancelled count, running prints don't), grams, filament cost, time printed and the filament used by
color. Prints whose spool has no price are counted as "N prints without a price" rather than
guessed. **Mark done** moves a finished project to the bottom of the list; **Delete project** only
ungroups its prints, which stay in Prints with their grams and cost. Projects aren't part of the
JSON backup (neither is the print history they group).

### Print queue

**More › Print queue** is the list of models you plan to print next. Add a model with **Add to
queue** on its row in **By model**, on **Will it fit?** or on one of its prints, or pick it in the
queue's **Add a model** form. Adding a model that is already queued raises its count instead of
adding it twice. Each item has how many times to print it and an optional note; move items up or
down to set the order.

- **Filament for the queue** adds up what every queued model needs: times to print × the grams of
  its last finished print (the same rule as Will it fit?), plus a 5 % margin (at least 2 g) on each
  filament. For each filament it shows what you have in stock (sealed, open and loaded spools), how
  much of that is loaded in printers, and whether it is **Enough** or **Short by N g**. Spools of the
  same filament type and color name from another brand count toward it, as in Will it fit?.
- Models that never printed to the end show **Grams not known** and stay out of the totals.
  Filament that wasn't tied to a spool in that print is listed under **Check by hand**.
- **Add missing to Shopping list** adds one item per short filament: enough spools to cover the
  shortfall, less any spools of it already on order. A filament that is already on the list is
  left alone, and the screen says what was added and what was already there.
- **Printed** marks one print as done. A print of a queued model that finishes on a synced printer
  after you queued it counts by itself, and the item says so; turn that off per item under
  **Change**. Items with nothing left move to **Printed**, where **Print again** puts one back.
- Home shows the next few items under **Up next** while the queue isn't empty.

## Hotends, build plates and maintenance

**Accessories** tracks hotends and build plates: what you have in stock, what is installed on which
printer, and the print hours each one has done. Pick them from a built-in catalog of Bambu and
popular third-party parts, or add your own. Set a minimum stock to get reorder alerts.

**Maintenance** holds jobs that come due by **print hours** (due soon at 90 %, overdue past the
interval): clean the rods, check the belts, clean the nozzle. **Add SPOOLROOM's suggested jobs**
offers a starting set for each printer and each hotend or plate; every interval is a suggestion
you can change, and the source of each care step is linked. **Mark done** keeps a log of who did
what and when.

## Staples, shopping and reordering

A **staple** is something you always want on hand. On a product page, set a minimum number of
sealed spools and/or a minimum number of grams. Or make an **any-brand staple** ("any brand of
PLA Matte Charcoal") that counts every product of that material and color.

When a staple runs low it goes on the **Shopping** list by itself (and comes off again when stock
is back), with the product you bought last suggested. Add your own items too. **Copy as text**
gives you the list for a message or a store's search box.

**How long will it last?** SPOOLROOM looks at how much of a filament you actually used in the last
60 days (prints, weigh-ins and remaining set by hand, counted the same way as Stats) and shows how
long what you have on hand lasts at that pace: "about 5 days left", "about 3 weeks left", "more
than 6 months left". You see it on the product page (with what it is based on), on Home's Staples
card, on shopping list items and on any-brand staples. Spools on order don't count as on hand; they
are shown next to it. Until a filament has 2 weeks and 50 g of use behind it, it says "not enough
history yet" instead of guessing. A staple rule can also remind you **before** you run out: set
"Days left under" (for example 14 days) and it goes on the shopping list, with an alert, as soon as
fewer days are left at your pace.

**Sale alerts.** Once a day SPOOLROOM reads the store page of each staple (and the product an
any-brand staple suggests) and tells you when its price drops or it is back in stock, for example
"Price drop: PLA Matte Charcoal" with "19.99 USD (was 24.99), you last paid 21.99". It needs the
product's **store link** (a product page on the store, https). The product page's **Price watch**
card shows the price, whether it is in stock, the lowest price seen, what you last paid and when it
was checked; **Check now** reads the page right away (once every 10 minutes). Home's Staples card
tags a staple **On sale** while the lower price holds. A first reading only sets the starting
point; after that a drop of 5 % or 1.00 (whichever is smaller) counts. SPOOLROOM only reads prices a
store publishes in a form made for programs (Shopify product data, or the schema.org product data
many stores put in their pages, Bambu Lab's US store among them). If a page has neither, the card
says **Can't watch this store** instead of guessing. A store that asks it to slow down is left
alone for a day. Sale alerts go to phones by default and to Discord only if the owner turns that
on; anyone can turn them off for their own devices with **Tell me when a staple goes on sale or is
back in stock** (**Settings › Alerts**). Sample products are never watched.

**Reorder** (from Shopping, Home, a purchase or a spool) groups what you need by store with links
to the product pages, then **I placed the order** records the purchase with *ordered* spools, ready
to be received.

## Purchases and order import

**Purchases** records what you bought, from where, for how much, with tax and shipping. The total is
split over the purchase's spools, so every spool knows its real cost per gram, which feeds print
costs and Stats.

**Import** reads an order confirmation (paste the email, or upload screenshots or a PDF), matches
each line to your products, and shows it all for review before saving one purchase with *ordered*
spools. It warns you if that order number was imported before.

## Alerts

Alerts cover low staples, low hotend or plate stock, drying time up, the Bambu sign-in expiring,
printer sync being down for 15 minutes and the label photo spending cap. Maintenance that is due
shows on Home, the Maintenance screen and the TV. They appear as a badge in the
app; each person can also get them as **phone notifications** (**Settings › Alerts**, per device),
and the owner can send them to a **Discord** channel. Each person has their own read state.

**Print notifications.** When a synced printer finishes or fails a print, SPOOLROOM sends one
notification, for example "Workshop finished: Benchy" with how long it took, the grams per spool
("42 g S-0042 PLA Basic Jade White") and the filament cost when the spools have a price. It waits
up to 10 minutes for the print's grams from Bambu Cloud, then says "Grams not known yet" if they
haven't come. Tapping it opens the print. These are notifications only, with no badge. They go to
phones by default and to Discord only if the owner turns that on (**Settings › Alerts › What goes
where**); anyone can turn them off for their own devices under **Notifications on your devices**.
Prints that ended while SPOOLROOM was down for more than an hour are not announced afterwards.

**Run-out warnings.** While a synced print runs, SPOOLROOM warns once per print and slot when the
spool there may not hold what is still to print, for example "Workshop: S-0042 may run out around 70 %"
with "Needs about 95 g, about 64 g left". It names another loaded spool of the same filament that
AMS backup could switch to. Tapping it opens **Printers**. Like print notifications these go to
phones by default and to Discord only if the owner turns that on, and the same **Tell me when a
print finishes, fails or may run out** checkbox turns them off for your own devices.

**Weekly summary.** Once a week (Sunday at 6 pm by default, in the server's time zone) SPOOLROOM
sends a short summary of the past 7 days: how many prints finished or failed and the most printed
models, the grams used and what that filament cost, what was spent on orders, what is low or will
run out soonest at your pace, and maintenance that is due. For example "Your week: 12 prints,
640 g". Tapping it opens Home. After a quiet week (nothing printed, used, bought, low or due)
nothing is sent. It goes to phones by default and to Discord only if the owner turns that on; the
owner picks the day and hour and can send a test to their own devices under **Settings › Alerts ›
Weekly summary**, and anyone can turn it off for their own devices with **Send me the weekly
summary**. If the server was down at that time, the summary still goes out within 12 hours,
otherwise that week is skipped.

## Stats

**Stats** shows spend per month, grams used per month by material, cost per kg by brand, your
most-used colors and a print summary, for the last 6 or 12 months, this year or all time. Every
chart has **Show as table**. The counting rules are in [How it works](how-it-works.md#stats).

## Export to a spreadsheet

**Settings › Export** downloads **Spools**, **Purchases**, **Print history** and **Usage events** as CSV files that open
in Excel, Numbers or Google Sheets. Money and grams are plain numbers (money has its own currency column), dates are in
the server's local time, and archived spools are included. Everyone in the household can export. This is for looking at
your data, not a backup: use **Download backup (JSON)** (owner) for that.

## Sample data

A brand-new SPOOLROOM can load a made-up household so you can try every screen: about 40 spools in
every status across four fictional brands, orders with prices, shelves and dry boxes,
two printers with AMS slots (recorded by hand, nothing from printer sync), six months of usage for
Stats, staples and a shopping list, hotends, build plates, maintenance jobs and a drying session.
Brands, lines and colors are all fictional and swatch colors are rough.

- The owner finds **Load sample data** on Home while nothing has been added, and under
  **Settings › Sample data**. It is only offered on an empty SPOOLROOM, so it never mixes with your
  own spools.
- While it is loaded, Home shows "You're looking at sample data" with a **Remove sample data**
  button (household members see a note to ask the owner).
- Removing takes out exactly what was loaded, plus the usage, shopping items and alerts that only
  existed because of it, and nothing you added afterwards. If something you added uses a sample item
  (a spool of a sample product, a place inside the sample rack), SPOOLROOM says what and removes
  nothing; change those first, then remove.

## Offline

SPOOLROOM keeps working without signal, which matters in a garage or a basement. Weigh-ins, status
changes, moves, count mode, scans, drying, maintenance and shopping ticks are saved on the phone
and sent when the connection is back, **with the time you actually did them**. A bar at the top
shows what's waiting; **Sync** lists it, with retry or discard if the server refused something.
Recently viewed pages, spool pages and scans keep working while offline.

You never need to refresh or close the app. Coming back to it re-reads the figures, and a screen
left open refreshes itself about once a minute. After an update to the server, the app switches to
the new version at a quiet moment (your next tap on a link, or when you come back to it), never
while you're typing or have a sheet open.

## Household members

The owner invites people from **Settings › People**. Members can do everything day to day; only
the owner manages people, the Bambu connection, alerts, TVs, Home Assistant tokens, backups and restore. Changes show who
made them ("by Sam"). Removing someone signs them out everywhere at once.

## TV dashboard

A Roku channel shows each printer with its job and progress, every AMS slot with its color and
grams, maintenance due and low stock, refreshed every 15 seconds. It's view-only. Building and
installing it: [roku/README.md](../roku/README.md).

1. **Your SPOOLROOM address.** On first start the TV asks for the address you open SPOOLROOM at
   (like `spoolroom.example.com`; `https://` is filled in). Type it with the remote on the
   on-screen keyboard (arrows and OK; **Replay** deletes, **Play** connects) and choose
   **Connect**. The TV checks that the address really is a SPOOLROOM server before it goes on.
   A channel built with your address baked in (`--site`) skips this step.
2. **Pair it.** The TV shows a short code; the owner types it in **Settings › People › TVs** and
   approves it. The pairing screen shows the server's address in small print at the bottom.
3. **Move it to another server** (or fix a typo): press **\*** on the remote and choose **Change
   server address**. The TV unpairs and asks for the address again.

## Home Assistant

Home Assistant can show SPOOLROOM as read-only sensors: spools and grams on hand, low stock, how
long each staple lasts at your pace, each printer's job and progress, the spool in every AMS slot,
maintenance due and the last print. The owner makes a token in **Settings › People › Home
Assistant** (shown once, revocable there); Home Assistant reads `/api/ha/v1/state` with it. The
setup, a copy-paste `configuration.yaml` and every field: [Home Assistant](home-assistant.md).

## Keyboard shortcuts

On a computer: **/** focuses search, **S** opens the scanner. The full list is under **Keyboard
shortcuts** at the bottom of the sidebar.
