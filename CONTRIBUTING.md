# Contributing to SPOOLROOM

Thanks for helping. Bug reports, ideas, documentation fixes and code are all welcome.

## Reporting bugs

[Open an issue](../../issues/new/choose) with:

- what you did, what you expected and what happened instead;
- the SPOOLROOM version (the image tag, or `git rev-parse --short HEAD`) and how you run it (Docker Compose,
  `ops/deploy.sh`, development);
- the device and browser, and for printer issues the printer and AMS model;
- relevant lines from `docker compose logs app`.

**Never post secrets or personal data:** no `.env` contents, API keys, setup tokens, Bambu tokens,
email addresses, printer serial numbers, invite links or backups. Blur them in screenshots.

Security problems go to [SECURITY.md](SECURITY.md), not to a public issue.

## Suggesting features

Open a feature request and describe the problem you want solved before the solution. SPOOLROOM
stays focused: it is a household filament and printer-upkeep tracker, phone first, self-hosted, with
third-party filament treated the same as Bambu.

## Pull requests

1. For anything bigger than a small fix, open an issue first so we can agree on the approach.
2. Follow [docs/development.md](docs/development.md): setup, conventions, database changes. For anything
   on a screen, also [docs/design-system.md](docs/design-system.md).
3. Keep changes focused, with tests for new behavior (unit tests, and an e2e spec for new screens).
4. Run before pushing:

   ```bash
   pnpm typecheck && pnpm lint && pnpm test && pnpm build
   E2E_CHANNEL=chrome pnpm test:e2e
   ```

5. Describe what changed and why, and add screenshots for UI changes (phone and desktop, light and dark).

Some rules are firm and reviews will hold to them:

- **Printer integration is read-only.** No MQTT commands, no RFID writes, no LAN or Developer Mode.
- **No telemetry or analytics,** and no new outside service without a switch that defaults to off.
- **Never invent catalog data.** Leave unknown values blank and cite sources for what you add.
- **Migrations only add.** Existing migrations are never edited.
- **Accessibility:** new screens pass the axe check in `e2e/a11y.spec.ts`.

By contributing you agree that your contribution is licensed under the [MIT License](LICENSE).
