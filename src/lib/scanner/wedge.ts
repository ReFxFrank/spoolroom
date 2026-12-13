/**
 * Keyboard-wedge scanner detection (pure; the window listener lives in
 * src/components/scanner/use-keyboard-wedge.ts).
 *
 * USB and Bluetooth HID scanners "type" a code very fast and end it with Enter (or Tab). A person
 * can't type six or more characters with every gap under ~50 ms, so timing tells them apart:
 *
 * - Digits are read from event.code (Digit0-9, Numpad0-9), so a non-US layout (AZERTY puts
 *   symbols on the digit row) can't corrupt a code. Other printable keys use event.key.
 * - A gap above maxGapMs starts a new buffer. On the suffix key, the buffer is a scan if it has at
 *   least minLength characters and every gap was within maxGapMs.
 * - Outside text fields, keys after the first in a fast run are swallowed so they can't trigger
 *   shortcuts ("n", "s", "/"). The first key of a run can't be told apart yet and passes through.
 * - Inside a text field nothing is swallowed (a fast typist's two-key roll must still work). Only
 *   a burst that is clearly a scanner (also average gap <= maxAvgGapEditableMs) is taken, on the
 *   suffix key; the caller then removes the scanned text from the field again.
 * - Scanners configured without a suffix are caught by flush() after idleFinalizeMs of silence
 *   (outside text fields only); a late suffix within lateSuffixMs is then swallowed.
 */

/** Put this attribute on a field (or a container) whose fields should get scanner input as plain typing. */
export const WEDGE_IGNORE_ATTR = "data-wedge-ignore";

export interface WedgeOptions {
  maxGapMs?: number;
  minLength?: number;
  maxLength?: number;
  maxAvgGapEditableMs?: number;
  idleFinalizeMs?: number;
  lateSuffixMs?: number;
  suffixKeys?: readonly string[];
}

export const WEDGE_DEFAULTS: Required<WedgeOptions> = {
  maxGapMs: 50,
  minLength: 6,
  maxLength: 512,
  maxAvgGapEditableMs: 35,
  idleFinalizeMs: 150,
  lateSuffixMs: 300,
  suffixKeys: ["Enter", "Tab"],
};

export interface WedgeKey {
  key: string;
  code: string;
  /** event.timeStamp (ms). */
  timeStamp: number;
  /** Focus is in a text input, textarea or contenteditable. */
  editable: boolean;
  /** Ctrl, Meta or Alt held (Shift is fine: scanners use it for capitals). */
  modifier?: boolean;
  repeat?: boolean;
  composing?: boolean;
}

export type WedgeAction =
  /** Let the event through untouched. */
  | { type: "pass" }
  /** Part of a scanner burst: preventDefault + stopPropagation. */
  | { type: "swallow" }
  /** Suffix of a scanner burst: swallow it and route `text`. `editable`: strip `text` from the field. */
  | { type: "scan"; text: string; editable: boolean };

/** Digit from event.code, else the printable event.key, else null. */
export function wedgeChar(key: string, code: string): string | null {
  const m = /^(?:Digit|Numpad)([0-9])$/.exec(code);
  if (m) return m[1];
  if (key.length === 1 && key >= " ") return key;
  return null;
}

const IGNORED_KEYS = new Set(["Shift", "CapsLock", "Unidentified", "Dead"]);

export interface WedgeDetector {
  handle(k: WedgeKey): WedgeAction;
  /** Call ~idleFinalizeMs after the last key. Returns a suffix-less scan, if any. */
  flush(now: number): string | null;
  /** True while a burst is being collected (the caller schedules flush()). */
  readonly collecting: boolean;
  reset(): void;
}

export function createWedgeDetector(options: WedgeOptions = {}): WedgeDetector {
  const o = { ...WEDGE_DEFAULTS, ...options };
  let chars: string[] = [];
  let times: number[] = [];
  let editableRun = false;
  let lastScanAt = -Infinity;

  const reset = () => {
    chars = [];
    times = [];
    editableRun = false;
  };

  const gapsOk = (maxAvg: number | null) => {
    let total = 0;
    for (let i = 1; i < times.length; i++) {
      const gap = times[i] - times[i - 1];
      if (gap > o.maxGapMs || gap < 0) return false;
      total += gap;
    }
    if (maxAvg !== null && times.length > 1 && total / (times.length - 1) > maxAvg) return false;
    return true;
  };

  const isBurst = (editable: boolean) =>
    chars.length >= o.minLength && gapsOk(editable ? o.maxAvgGapEditableMs : null);

  return {
    handle(k) {
      if (k.modifier || k.composing || k.repeat) {
        reset();
        return { type: "pass" };
      }
      if (IGNORED_KEYS.has(k.key)) return { type: "pass" };

      if (o.suffixKeys.includes(k.key)) {
        const last = times.length ? times[times.length - 1] : -Infinity;
        const editable = k.editable || editableRun;
        // The suffix can lag the last character a little more than the characters lag each other.
        const fresh = k.timeStamp - last <= Math.max(o.maxGapMs * 2, 100);
        if (chars.length && fresh && isBurst(editable)) {
          const text = chars.join("");
          reset();
          lastScanAt = k.timeStamp;
          return { type: "scan", text, editable };
        }
        const late = chars.length === 0 && k.timeStamp - lastScanAt <= o.lateSuffixMs;
        reset();
        return late ? { type: "swallow" } : { type: "pass" };
      }

      const ch = wedgeChar(k.key, k.code);
      if (ch === null) {
        reset();
        return { type: "pass" };
      }

      const last = times.length ? times[times.length - 1] : null;
      if (last !== null && (k.timeStamp - last > o.maxGapMs || k.timeStamp < last)) reset();
      if (chars.length >= o.maxLength) reset();
      chars.push(ch);
      times.push(k.timeStamp);
      if (k.editable) editableRun = true;

      // Outside fields, swallow the rest of a fast run so it can't fire shortcuts.
      if (!k.editable && !editableRun && chars.length >= 2) return { type: "swallow" };
      return { type: "pass" };
    },
    flush(now) {
      if (!chars.length) return null;
      const last = times[times.length - 1];
      if (now - last < o.idleFinalizeMs) return null;
      const ok = !editableRun && isBurst(false);
      const text = chars.join("");
      reset();
      if (!ok) return null;
      lastScanAt = now;
      return text;
    },
    get collecting() {
      return chars.length > 0;
    },
    reset,
  };
}

/**
 * Removes a scanned burst from a field value. The characters were typed at the caret, so they sit
 * right before `caret` (or at the end when the caret is unknown). Returns null if they aren't there.
 */
export function stripBurst(value: string, text: string, caret: number | null): { value: string; caret: number } | null {
  const end = caret ?? value.length;
  if (end >= text.length && value.slice(end - text.length, end) === text) {
    return { value: value.slice(0, end - text.length) + value.slice(end), caret: end - text.length };
  }
  const at = value.lastIndexOf(text);
  if (at === -1) return null;
  return { value: value.slice(0, at) + value.slice(at + text.length), caret: at };
}
