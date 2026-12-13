// The single owner row.
import { eq, isNull } from "drizzle-orm";
import type { Db } from "@/db/client";
import { knownDevices, owner, type Owner } from "@/db/schema/auth";
import { generateToken } from "./tokens";

const OWNER_ID = 1;

export function getOwner(db: Db): Owner | undefined {
  return db.select().from(owner).where(eq(owner.id, OWNER_ID)).get();
}

export function ownerExists(db: Db): boolean {
  return db.select({ id: owner.id }).from(owner).where(eq(owner.id, OWNER_ID)).get() !== undefined;
}

/** Inserts the owner. Returns false if one already exists (setup raced or was replayed). */
export function createOwner(db: Db, opts: { passwordHash: string; now?: Date }): boolean {
  const now = opts.now ?? new Date();
  const result = db
    .insert(owner)
    .values({ id: OWNER_ID, passwordHash: opts.passwordHash, webauthnUserId: generateToken(32), createdAt: now, updatedAt: now })
    .onConflictDoNothing()
    .run();
  return result.changes === 1;
}

/**
 * Changes the owner password. The owner's known devices are revoked in the same transaction, so a
 * browser that only knew the old password loses its exemption from the global failure cap. Members'
 * devices are left alone. (Callers should also sign the owner out elsewhere with deleteSessionsFor().)
 */
export function updateOwnerPassword(db: Db, opts: { passwordHash: string; now?: Date }): void {
  db.transaction((tx) => {
    tx.update(owner)
      .set({ passwordHash: opts.passwordHash, updatedAt: opts.now ?? new Date() })
      .where(eq(owner.id, OWNER_ID))
      .run();
    tx.delete(knownDevices).where(isNull(knownDevices.memberId)).run(); // revokeKnownDevicesFor(owner), in the transaction
  });
}
