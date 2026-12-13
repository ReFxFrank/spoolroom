// Pure user-agent helpers (server and client safe). Used only to skip rendering markup a device
// can never show (the desktop table on a phone, Phase 7 performance); never to gate features.

/**
 * True for phones: iPhone / iPod, Android phones ("Mobile" in the UA) and other "Mobile" browsers.
 * iPads and Android tablets are not phones (they can be wide enough for desktop layouts), and
 * iPadOS reports a Mac user agent anyway. An unknown or missing UA counts as "not a phone", so the
 * full markup is the safe default.
 */
export function isPhoneUserAgent(ua: string | null | undefined): boolean {
  if (!ua) return false;
  if (/iPad|Tablet/i.test(ua)) return false;
  if (/iPhone|iPod/.test(ua)) return true;
  if (/Android/.test(ua)) return /Mobile/.test(ua);
  return /Mobi/.test(ua);
}
