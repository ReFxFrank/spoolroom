// Fictional account facts shared by the fake Bambu Cloud (fake-bambu.mjs, run by start-server.mjs)
// and the specs (through fake-bambu-client.ts). Plain ESM so both sides can import it.

export const FAKE_EMAIL = "robin@e2e.test";
/** An email starting with "tfa" gets Bambu's authenticator (2FA) step instead of a token. */
export const FAKE_TFA_EMAIL = "tfa@e2e.test";
export const FAKE_UID = "4040404040";
/** The code that signs in; FAKE_EXPIRED_CODE is "expired"; any other code is "wrong". */
export const FAKE_CODE = "246810";
export const FAKE_EXPIRED_CODE = "111111";
/** Every token the fake issues starts with this (the at-rest check searches the DB row for it). */
export const FAKE_TOKEN_PREFIX = "e2e-token-";
export const FAKE_P1S_SERIAL = "01P00E2E0000001";
export const FAKE_P2S_SERIAL = "22E00E2E0000002";
