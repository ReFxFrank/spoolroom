"use client";

import { useEffect, useState, type ReactNode } from "react";

/** The percents roll up and the bars fill in this time. */
const OPEN_MS = 1000;

/** The printers. They open once: a page that was kept and comes back shows its figures at once. */
export function PrinterList({ children }: { children: ReactNode }) {
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setOpened(true), OPEN_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className="printers-list" data-opened={opened || undefined}>
      {children}
    </div>
  );
}
