/**
 * The Anthropic client for order imports. Server-only: the same streaming client and key as label
 * photos (ANTHROPIC_API_KEY, never logged or sent to the browser); test mode swaps in the fake.
 */
import "server-only";
import { getAnthropicReadClient } from "@/lib/label-photo/client";
import type { LabelClient } from "@/lib/label-photo/parser";
import { createFakeOrderClient, orderParseFakeDir } from "./fake";

type Env = Record<string, string | undefined>;

/** True when order imports can run: a key is set, or the (allowed) e2e fake is active. */
export function isOrderImportConfigured(env: Env = process.env): boolean {
  return orderParseFakeDir(env) !== null || Boolean(env.ANTHROPIC_API_KEY?.trim());
}

/** The client to read orders with, or null when no key is configured. */
export function getOrderClient(env: Env = process.env): LabelClient | null {
  const fakeDir = orderParseFakeDir(env);
  if (fakeDir) return createFakeOrderClient(fakeDir);
  return getAnthropicReadClient(env);
}
