/**
 * The Anthropic client for name translation: the same key and streaming client as label photos
 * (ANTHROPIC_API_KEY, server-side only); test mode swaps in the fake.
 */
import "server-only";
import { getAnthropicReadClient } from "@/lib/label-photo/client";
import type { LabelClient } from "@/lib/label-photo/parser";
import { createFakeTranslateClient, translateFakeDir } from "./fake";

type Env = Record<string, string | undefined>;

export function isTranslateConfigured(env: Env = process.env): boolean {
  return translateFakeDir(env) !== null || Boolean(env.ANTHROPIC_API_KEY?.trim());
}

export function getTranslateClient(env: Env = process.env): LabelClient | null {
  const fakeDir = translateFakeDir(env);
  if (fakeDir) return createFakeTranslateClient(fakeDir);
  return getAnthropicReadClient(env);
}
