# Home Assistant

SPOOLROOM can feed [Home Assistant](https://www.home-assistant.io/) with read-only sensors: how many
spools you have, what is running low, how long your staples last at your pace, what each printer is
doing, what is in every AMS slot, and which maintenance jobs are due.

Home Assistant reads one address, `GET /api/ha/v1/state`, with a **token** you make in SPOOLROOM.
The token can only read that address. It can't change anything, sign in, or open any other page, and
you can revoke it at any time.

- [Make a token](#make-a-token)
- [Add the sensors](#add-the-sensors)
- [Templates and automations](#templates-and-automations)
- [Security](#security)
- [API reference (v1)](#api-reference-v1)

## Make a token

1. In SPOOLROOM, open **Settings › People › Home Assistant** (owner only).
2. Give the token a name (what uses it, like "Home Assistant") and tap **Make token**.
3. **Copy the token now.** SPOOLROOM shows it once and stores only a fingerprint of it; if you lose
   it, revoke it and make a new one.

The page lists your tokens with when each was made and last used. **Rename** and **Revoke** are on
each row; a revoked token stops working at once. You can keep up to 10 tokens.

## Add the sensors

Put the token in Home Assistant's `secrets.yaml`, with `Bearer ` in front:

```yaml
# secrets.yaml
spoolroom_auth: "Bearer spha_paste-your-token-here"
```

Then add a [RESTful](https://www.home-assistant.io/integrations/rest/) block to `configuration.yaml`.
One request feeds every sensor below; replace `spoolroom.example.com` with your SPOOLROOM address
and `workshop` with your printer's `slug` (its name in lower case, with `_` for spaces and other
characters: "Workshop P2S" is `workshop_p2s`).

```yaml
# configuration.yaml
rest:
  - resource: https://spoolroom.example.com/api/ha/v1/state
    scan_interval: 60
    timeout: 15
    headers:
      Authorization: !secret spoolroom_auth
    sensor:
      # Summary
      - name: SPOOLROOM spools on hand
        unique_id: spoolroom_spools_on_hand
        icon: mdi:printer-3d-nozzle
        value_template: "{{ value_json.summary.spoolsOnHand }}"
        unit_of_measurement: spools
        state_class: measurement
      - name: SPOOLROOM filament on hand
        unique_id: spoolroom_grams_on_hand
        icon: mdi:weight-gram
        value_template: "{{ value_json.summary.gramsOnHand | round(0) }}"
        unit_of_measurement: g
        device_class: weight
        state_class: measurement
      - name: SPOOLROOM low stock
        unique_id: spoolroom_low_stock
        icon: mdi:cart-arrow-down
        value_template: "{{ value_json.summary.lowStockCount }}"
        json_attributes_path: "$"
        json_attributes:
          - lowStock
          - accessoryLowStock
      - name: SPOOLROOM maintenance due
        unique_id: spoolroom_maintenance_due
        icon: mdi:wrench-clock
        value_template: "{{ value_json.summary.maintenanceDueCount }}"
        json_attributes_path: "$"
        json_attributes:
          - maintenance
      - name: SPOOLROOM runs out first
        unique_id: spoolroom_runs_out_first
        icon: mdi:timer-sand
        value_template: >
          {% set s = value_json.summary.soonestRunOut %}
          {{ s.name ~ ': ' ~ s.daysLeftText if s else 'Not enough history yet' }}

      # One printer
      - name: Workshop progress
        unique_id: spoolroom_workshop_progress
        icon: mdi:printer-3d
        unit_of_measurement: "%"
        value_template: >
          {% set p = value_json.printers | selectattr('slug', 'eq', 'workshop') | first %}
          {{ p.progressPct if p and p.progressPct is not none else 0 }}
        json_attributes_path: "$.printers[?(@.slug == 'workshop')]"
        json_attributes:
          - state
          - jobName
          - jobNameEnglish
          - remainingMin
          - finishesAt
          - runout
          - slots
      - name: Workshop time left
        unique_id: spoolroom_workshop_time_left
        icon: mdi:timer-outline
        unit_of_measurement: min
        device_class: duration
        value_template: >
          {% set p = value_json.printers | selectattr('slug', 'eq', 'workshop') | first %}
          {{ p.remainingMin if p and p.remainingMin is not none else 0 }}
    binary_sensor:
      - name: Workshop printing
        unique_id: spoolroom_workshop_printing
        icon: mdi:printer-3d-nozzle
        value_template: >
          {% set p = value_json.printers | selectattr('slug', 'eq', 'workshop') | first %}
          {{ p.printing if p else false }}
      - name: Workshop may run out
        unique_id: spoolroom_workshop_may_run_out
        icon: mdi:alert-circle-outline
        device_class: problem
        value_template: >
          {% set p = value_json.printers | selectattr('slug', 'eq', 'workshop') | first %}
          {{ p.runout is not none if p else false }}
```

"Workshop may run out" is on while a running print has a spool that may not hold what is still to
print (SPOOLROOM's estimate, the same warning as the Printers screen). The `runout` attribute of the
"Workshop progress" sensor says which spool and around what percent
(`{{ state_attr('sensor.workshop_progress', 'runout').text }}`). `summary.runoutWarningCount` counts the
printers with a warning. Like the rest of this page, the YAML has not been tried on a real Home Assistant.

Restart Home Assistant (or reload the RESTful integration) after editing. If a sensor stays
`unknown`, open **Settings › System › Logs** in Home Assistant: a `401` means the token is wrong or
revoked, a `429` means `scan_interval` is too short.

Tips:

- One printer only? `json_attributes_path: "$.printers[0]"` picks the first printer (printers come
  in a fixed order: the ones from printer sync, then the ones you set up by hand).
- Every request reads everything, so one `rest:` block with many sensors is better than many
  blocks. A `scan_interval` of 30 to 60 seconds is plenty; SPOOLROOM itself only hears from the
  printers every few seconds while they print.
- A printer you set up by hand in SPOOLROOM (no Bambu account, or another brand) has `online` and
  `state` `null`: SPOOLROOM can't see it, but its slots show the spools you put there.

## Templates and automations

A sensor with the names of everything that is low, for a dashboard card or a notification:

```yaml
# configuration.yaml
template:
  - sensor:
      - name: SPOOLROOM shopping
        unique_id: spoolroom_shopping
        icon: mdi:cart
        state: "{{ states('sensor.spoolroom_low_stock') }}"
        attributes:
          items: >
            {{ (state_attr('sensor.spoolroom_low_stock', 'lowStock') or [])
               | map(attribute='name') | join(', ') }}
```

Tell your phone when something new runs low:

```yaml
# automations.yaml
- alias: SPOOLROOM low stock
  trigger:
    - platform: state
      entity_id: sensor.spoolroom_low_stock
  condition:
    - "{{ trigger.from_state.state not in ['unknown', 'unavailable'] }}"
    - "{{ trigger.to_state.state | int(0) > trigger.from_state.state | int(0) }}"
  action:
    - service: notify.mobile_app_your_phone
      data:
        title: Filament running low
        message: "{{ state_attr('sensor.spoolroom_shopping', 'items') }}"
```

The color of the spool in a slot, for a card that shows it:

```yaml
template:
  - sensor:
      - name: Workshop A1 color
        state: >
          {% set slot = (state_attr('sensor.workshop_progress', 'slots') or [])
             | selectattr('label', 'eq', 'A1') | first %}
          {{ slot.colorName if slot and slot.colorName else 'Empty' }}
        attributes:
          hex: >
            {% set slot = (state_attr('sensor.workshop_progress', 'slots') or [])
               | selectattr('label', 'eq', 'A1') | first %}
            {{ slot.hex if slot else none }}
```

## Security

- **A token is read access to your inventory**: spool codes, brands, colors and grams, printer
  names and what they print, maintenance jobs. It never includes prices, people's names, email
  addresses, printer serial numbers or the Bambu account.
- Keep it in `secrets.yaml`, not in `configuration.yaml`, so it doesn't end up in a backup or a
  screenshot you share.
- **Use HTTPS** (`https://` in `resource`): over plain HTTP anyone on the network path can read the
  token. Home Assistant on the same home network as SPOOLROOM can use the local address, but an
  `https://` one is still better.
- **Revoke** a token in **Settings › People › Home Assistant** when you stop using it, or if it may
  have leaked; then make a new one.
- Only the owner can make, rename and revoke tokens. Tokens are not in SPOOLROOM's JSON backup; a
  restore leaves them working.
- SPOOLROOM limits requests: 60 a minute per token and 240 a minute per address. Too many get
  `429` with `Retry-After`.
- Behind your own reverse proxy, pass the `Authorization` header through (most proxies do by
  default).

## API reference (v1)

### Request

```
GET /api/ha/v1/state
Authorization: Bearer spha_<43 characters>
```

No cookies and no `Origin` are needed (or used). A session cookie never opens this address, and a
token opens nothing else.

| Status | When | Body |
| --- | --- | --- |
| `200` | The token is valid | The state below |
| `401` | No token, a malformed, unknown or revoked one (with `WWW-Authenticate: Bearer`) | `{ "error": "…" }` |
| `429` | Too many requests (with `Retry-After` in seconds) | `{ "error": "…" }` |
| `503` | SPOOLROOM couldn't build the state right now (with `Retry-After: 10`) | `{ "error": "…" }` |

Every answer is JSON (`application/json; charset=utf-8`) with `Cache-Control: no-store`.

### Stability

`v1` only ever **adds** fields. A field is never renamed, removed or given a different type or
meaning within `v1`, and the values of an enum listed here never change meaning (new values may be
added: treat an unknown one like the closest known one). A change an existing Home Assistant setup
couldn't read gets a new path (`/api/ha/v2/state`) and `v1` keeps working alongside it for at least
one release. `apiVersion` is `1` for every `v1` answer.

### Conventions

- Field names are camelCase. Times are ISO 8601 strings in UTC (`2026-12-13T14:05:00.000Z`).
- Grams are numbers rounded to 0.1. Percentages are 0 to 100.
- Hex colors are uppercase `#RRGGBB` or `null`, never guessed (a third-party filament without a
  known hex is `null`).
- A value SPOOLROOM doesn't know is `null`; the field is always there.
- Text is user-facing English.

### Body

```jsonc
{
  "app": "spoolroom",
  "apiVersion": 1,
  "generatedAt": "2026-12-13T14:05:00.000Z",
  "summary": {
    "spoolsOnHand": 23,          // sealed + open + loaded
    "spoolsSealed": 14,
    "spoolsOpen": 5,
    "spoolsLoaded": 4,           // in an AMS slot or on a holder
    "spoolsOrdered": 2,          // on order, not on hand
    "gramsOnHand": 15230.5,
    "lowStockCount": 2,          // = lowStock.length
    "accessoryLowStockCount": 1, // = accessoryLowStock.length
    "maintenanceDueCount": 3,    // due soon + overdue (all of them, even past the list's 50)
    "maintenanceOverdueCount": 1,
    "printsRunning": 1,          // printers printing or paused
    "printerCount": 2,
    "printersOnline": 2,
    "runoutWarningCount": 1,     // printers with a run-out warning right now (added 2026-12-13)
    "soonestRunOut": {           // the staple that runs out first at your pace; null if none has enough history
      "name": "Bambu Lab PLA Matte Charcoal",
      "daysLeft": 9.4,
      "daysLeftText": "about 9 days left"
    }
  },
  "printers": [
    {
      "id": "prn_3f9a1c2b7d",    // stable, opaque
      "slug": "workshop",        // name in lower case, "_" for anything else; unique
      "name": "Workshop",
      "model": "Bambu Lab P2S",  // null when unknown
      "source": "bambu",         // "bambu" (printer sync) | "manual" (set up by hand)
      "online": true,            // null for "manual"
      "state": "printing",       // idle | printing | paused | finished | failed | offline; null for "manual"
      "printing": true,          // printing or paused
      "jobName": "Cable clip",   // null when idle, offline or unknown
      "jobNameEnglish": null,    // English title of a name in another language, once translated
      "progressPct": 42,
      "remainingMin": 74,        // while printing or paused
      "finishesAt": "2026-12-13T15:19:00.000Z", // now + remainingMin, while printing or paused
      "layer": 50,
      "totalLayers": 120,
      "runout": {                // null unless a running print has a spool that may not last (added 2026-12-13)
        "spoolCode": "S-0042",
        "slotLabel": "A1",
        "atPercent": 70,         // 1..100; 100 = near the end
        "text": "S-0042 may run out around 70 %"   // SPOOLROOM's estimate
      },
      "amsUnits": [
        { "label": "AMS A", "model": "ams2_pro", "humidityPct": 18, "tempC": 24.1 }
      ],
      "slots": [
        {
          "unit": "AMS A",       // the AMS or "External" (by hand: the unit's name)
          "label": "A1",         // A1..D4, HT-A, Ext
          "state": "spool",      // spool | empty | unknown
          "active": true,        // printing from this slot now
          "inSpoolroom": true,   // SPOOLROOM has a spool for it
          "spoolCode": "S-0042",
          "brand": "Bambu Lab",
          "material": "PLA",
          "type": "PLA Matte",
          "colorName": "Charcoal",
          "hex": "#000000",
          "remainingG": 812,
          "remainingPct": 81,
          "remainingSource": "weighed" // weighed | ams | estimate
        },
        {
          "unit": "AMS A", "label": "A2", "state": "unknown", "active": false,
          "inSpoolroom": false,  // the AMS reads a spool SPOOLROOM doesn't know: what the AMS reports
          "spoolCode": null, "brand": null, "material": "PETG", "type": "PETG",
          "colorName": null, "hex": "#1F6E43",
          "remainingG": null, "remainingPct": null, "remainingSource": null
        }
      ]
    }
  ],
  "lowStock": [                  // staples below their rule (marked "Low" under Staples on Home)
    {
      "kind": "product",         // product | any_brand
      "name": "Bambu Lab PLA Matte Charcoal", // any_brand: "PLA Matte Charcoal · any brand"
      "brand": "Bambu Lab",      // null for any_brand
      "type": "PLA Matte",
      "colorName": "Charcoal",
      "hex": "#000000",
      "sealed": 0,
      "spoolsLeft": 1,           // sealed + open + loaded
      "gramsLeft": 72,
      "onOrder": 0,
      "reasons": ["sealed", "days"], // which limits tripped: sealed | grams | days
      "daysLeft": 2.1,           // null when there isn't enough history
      "daysLeftText": "about 2 days left"
    }
  ],
  "staples": [                   // every staple with its runs-out forecast
    {
      "kind": "product",
      "name": "Bambu Lab PLA Matte Charcoal",
      "brand": "Bambu Lab",
      "type": "PLA Matte",
      "colorName": "Charcoal",
      "hex": "#000000",
      "low": true,
      "spoolsLeft": 1,
      "gramsLeft": 72,
      "onOrder": 0,
      "gramsPerDay": 34.2,       // pace over the last 60 days; null = not enough history yet
      "daysLeft": 2.1,           // null = not enough history yet
      "daysLeftText": "about 2 days left", // or "not enough history yet", "none left"
      "minDays": 14              // the rule's "days left under" limit; null = off
    }
  ],
  "accessoryLowStock": [         // hotend and build plate specs below their minimum
    { "kind": "hotend", "title": "0.4 mm hardened steel hotend", "inStock": 0, "minInStock": 1 }
  ],
  "maintenance": [               // due soon or overdue, overdue first; at most 50
    { "title": "Clean the carbon rods", "target": "Workshop", "state": "overdue", "hoursLeft": null, "hoursOver": 12.0 },
    { "title": "Lubricate the Z screws", "target": "Workshop", "state": "due_soon", "hoursLeft": 5.0, "hoursOver": null }
  ],
  "lastPrint": {                 // the print that ended last; null without printer sync history
    "name": "Cable clip",
    "nameEnglish": null,
    "printer": "Workshop",
    "result": "finished",        // finished | failed (includes cancelled) | unknown (end not seen)
    "startedAt": "2026-12-13T12:00:00.000Z",
    "endedAt": "2026-12-13T13:31:00.000Z",
    "durationMin": 91,
    "grams": 14.2                // null until Bambu Cloud gives the grams
  },
  "alerts": [                    // printer sync health, most urgent first
    { "kind": "warning", "message": "Bambu sign-in expires in 5 days. Reconnect in Settings › Printers." }
  ]
}
```

Notes:

- `printers`: printers from Bambu printer sync come first, then printers you set up by hand in
  SPOOLROOM (Locations › Printers) that aren't linked to Bambu. A synced printer is `online` only
  while printer sync is connected and has heard from it recently; otherwise it reads `offline`
  with no job fields, and `alerts` says why.
- `slots`: a slot with a SPOOLROOM spool is `spool` (`inSpoolroom: true`); a tray the AMS reads but
  SPOOLROOM has no spool for is `unknown` with what the AMS reports (`inSpoolroom: false`); `empty`
  when the printer reports nothing there. For a printer set up by hand, a slot without a spool is
  `empty`.
- `lowStock` and `staples` use the same rules as SPOOLROOM's Home screen and shopping list: sealed
  spools, grams on hand and days left at your recent pace (the last 60 days; at least 14 days and
  50 g of use before there is a forecast).
- Nothing in the answer is a link, a price, a person's name or a serial number.
