/**
 * Each person's own "not on my devices" choices for notifications (server-only, synchronous).
 *
 * Push devices are per person, so each person can turn a kind of notification off for themselves:
 * print-done pushes (app setting print_push_off) and the weekly summary (weekly_push_off). Stored as
 * `{ owner: boolean, members: number[] }` in app_settings (no migration), keyed by actorMemberId
 * (null = the owner); default on for everyone. The owner's channel switches still apply on top.
 */
import "server-only";
import { eq } from "drizzle-orm";
import { appSettings } from "@/db/schema/inventory";
import type { DbLike } from "@/lib/inventory/db";

export interface PushOff {
  owner: boolean;
  members: number[];
}

export function readSettingValue(db: DbLike, key: string): unknown {
  return db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, key)).get()?.value;
}

export function writeSettingValue(db: DbLike, key: string, value: unknown): void {
  db.insert(appSettings)
    .values({ key, value })
    .onConflictDoUpdate({ target: appSettings.key, set: { value, updatedAt: new Date() } })
    .run();
}

/** Who turned this kind off for themselves. Anything malformed reads as "nobody". */
export function getPushOff(db: DbLike, key: string): PushOff {
  const v = readSettingValue(db, key) as Partial<PushOff> | null | undefined;
  const members = Array.isArray(v?.members) ? v.members.filter((n): n is number => Number.isInteger(n) && n > 0) : [];
  return { owner: v?.owner === true, members: [...new Set(members)] };
}

/** True when this person (member id, null = the owner) gets this kind on their devices. */
export function pushOnFor(db: DbLike, key: string, memberId: number | null): boolean {
  const off = getPushOff(db, key);
  return memberId === null ? !off.owner : !off.members.includes(memberId);
}

/** True when a device of `memberId` should get it, given an already read PushOff. */
export function allowsPush(off: PushOff, memberId: number | null): boolean {
  return memberId === null ? !off.owner : !off.members.includes(memberId);
}

/** One person's own switch (the caller passes actorMemberId of the signed-in person). */
export function setPushFor(db: DbLike, key: string, memberId: number | null, on: boolean): void {
  db.transaction((tx) => {
    const off = getPushOff(tx, key);
    if (memberId === null) off.owner = !on;
    else off.members = on ? off.members.filter((id) => id !== memberId) : [...new Set([...off.members, memberId])];
    writeSettingValue(tx, key, off);
  });
}
