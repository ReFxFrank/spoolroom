"use client";

import { ScanLine } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ScanLink } from "@/components/scan-flow/scan-link";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { BadgeRefresher, NavBadge } from "./alert-badge";
import { isActive, MORE_ITEMS, NAV_GROUPS, SETTINGS_ITEM, SIDEBAR_PRIMARY, TAB_ITEMS, type NavItem } from "./nav-items";

/*
 * Active-state navigation. `usePathname` can suspend under cacheComponents on
 * routes with unknown dynamic params, so callers render these inside
 * <Suspense> with the `*List` variant (pathname = null) as the fallback.
 */

function SidebarLink({ item, active }: { item: NavItem; active: boolean }) {
  const Icon = item.icon;
  return (
    <Link
      href={item.href}
      aria-current={active ? "page" : undefined}
      className={cn(
        "press flex h-9 items-center gap-[0.6875rem] rounded-[0.625rem] px-3 text-sm",
        active ? "bg-raised font-[620] text-fg" : "font-medium text-sidebar-foreground hover:bg-hover hover:text-fg",
      )}
    >
      <Icon aria-hidden="true" strokeWidth={active ? 2 : 1.75} className="size-[1.1875rem] shrink-0" />
      <span className="truncate">{item.label}</span>
      {item.href === "/shopping" ? <NavBadge /> : null}
    </Link>
  );
}

export function SidebarNavList({ pathname }: { pathname: string | null }) {
  return (
    <nav aria-label="Main" className="flex flex-col gap-3">
      <ul className="flex flex-col">
        {SIDEBAR_PRIMARY.map((item) => (
          <li key={item.href}>
            <SidebarLink item={item} active={isActive(pathname, item.href)} />
          </li>
        ))}
      </ul>
      {NAV_GROUPS.map((group) => (
        <section key={group.label} aria-labelledby={`nav-group-${group.label}`}>
          <h2 id={`nav-group-${group.label}`} className="px-3 pb-1 text-xs font-semibold text-fg-muted">
            {group.label}
          </h2>
          <ul className="flex flex-col">
            {group.items.map((item) => (
              <li key={item.href}>
                <SidebarLink item={item} active={isActive(pathname, item.href)} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </nav>
  );
}

/** Settings, pinned at the bottom of the sidebar above sign out. */
export function SidebarSettingsLinkView({ pathname }: { pathname: string | null }) {
  return (
    <nav aria-label="Settings">
      <SidebarLink item={SETTINGS_ITEM} active={isActive(pathname, SETTINGS_ITEM.href)} />
    </nav>
  );
}

export function SidebarSettingsLink() {
  return <SidebarSettingsLinkView pathname={usePathname()} />;
}

export function SidebarNav() {
  const pathname = usePathname();
  return (
    <>
      <BadgeRefresher pathname={pathname} />
      <SidebarNavList pathname={pathname} />
    </>
  );
}

/**
 * Desktop sidebar's Scan button. Opens the scanner overlay in place (a plain link to /scan until
 * hydrated); on /scan itself it stays lit.
 */
export function SidebarScanLinkView({ active }: { active: boolean }) {
  return (
    <ScanLink
      aria-current={active ? "page" : undefined}
      className={cn(buttonVariants({ variant: "primary", size: "block" }), "relative lg:min-h-11", active && "bg-ink-hover")}
    >
      <ScanLine className="size-[1.1875rem]" aria-hidden="true" strokeWidth={2} />
      Scan
      <kbd className="kbd absolute right-3 bg-transparent text-on-ink opacity-75">S</kbd>
    </ScanLink>
  );
}

export function SidebarScanLink() {
  return <SidebarScanLinkView active={isActive(usePathname(), "/scan")} />;
}

/*
 * Phone tab bar geometry (--tabbar-height 3.5rem = 56px): every cell is bottom-aligned with the same
 * padding, so all five labels share one baseline. Scan's 58px circle hangs above its label and rises
 * 24px (plus its 5px ring) over the bar's hairline: --fab-overhang keeps bars and toasts clear of it.
 */
const TAB = "press relative flex h-full flex-col items-center justify-end gap-1 pb-[0.3125rem]";
/** Grows with the text size as far as five labels fit side by side. */
const TAB_LABEL = "text-[min(0.6875rem,14px)] leading-[0.875rem] font-semibold";

export function TabBarList({ pathname }: { pathname: string | null }) {
  // "More" stays highlighted while on any of its sub-screens.
  const moreActive = isActive(pathname, "/more") || MORE_ITEMS.some((i) => isActive(pathname, i.href));
  return (
    // max-w-lg keeps the five tabs together on tablets instead of spreading across 768px+.
    <ul className="mx-auto grid h-[var(--tabbar-height)] max-w-lg grid-cols-5 grid-rows-1 items-stretch px-2">
      {TAB_ITEMS.map((item) => {
        const Icon = item.icon;
        const active = item.href === "/more" ? moreActive : isActive(pathname, item.href);
        if (item.href === "/scan") {
          // Opens the scanner overlay in place; a plain link to /scan until hydrated.
          return (
            <li key={item.href} className="flex justify-center">
              <ScanLink aria-current={active ? "page" : undefined} className={cn(TAB, "group min-w-16")}>
                {/* The circle comes first in the link: the bulk bar's test measures it. */}
                <span
                  aria-hidden="true"
                  className={cn(
                    "absolute -top-6 grid size-[3.625rem] place-items-center rounded-full bg-ink text-on-ink",
                    "shadow-[0_0_0_5px_var(--raised)] transition-[background-color] duration-[var(--dur)] ease-studio group-hover:bg-ink-hover",
                  )}
                >
                  <Icon className="size-[1.625rem]" strokeWidth={2} />
                </span>
                <span className={cn(TAB_LABEL, active ? "text-fg" : "text-fg-muted")}>Scan</span>
              </ScanLink>
            </li>
          );
        }
        return (
          <li key={item.href} className="min-w-0">
            <Link
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={cn(TAB, TAB_LABEL, active ? "text-fg" : "text-fg-muted active:text-fg")}
            >
              <span className="relative">
                <Icon className="size-[1.4375rem]" aria-hidden="true" strokeWidth={active ? 2 : 1.75} />
                {item.href === "/shopping" ? <NavBadge placement="icon" /> : null}
              </span>
              {item.label}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

export function TabBarNav() {
  const pathname = usePathname();
  return (
    <>
      <BadgeRefresher pathname={pathname} />
      <TabBarList pathname={pathname} />
    </>
  );
}
