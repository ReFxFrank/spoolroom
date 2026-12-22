"use client";

import Link from "next/link";
import type { ComponentProps, MouseEvent, ReactNode } from "react";
import { useScan } from "@/components/scanner/scan-provider";
import { isPlainClick } from "./flow-logic";

type ScanLinkProps = Omit<ComponentProps<typeof Link>, "href"> & {
  /** Keep the camera open after each save (default: one scan, then close). */
  continuous?: boolean;
};

/**
 * A link to /scan that opens the scanner overlay in place. openScanner() runs synchronously
 * inside the click, which is what unlocks the beep on iOS (audio needs the user gesture).
 * Before hydration, or on a modified click (new tab), it is an ordinary link to the /scan page.
 */
export function ScanLink({ continuous, onClick, children, ...props }: ScanLinkProps) {
  const { openScanner } = useScan();
  function handleClick(event: MouseEvent<HTMLAnchorElement>) {
    onClick?.(event);
    if (event.defaultPrevented || !isPlainClick(event)) return;
    event.preventDefault();
    openScanner(continuous ? { continuous: true } : undefined);
  }
  return (
    <Link href="/scan" prefetch={false} onClick={handleClick} {...props}>
      {children}
    </Link>
  );
}

/** The /scan page's big "Open the camera" button (and anywhere a real button fits better than a link). */
export function OpenScannerButton({
  className,
  children,
  continuous,
}: {
  className?: string;
  children: ReactNode;
  continuous?: boolean;
}) {
  const { openScanner } = useScan();
  return (
    <button
      type="button"
      className={className}
      onClick={() => openScanner(continuous ? { continuous: true } : undefined)}
    >
      {children}
    </button>
  );
}

/** The camera's four corners on its closed door (`.scan-door`): what the button opens. */
export function ScanFrame() {
  return (
    <span className="scan-door-frame" aria-hidden="true">
      {[0, 1, 2, 3].map((i) => (
        <svg key={i} viewBox="0 0 32 32">
          <path d="M30 2H12A10 10 0 0 0 2 12v18" />
        </svg>
      ))}
    </span>
  );
}
