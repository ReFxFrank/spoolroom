# Security policy

SPOOLROOM holds people's sign-ins, their Bambu Cloud connection and optional API keys, so security
reports are taken seriously.

## Reporting a vulnerability

Please **don't open a public issue**. Use GitHub's private reporting instead: the repository's
**Security** tab → **Report a vulnerability**. Include what an attacker can do, the steps to
reproduce, and the version or commit.

You'll get an answer within a week. Fixes are released as soon as they are ready, and reporters are
credited in the release notes unless they prefer not to be.

## Supported versions

Only the latest release on the default branch gets security fixes. Keep your install up to date
([Updating](docs/self-hosting.md#updating)).

## In scope

- Authentication, sessions, passkeys, invites, owner recovery links (`/recover`) and the owner/member split
- Authorization of Server Actions and routes, including the TV API
- The picture fetcher (SSRF guard), uploads, backup and restore
- Anything that could make SPOOLROOM send a command to a printer
- Leaking secrets (`.env` values, Bambu tokens, API keys) to the browser, logs or backups

## Out of scope

- Problems that need someone to already have the server's `.env` or shell access (for example
  making an owner recovery link with `ops/recover-owner.mjs`: that is its purpose)
- Missing hardening on servers set up differently from the docs
- Denial of service by flooding a self-hosted instance
