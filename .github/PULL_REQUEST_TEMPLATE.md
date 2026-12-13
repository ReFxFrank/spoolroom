## What and why

<!-- What does this change, and what problem does it solve? Link the issue if there is one. -->

## How it was tested

- [ ] `pnpm typecheck && pnpm lint && pnpm test && pnpm build`
- [ ] `E2E_CHANNEL=chrome pnpm test:e2e` (or the specs this touches)
- [ ] Screenshots for UI changes (phone and desktop, light and dark)

## Checklist

- [ ] Printer integration stays read-only (no new MQTT publish, no RFID writes)
- [ ] No new outside service, or it is behind a switch that defaults to off
- [ ] Database changes are a new, additive migration with an upgrade test
- [ ] Docs updated if behavior or configuration changed
- [ ] No secrets or personal data in code, tests, fixtures or screenshots
