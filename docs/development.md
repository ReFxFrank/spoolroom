# Development

How to run SPOOLROOM from source, run the tests and find your way around the code.

- [Setup](#setup)
- [Commands](#commands)
- [The preview household](#the-preview-household)
- [Releasing](#releasing)
- [Tests](#tests)
- [Project layout](#project-layout)
- [Conventions](#conventions)
- [Database changes](#database-changes)
- [The Roku channel](#the-roku-channel)

## Setup

You need **Node.js 24** and **pnpm** (`corepack enable` installs the version pinned in
`package.json`). Chrome is needed for the end-to-end tests.

```bash
pnpm install
cp .env.example .env
```

In `.env`, set `APP_URL=http://localhost:3000`, `WEBAUTHN_RP_ID=localhost` and a `SETUP_TOKEN`
(`openssl rand -hex 32`). Leave the optional keys blank; those features then say what is missing.

```bash
pnpm dev            # http://localhost:3000, then /setup with your token
```

Use `localhost`, not `127.0.0.1`: passkeys don't accept IP addresses. The database is created at
`./data/spoolroom.db` and migrated on start.

## Commands

| Command | What it does |
| --- | --- |
| `pnpm dev` | Development server |
| `pnpm typecheck` | Route types, then TypeScript for the app and the service worker |
| `pnpm lint` | ESLint (including the read-only printer rule) |
| `pnpm test` | Unit and integration tests (Vitest) |
| `pnpm build` | Production build (`output: "standalone"`) plus the service worker |
| `pnpm test:e2e` | Playwright against the production build (run `pnpm build` first) |
| `pnpm test:tv-contract` | The Roku channel's contract tests against the real server (after `pnpm build`) |
| `pnpm perf` | Performance run on a 520-spool household (after `pnpm build`) |
| `pnpm preview` | The app with a [made-up household](#the-preview-household), on port 3160 |
| `pnpm doc-images` | The pictures in `docs/images/`, taken from the preview household (after `pnpm build`; starts a browser). The **Doc images** workflow does the same on GitHub |
| `pnpm db:generate` | A new migration from the schema in `src/db/schema/` |
| `node scripts/gen-icons.mjs` | Regenerate the app icons and favicon |

Before opening a pull request:

```bash
pnpm typecheck && pnpm lint && pnpm test && pnpm build
E2E_CHANNEL=chrome pnpm test:e2e
```

CI runs the same, plus shellcheck on `ops/`, `caddy validate`, and a Docker build with a smoke test.

## The preview household

`pnpm preview` starts the development server on http://localhost:3160 with made-up data: 38 spools,
orders, drying, a print queue, a year of prints and two printers in the middle of a print. Use it to
look at a screen you are changing.

- It makes a new database in the temp folder at every start and sets its own address and keys. Next.js
  still reads anything else from a `.env` in the project folder. The printers are a stand-in for Bambu
  Cloud on your own machine.
- **Sign in** with the password `PREVIEW_PASSWORD` from `test/preview/seed.ts`. Leave the name empty
  for the owner, or enter `sam` for a household member.
- `node test/preview/printer.mjs p1s pause` changes what a printer reports, within 5 seconds. The
  printers are `p1s` and `p2s`; the states are `run [percent]`, `idle`, `pause`, `finish`, `fail` and
  `reset`.
- `PORT` picks another port (set it for `printer.mjs` too). `PREVIEW_PROD=1` serves the production
  build instead (run `pnpm build` first).

The rules for screens are in the [design system](design-system.md).

## Releasing

The public repository publishes a prebuilt Docker image (`ghcr.io/refxfrank/spoolroom`, for
`linux/amd64` and `linux/arm64`) and a GitHub Release when you push a version tag
(`.github/workflows/release.yml`). It uses only the built-in `GITHUB_TOKEN`, and it does nothing in a
private copy of the repository.

1. Move the notes under `## [Unreleased]` in `CHANGELOG.md` into a new `## [X.Y.Z] - date` section.
   The release notes are taken from that section, and the release fails if it is missing.
2. Set `version` in `package.json` to match, and commit.
3. Tag and push the tag:

   ```bash
   git tag vX.Y.Z
   git push origin vX.Y.Z
   ```

4. Watch the **Release** run in the Actions tab. It pushes the tags `X.Y.Z`, `X.Y` and `latest`.
   (To run it again, use **Run workflow** and pick the tag.)

The first time, GitHub creates the package as private. Open it under your profile's **Packages**,
then **Package settings**, and set the visibility to **Public** so anyone can pull it without
signing in.

## Tests

- **Unit and integration** (`src/**/*.test.ts`, `test/**/*.test.ts`): each test gets a fresh SQLite
  database. Printer sync runs against a local MQTT broker (aedes) and a mocked Bambu Cloud; it never
  contacts real Bambu servers.
- **End-to-end** (`e2e/`): Playwright drives the standalone build with Chrome's fake camera (clips in
  `e2e/fixtures`), a fake Bambu Cloud (`e2e/support/fake-bambu.mjs`) and canned answers instead of
  Claude. `e2e/a11y.spec.ts` runs axe (WCAG 2.2 AA) on every screen in phone and desktop sizes, light
  and dark. Set `E2E_DESIGN_SHOTS=1` to also save screenshots to `e2e/.design-review/`.
- **Migrations** (`test/db/migrations.test.ts`): every upgrade is replayed on a database from the
  previous version and checked row for row.
- **Performance** (`test/perf/`): list screens must stay at a constant number of queries, whatever
  the number of spools.

## Project layout

| Path | What lives there |
| --- | --- |
| `src/app/(app)/` | Signed-in screens (one folder per route, Server Actions in each route's `actions.ts`) |
| `src/app/api/` | Route handlers: backups, uploads, pictures, offline writes, printer events, TV API |
| `src/app/login`, `src/app/setup`, `src/app/join` | Sign-in, first-run setup, household invites |
| `src/db/schema/` | Drizzle tables; `drizzle/` holds the generated migrations |
| `src/lib/auth/` | Sessions, passkeys, passwords, owner and member roles, throttling |
| `src/lib/inventory/` | Spools, products, locations, purchases, staples, backups |
| `src/lib/scan/`, `src/lib/scanner/` | Barcode logic, and the in-browser camera scanner (zxing-wasm) |
| `src/lib/catalog/` | Catalog import, search and the Bambu store links |
| `src/lib/printer-sync/` | Bambu Cloud sync: transport, parser, AMS model, bookings, the publish allowlist |
| `src/lib/prints/`, `src/lib/stats/` | Print history and stats |
| `src/lib/accessories/`, `src/lib/maintenance/` | Hotends, plates, print hours, maintenance jobs |
| `src/lib/shopping/`, `src/lib/alerts/`, `src/lib/reorder/` | Shopping list, alerts and delivery, reordering |
| `src/lib/label-photo/`, `src/lib/order-import/`, `src/lib/translate/` | The Claude features, with spending caps |
| `src/lib/pictures/` | Item pictures and the guarded fetcher |
| `src/lib/offline/` | The offline write queue (browser and server halves) |
| `src/lib/tv/` | TV pairing and the dashboard API |
| `src/lib/ha/` | Home Assistant tokens and the read-only state feed (`docs/home-assistant.md`) |
| `src/lib/home/` | What Home shows first, and its "Needs you" list |
| `src/components/` | UI: the shell, swatches, pictures, scanner, sheets |
| `src/components/ui/`, `src/components/spools/` | Building blocks: rows, sections, tiles, buttons, sheets; spools on racks and shelves |
| `src/components/studio/` | The 3D spools, prints and AMS units (a web worker with WebGL2), and the drawings shown without 3D |
| `src/components/motion/` | Rolling numbers, lists that glide, the shared timing |
| `src/app/globals.css`, `src/app/styles/` | Design tokens and shared classes; styles for one part of the app |
| `src/app/sw.ts` | The service worker (offline pages, push notifications) |
| `ops/` | Dockerfile helpers, Caddy, the dedicated-server deploy tooling |
| `roku/` | The Roku TV channel |
| `e2e/`, `test/` | End-to-end, migration, contract and performance tests; the preview household (`test/preview/`) |

## Conventions

- **Authorization on the server, every time.** Every Server Action and data route calls
  `requireSession()`; admin ones call `requireOwner()` and are listed in
  `src/lib/auth/__tests__/owner-only.test.ts`. Writes record who made them.
- **Next.js 16 with `cacheComponents`:** read cookies and the database inside `<Suspense>`, call
  `await connection()` before synchronous SQLite reads, and never cache user data.
- **Units:** grams as REAL, money as integer cents, times as epoch ms, hex as uppercase `#RRGGBB`.
- **Enums** come from the exported `as const` arrays in the schema, which feed the TypeScript types,
  zod schemas and SQL CHECKs together.
- **Third-party filament first-class:** never make a Bambu field required.
- **Never hard-delete spools;** archive them.
- **Screens** follow the [design system](design-system.md): read it before you change one.
- **Swatches:** use `src/components/swatch.tsx`, solid color on a neutral ring, with name and hex.
- **Phone first:** 44 px targets, 16 px inputs, safe-area insets.
- **Printer integration stays read-only.** Never add an MQTT publish outside
  `src/lib/printer-sync/request-allowlist.ts`; the build fails if you do.
- **Never invent catalog data.** If a hex, code, barcode or interval can't be confirmed from a
  source, leave it blank.
- **No analytics or telemetry.**

## Database changes

1. Edit `src/db/schema/*`.
2. `pnpm db:generate` and commit the new migration. Never edit an existing one.
3. Migrations only add (`CREATE`, nullable `ADD COLUMN`). A table rebuild must be listed in
   `APPROVED_REBUILDS` in `test/db/migrations.test.ts`, with a reason.
4. Add an upgrade test to `test/db/migrations.test.ts` that starts from the previous version.

## The Roku channel

`roku/` has its own toolchain:

```bash
cd roku
npm ci
npm run build     # writes out/spoolroom-roku.zip; the TV asks for its SPOOLROOM address on first start
npm run build -- --site https://spoolroom.example.com   # or bake the address in (no address screen)
npm test
npm run mock      # a mock TV API for development
```

Details, including sideloading and the off-device previews, are in [roku/README.md](../roku/README.md);
the server contract is [docs/tv-api.md](tv-api.md).
