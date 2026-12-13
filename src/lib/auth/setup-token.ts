import { constantTimeEqual } from "./tokens";
import type { AuthEnv } from "./config";

/** The configured SETUP_TOKEN, or null when setup is disabled (unset or blank). */
export function getSetupToken(env: AuthEnv = process.env): string | null {
  const token = env.SETUP_TOKEN?.trim();
  return token ? token : null;
}

/** Constant-time check of a submitted setup token. Always false when setup is disabled. */
export function verifySetupToken(provided: string, expected: string | null): boolean {
  if (!expected) return false;
  return constantTimeEqual(provided.trim(), expected);
}
