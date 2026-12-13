/**
 * The instant drying session behind "Mark dried today" (server-only). Kept apart from service.ts so
 * src/lib/inventory/spools.ts (markDried) can use it without an import cycle.
 */
import "server-only";
import { randomUUID } from "node:crypto";
import { dryingSessions, dryingSessionSpools, type DryingSession } from "@/db/schema/drying";
import type { DbLike } from "@/lib/inventory/db";

/** Records "dried at `at`" as a quick session (started = ended = at) for one spool. */
export function recordQuickDried(db: DbLike, spoolId: number, at: number, actorMemberId: number | null): DryingSession {
  const session = db
    .insert(dryingSessions)
    .values({
      key: randomUUID(),
      startedAt: at,
      endedAt: at,
      quick: true,
      startedByMemberId: actorMemberId,
      endedByMemberId: actorMemberId,
      createdAt: at,
      updatedAt: at,
    })
    .returning()
    .get();
  db.insert(dryingSessionSpools).values({ sessionId: session.id, spoolId }).run();
  return session;
}
