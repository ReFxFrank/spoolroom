"use client";

import { useEffect, useRef } from "react";
import { createWedgeDetector, stripBurst, WEDGE_IGNORE_ATTR, type WedgeOptions } from "@/lib/scanner/wedge";

/** Inputs whose value is free text, so a burst typed into them can be stripped out again. */
const TEXT_INPUT_TYPES = new Set(["text", "search", "tel", "url", "email", "number", ""]);

/** Inputs that take no typed characters: a fast run of keys on them may be swallowed as a scan. */
const NON_TYPING_INPUT_TYPES = new Set(["button", "submit", "reset", "checkbox", "radio", "image", "file", "range", "color", "hidden"]);

/**
 * The focused form control that takes typing, or null. Date / time inputs and selects count too
 * (their keys are typed digits and type-ahead letters), so the wedge never swallows keys there.
 */
function editableTarget(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof HTMLElement)) return null;
  if (target.isContentEditable) return target;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return target;
  if (target instanceof HTMLInputElement && !NON_TYPING_INPUT_TYPES.has(target.type)) return target;
  return null;
}

function isTextField(el: HTMLElement | null): el is HTMLInputElement | HTMLTextAreaElement {
  return el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && TEXT_INPUT_TYPES.has(el.type));
}

/** Sets a field's value so React's onChange sees it (native setter + input event). */
function setFieldValue(el: HTMLInputElement | HTMLTextAreaElement, value: string, caret: number) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  try {
    el.setSelectionRange(caret, caret);
  } catch {
    // type=number/email don't support selection ranges.
  }
}

function caretOf(el: HTMLInputElement | HTMLTextAreaElement): number | null {
  try {
    return el.selectionStart;
  } catch {
    return null;
  }
}

/**
 * Listens for keyboard-wedge scanner bursts on the whole window (capture phase) and calls
 * `onScan(text)` for each. No hidden input, so focus is never stolen and the iOS keyboard never
 * pops. When the burst landed in a text field, the scanned characters are removed from it again.
 */
export function useKeyboardWedge(onScan: (text: string) => void, options: WedgeOptions & { enabled?: boolean } = {}) {
  const onScanRef = useRef(onScan);
  useEffect(() => {
    onScanRef.current = onScan;
  });

  const { enabled = true, ...detectorOptions } = options;
  const optionsKey = JSON.stringify(detectorOptions);

  useEffect(() => {
    if (!enabled) return;
    const detector = createWedgeDetector(JSON.parse(optionsKey) as WedgeOptions);
    const idleMs = (JSON.parse(optionsKey) as WedgeOptions).idleFinalizeMs ?? 150;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const scheduleFlush = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      if (!detector.collecting) return;
      timer = setTimeout(() => {
        timer = null;
        const text = detector.flush(performance.now());
        if (text) onScanRef.current(text);
      }, idleMs + 10);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      // Never inspect or rewrite password fields; fields that opt out get plain typing.
      if (target?.closest(`[${WEDGE_IGNORE_ATTR}]`) || (target instanceof HTMLInputElement && target.type === "password")) {
        detector.reset();
        return;
      }
      const field = editableTarget(event.target);
      const action = detector.handle({
        key: event.key,
        code: event.code,
        timeStamp: event.timeStamp,
        editable: field !== null,
        modifier: event.ctrlKey || event.metaKey || event.altKey,
        repeat: event.repeat,
        composing: event.isComposing,
      });
      if (action.type === "pass") {
        scheduleFlush();
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (action.type === "swallow") {
        scheduleFlush();
        return;
      }
      if (timer) clearTimeout(timer);
      timer = null;
      if (action.editable && isTextField(field)) {
        const stripped = stripBurst(field.value, action.text, caretOf(field));
        if (stripped) setFieldValue(field, stripped.value, stripped.caret);
      }
      onScanRef.current(action.text);
    };

    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => {
      window.removeEventListener("keydown", onKeyDown, { capture: true });
      if (timer) clearTimeout(timer);
    };
  }, [enabled, optionsKey]);
}
