// Types shared by server code and client components. No runtime imports here.
import type { Actor } from "./actor";

export type { Actor } from "./actor";

/** A validated session and who it belongs to (the owner or a household member). */
export type AuthSession = { sessionId: string; expiresAt: Date; actor: Actor };

export type PasskeySummary = {
  id: string;
  nickname: string;
  deviceType: "singleDevice" | "multiDevice";
  backedUp: boolean;
  transports: string[];
  createdAt: string;
  lastUsedAt: string | null;
};

/** JSON error body returned by every /api/auth route. */
export type AuthErrorBody = { error: string };
