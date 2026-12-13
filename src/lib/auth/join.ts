// Shared rules for the public join flow (/join/<token> and /api/auth/join/*). No Next imports.
import { z } from "zod";
import { MINUTE_MS, PASSKEY_NICKNAME_MAX_LENGTH, PASSWORD_MAX_LENGTH } from "./constants";
import type { RateLimitPolicy } from "./rate-limit";
import { registrationResponseSchema } from "./webauthn";

/**
 * Invite links are public, so the join POST routes are rate limited per IP: 5 bad tokens per 15
 * minutes, counted under their own "join" kind (separate from password, passkey and setup failures,
 * so invite probing can't block anybody's sign-in and sign-in typos can't block an invitee). A valid
 * token flips the attempt to a success, which clears only earlier join failures. The /join page
 * itself only reads this limit (a GET must not write). No global cap: tokens are 256-bit, so a
 * global cap would only let a flood block a real invitee.
 */
export const JOIN_RATE_LIMIT: RateLimitPolicy = {
  windowMs: 15 * MINUTE_MS,
  perIpMaxFailures: 5,
  globalMaxFailures: Number.MAX_SAFE_INTEGER,
  globalKinds: [],
};

/** The one answer for an unknown, used, revoked or expired invite. */
export const INVALID_INVITE_MESSAGE =
  "This invite link doesn't work. It may have been used, revoked or expired. Ask for a new one.";

const token = z.string().max(128);

export const joinOptionsBodySchema = z.object({ token, loginName: z.string().max(64) });

export const joinCompleteBodySchema = z.object({
  token,
  loginName: z.string().max(64),
  password: z.string().max(PASSWORD_MAX_LENGTH * 2).optional(),
  confirm: z.string().max(PASSWORD_MAX_LENGTH * 2).optional(),
  passkey: z
    .object({ response: registrationResponseSchema, nickname: z.string().max(PASSKEY_NICKNAME_MAX_LENGTH).optional() })
    .optional(),
});

/** JSON error body of the join routes: the message, plus the form field it belongs to. */
export type JoinErrorBody = { error: string; field?: "loginName" | "password" | "confirm" | "passkey" | "displayName" };
