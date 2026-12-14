import { Search } from "lucide-react";
import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { Wordmark } from "@/components/brand-mark";
import { OfflineEngineHost } from "@/components/offline/offline-provider";
import { FreshScreen } from "@/components/pwa/app-freshness";
import { SyncStatusBar } from "@/components/offline/pending-writes";
import { ScanFlowHost } from "@/components/scan-flow/scan-flow-host";
import { ScanProvider } from "@/components/scanner/scan-provider";
import { buttonVariants } from "@/components/ui/button";
import { ToastProvider } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { KeyboardShortcuts } from "./keyboard-shortcuts";
import {
  SidebarNav,
  SidebarNavList,
  SidebarScanLink,
  SidebarScanLinkView,
  SidebarSettingsLink,
  SidebarSettingsLinkView,
  TabBarList,
  TabBarNav,
} from "./nav-links";
import { TopBarLeading, TopBarLeadingView } from "./top-bar";
import { SignOutForm } from "./sign-out-form";

/**
 * Authenticated app chrome. Fully static so it prerenders into the App Shell:
 * phone = compact top bar + bottom tab bar with a raised Scan button,
 * desktop (lg+) = fixed sidebar. Page content arrives via `children`.
 */
export function AppShell({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-dvh lg:pl-[var(--sidebar-width)]">
      {/* Toasts survive client navigation because the shell never remounts. */}
      <ToastProvider>
      {/* Scanner overlay, keyboard-wedge listener and decoder prewarm: one instance for every screen. */}
      <ScanProvider>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[60] focus:rounded-md focus:bg-hotend focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-on-hotend"
      >
        Skip to content
      </a>

      <Sidebar />

      {/* Phone top bar: solid canvas, hairline below. Back link on sub-screens, collapsed title on scroll. */}
      <header data-topbar="" className="pt-safe sticky top-0 z-30 border-b border-line bg-canvas lg:hidden">
        <div className="px-gutter relative flex h-[var(--topbar-height)] items-center justify-between">
          <Suspense fallback={<TopBarLeadingView pathname={null} />}>
            <TopBarLeading />
          </Suspense>
          <Link
            href="/inventory"
            aria-label="Search inventory"
            className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "-mr-2.5")}
          >
            <Search className="size-5" aria-hidden="true" />
          </Link>
        </div>
      </header>

      <main
        id="main"
        tabIndex={-1}
        className={cn(
          // px-gutter = max(gutter, safe-area inset) on each side, so the gutter never collapses.
          "px-gutter mx-auto w-full max-w-6xl pt-5 outline-none",
          "pb-[calc(var(--tabbar-height)+var(--safe-bottom)+2.5rem)]",
          "lg:pt-9 lg:pb-14",
        )}
      >
        {/* Offline / "3 changes waiting to sync" (Phase 7); renders nothing when all is synced. */}
        <SyncStatusBar />
        {children}
      </main>

      {/* Phone bottom tab bar */}
      <nav
        aria-label="Primary"
        className="floating-bar pb-safe px-safe fixed inset-x-0 bottom-0 z-40 border-t border-line lg:hidden"
      >
        <Suspense fallback={<TabBarList pathname={null} />}>
          <TabBarNav />
        </Suspense>
      </nav>

      <KeyboardShortcuts />
      {/* The offline write queue's engine: replays on reconnect, focus and a timer. */}
      <OfflineEngineHost />
      {/* Fresh figures without a manual refresh: on return to the app and while idle. */}
      <FreshScreen />
      {/* The app-wide scan result handler: confirm, learn and message sheets for every read. */}
      <ScanFlowHost />
      </ScanProvider>
      </ToastProvider>
    </div>
  );
}

function Sidebar() {
  return (
    <aside className="pt-safe fixed inset-y-0 left-0 z-40 hidden w-[var(--sidebar-width)] flex-col border-r border-line bg-sidebar lg:flex">
      <div className="flex h-16 items-center px-5">
        <Link href="/" aria-label="Spoolroom home" className="rounded-md">
          <Wordmark />
        </Link>
      </div>

      <div className="flex flex-col gap-2.5 px-3 pb-4">
        <form action="/inventory" method="get" role="search" className="relative">
          <label htmlFor="sidebar-search" className="sr-only">
            Search spools
          </label>
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-fg-muted"
            aria-hidden="true"
          />
          <input
            id="sidebar-search"
            name="q"
            type="search"
            placeholder="Search spools"
            autoComplete="off"
            enterKeyHint="search"
            className="input pr-8 pl-8"
            data-shortcut-search=""
          />
          <kbd className="kbd pointer-events-none absolute top-1/2 right-2 -translate-y-1/2">/</kbd>
        </form>
        <Suspense fallback={<SidebarScanLinkView active={false} />}>
          <SidebarScanLink />
        </Suspense>
      </div>

      <div className="flex-1 overflow-y-auto px-3 py-1">
        <Suspense fallback={<SidebarNavList pathname={null} />}>
          <SidebarNav />
        </Suspense>
      </div>

      <div className="border-t border-line px-3 py-3">
        <div className="mb-2">
          <Suspense fallback={<SidebarSettingsLinkView pathname={null} />}>
            <SidebarSettingsLink />
          </Suspense>
        </div>
        {/*
          A disclosure, not a bare "N New spool" line (which read like an error message). Shown only
          with a mouse or trackpad (.shortcut-hint); the shortcuts live in keyboard-shortcuts.tsx.
        */}
        <details className="shortcut-hint group mb-1.5 px-3" data-testid="shortcut-hint">
          <summary className="muted cursor-pointer list-none text-xs select-none hover:text-fg-2 [&::-webkit-details-marker]:hidden">
            <span aria-hidden="true" className="mr-1 inline-block transition-transform group-open:rotate-90">›</span>
            Keyboard shortcuts
          </summary>
          <ul className="muted mt-2 flex flex-col gap-1.5 text-xs">
            <li className="flex items-center gap-2">
              Press <kbd className="kbd">N</kbd> for a new spool
            </li>
            <li className="flex items-center gap-2">
              Press <kbd className="kbd">S</kbd> to scan
            </li>
            <li className="flex items-center gap-2">
              Press <kbd className="kbd">/</kbd> to search
            </li>
          </ul>
        </details>
        <SignOutForm compact />
      </div>
    </aside>
  );
}
