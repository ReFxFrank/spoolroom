import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/db/client";
import { knownDevices } from "@/db/schema/auth";
import { DAY_MS, KNOWN_DEVICE_TTL_MS } from "../constants";
import { isKnownDeviceToken, isKnownDeviceTokenFor, knownDeviceOwner, rememberDevice, revokeAllKnownDevices } from "../known-device";
import { createOwner, updateOwnerPassword } from "../owner";
import { hashToken } from "../tokens";
import { createTestDb } from "./test-db";

const t0 = new Date("2026-12-01T12:00:00Z");
const at = (ms: number) => new Date(t0.getTime() + ms);

describe("known devices", () => {
  let db: Db;
  beforeEach(async () => {
    db = (await createTestDb()).db;
  });

  it("issues a 32-byte token and stores only its SHA-256", () => {
    const token = rememberDevice(db, { userAgent: "Firefox", now: t0 });
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const rows = db.select().from(knownDevices).all();
    expect(rows).toEqual([
      { id: hashToken(token), createdAt: t0, lastSeenAt: t0, expiresAt: at(KNOWN_DEVICE_TTL_MS), userAgent: "Firefox", memberId: null },
    ]);
    expect(isKnownDeviceToken(db, token, at(DAY_MS))).toBe(true);
  });

  it("rejects unknown, empty, oversized and expired tokens", () => {
    const token = rememberDevice(db, { now: t0 });
    expect(isKnownDeviceToken(db, "junk", t0)).toBe(false);
    expect(isKnownDeviceToken(db, "", t0)).toBe(false);
    expect(isKnownDeviceToken(db, undefined, t0)).toBe(false);
    expect(isKnownDeviceToken(db, "x".repeat(10_000), t0)).toBe(false);
    expect(isKnownDeviceToken(db, token, at(KNOWN_DEVICE_TTL_MS))).toBe(false);
  });

  it("reuses and refreshes a valid presented token instead of piling up rows", () => {
    const token = rememberDevice(db, { now: t0 });
    const later = at(100 * DAY_MS);
    expect(rememberDevice(db, { existingToken: token, now: later })).toBe(token);
    const rows = db.select().from(knownDevices).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ createdAt: t0, lastSeenAt: later, expiresAt: new Date(later.getTime() + KNOWN_DEVICE_TTL_MS) });
  });

  it("replaces a junk presented token with a fresh one", () => {
    const token = rememberDevice(db, { existingToken: "forged", now: t0 });
    expect(token).not.toBe("forged");
    expect(isKnownDeviceToken(db, token, t0)).toBe(true);
  });

  it("revokeAllKnownDevices forgets every device", () => {
    const a = rememberDevice(db, { now: t0 });
    const b = rememberDevice(db, { now: t0 });
    revokeAllKnownDevices(db);
    expect(isKnownDeviceToken(db, a, t0)).toBe(false);
    expect(isKnownDeviceToken(db, b, t0)).toBe(false);
  });

  it("a password change revokes every known device", () => {
    createOwner(db, { passwordHash: "$argon2id$old", now: t0 });
    const token = rememberDevice(db, { now: t0 });
    updateOwnerPassword(db, { passwordHash: "$argon2id$new", now: at(1) });
    expect(isKnownDeviceToken(db, token, at(2))).toBe(false);
    expect(db.select().from(knownDevices).all()).toHaveLength(0);
  });

  it("a device only counts as known for the account it belongs to", () => {
    const ownerDevice = rememberDevice(db, { now: t0 });
    const alexDevice = rememberDevice(db, { now: t0, memberId: 7 });
    expect(knownDeviceOwner(db, ownerDevice, t0)).toEqual({ memberId: null });
    expect(knownDeviceOwner(db, alexDevice, t0)).toEqual({ memberId: 7 });
    expect(isKnownDeviceTokenFor(db, ownerDevice, null, t0)).toBe(true);
    expect(isKnownDeviceTokenFor(db, ownerDevice, 7, t0)).toBe(false);
    // A member's phone is no known device for the owner's password.
    expect(isKnownDeviceTokenFor(db, alexDevice, null, t0)).toBe(false);
    expect(isKnownDeviceTokenFor(db, alexDevice, 7, t0)).toBe(true);
    expect(isKnownDeviceTokenFor(db, alexDevice, 7, at(KNOWN_DEVICE_TTL_MS + 1))).toBe(false);
    expect(knownDeviceOwner(db, "nope", t0)).toBeUndefined();
  });
});
