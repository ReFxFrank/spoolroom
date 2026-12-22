"use client";

import { Check, CircleAlert, Info, X } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

export type ToastTone = "success" | "error" | "info";
/** One button on the toast ("Undo"). Tapping it dismisses the toast, then runs `onClick`. */
export type ToastAction = { label: string; onClick: () => void };
export type ToastOptions = {
  tone?: ToastTone;
  /** ms, default 4000 (errors 6000, toasts with an action 10000). */
  duration?: number;
  action?: ToastAction;
};
type ToastItem = { id: number; message: string; tone: ToastTone; duration: number; action?: ToastAction; leaving?: boolean };

type ToastApi = {
  toast: (message: string, options?: ToastOptions) => void;
  dismiss: (id: number) => void;
};

const ToastContext = createContext<ToastApi | null>(null);
const NOOP: ToastApi = { toast: () => {}, dismiss: () => {} };
const MAX_TOASTS = 3;
/** As long as the way out in globals.css (`.toast[data-leaving]`, --dur). */
const LEAVE_MS = 240;

/**
 * Small confirmations ("Saved 3 spools"). Mounted once in AppShell, so a toast
 * fired just before a redirect survives the navigation.
 *
 *   const { toast } = useToast();
 *   toast("Saved 3 spools");
 *   toast("Couldn't save", { tone: "error" });
 *   toast("Moved 3 spools to Shelf A", { action: { label: "Undo", onClick: undo } });
 *
 * Announced politely (aria-live). Never the only place an error is shown:
 * form errors still render next to the form.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => {
    setToasts((list) => list.map((t) => (t.id === id ? { ...t, leaving: true } : t)));
    setTimeout(() => setToasts((list) => list.filter((t) => t.id !== id)), LEAVE_MS);
  }, []);

  const toast = useCallback((message: string, options?: ToastOptions) => {
    const tone = options?.tone ?? "success";
    const action = options?.action;
    const duration = options?.duration ?? (action ? 10_000 : tone === "error" ? 6000 : 4000);
    const id = nextId.current++;
    setToasts((list) => [...list, { id, message, tone, duration, action }].slice(-MAX_TOASTS));
  }, []);

  const api = useMemo(() => ({ toast, dismiss }), [toast, dismiss]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="toast-region" aria-live="polite" aria-relevant="additions text" role="region" aria-label="Notifications">
        {toasts.map((t) => (
          <ToastView key={t.id} item={t} onDismiss={dismiss} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

const ICONS = { success: Check, error: CircleAlert, info: Info } as const;

function ToastView({ item, onDismiss }: { item: ToastItem; onDismiss: (id: number) => void }) {
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (paused || item.leaving) return;
    const timer = setTimeout(() => onDismiss(item.id), item.duration);
    return () => clearTimeout(timer);
  }, [item.id, item.duration, item.leaving, onDismiss, paused]);

  const Icon = ICONS[item.tone];
  return (
    <div
      className="toast"
      data-tone={item.tone}
      data-leaving={item.leaving || undefined}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <Icon className="toast-icon size-[1.125rem] shrink-0" strokeWidth={2.25} aria-hidden="true" />
      <p className="min-w-0 flex-1 py-2 text-sm [overflow-wrap:anywhere] leading-[1.125rem] font-semibold">{item.message}</p>
      {item.action ? (
        <button
          type="button"
          className="toast-action"
          onClick={() => {
            onDismiss(item.id);
            item.action?.onClick();
          }}
        >
          {item.action.label}
        </button>
      ) : null}
      <button type="button" className="toast-close" aria-label="Dismiss" onClick={() => onDismiss(item.id)}>
        <X className="size-[1.125rem]" aria-hidden="true" />
      </button>
    </div>
  );
}

/** Toast API. Outside a ToastProvider it is a silent no-op. */
export function useToast(): ToastApi {
  return useContext(ToastContext) ?? NOOP;
}

/**
 * Fires one toast when it mounts, e.g. after a redirect that carries a flag:
 *   {searchParams.saved ? <FlashToast message={`Saved ${n} spools`} /> : null}
 */
export function FlashToast({ message, tone }: { message: string; tone?: ToastTone }) {
  const { toast } = useToast();
  const fired = useRef(false);
  useEffect(() => {
    if (fired.current) return;
    fired.current = true;
    toast(message, { tone });
  }, [message, tone, toast]);
  return null;
}
