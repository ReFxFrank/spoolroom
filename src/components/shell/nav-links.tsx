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
        "group relative flex h-9 items-center gap-3 rounded-[0.5rem] px-3 text-sm transition-colors duration-150 ease-out",
        active ? "bg-hover font-semibold text-fg" : "font-medium text-sidebar-foreground hover:bg-hover hover:text-fg",
      )}
    >
      {active ? (
        <span aria-hidden="true" className="absolute inset-y-2 left-0 w-[3px] rounded-r-full bg-hotend-text" />
      ) : null}
      <Icon
        aria-hidden="true"
        strokeWidth={active ? 2.2 : 1.8}
        className={cn("size-4 shrink-0", active ? "text-hotend-text" : "text-fg-muted group-hover:text-fg")}
      />
      <span className="truncate">{item.label}</span>
      {item.href === "/shopping" ? <NavBadge /> : null}
    </Link>
  );
}

export function SidebarNavList({ pathname }: { pathname: string | null }) {
  return (
    <nav aria-label="Main" className="flex flex-col gap-4">
      <ul className="flex flex-col gap-0.5">
        {SIDEBAR_PRIMARY.map((item) => (
          <li key={item.href}>
            <SidebarLink item={item} active={isActive(pathname, item.href)} />
          </li>
        ))}
      </ul>
      {NAV_GROUPS.map((group) => (
        <section key={group.label} aria-labelledby={`nav-group-${group.label}`} className="border-t border-line pt-3">
          <h2 id={`nav-group-${group.label}`} className="mb-1 px-3 text-[0.6875rem] font-semibold tracking-[0.06em] text-fg-muted uppercase">
            {group.label}
          </h2>
          <ul className="flex flex-col gap-0.5">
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
 * Desktop sidebar's primary Scan button; pressed-in look while on /scan. Opens the scanner
 * overlay in place (a plain link to /scan until hydrated).
 */
export function SidebarScanLinkView({ active }: { active: boolean }) {
  return (
    <ScanLink
      aria-current={active ? "page" : undefined}
      className={cn(
        buttonVariants({ variant: "primary", size: "block" }),
        "justify-between",
        active && "bg-hotend-hover shadow-[inset_0_0_0_2px_rgba(255,255,255,0.4)]",
      )}
    >
      <span className="inline-flex items-center gap-2">
        <ScanLine className="size-4" aria-hidden="true" strokeWidth={active ? 2.4 : 2} />
        Scan
      </span>
      <kbd className="kbd border-white/35 bg-transparent text-on-hotend">S</kbd>
    </ScanLink>
  );
}

export function SidebarScanLink() {
  return <SidebarScanLinkView active={isActive(usePathname(), "/scan")} />;
}

/*
 * Phone tab bar geometry (--tabbar-height 3.5rem = 56px): every cell is
 * bottom-aligned with 8px padding, so all five labels share one baseline.
 * Scan's 52px circle sits above its label and rises ~19px over the bar's top
 * hairline (grid-rows-1 pins the row to the bar height; justify-end lets the
 * circle overflow upward). Its label is outside the circle and never overlapped.
 */
const TAB_LABEL = "text-[0.6875rem] leading-[0.6875rem] font-medium";

export function TabBarList({ pathname }: { pathname: string | null }) {
  // "More" stays highlighted while on any of its sub-screens.
  const moreActive = isActive(pathname, "/more") || MORE_ITEMS.some((i) => isActive(pathname, i.href));
  return (
    // max-w-lg keeps the five tabs together on tablets instead of spreading across 768px+.
    <ul className="mx-auto grid h-[var(--tabbar-height)] max-w-lg grid-cols-5 grid-rows-1 items-stretch">
      {TAB_ITEMS.map((item) => {
        const Icon = item.icon;
        const active = item.href === "/more" ? moreActive : isActive(pathname, item.href);
        if (item.href === "/scan") {
          // Opens the scanner overlay in place; a plain link to /scan until hydrated.
          return (
            <li key={item.href} className="flex justify-center">
              <ScanLink
                aria-current={active ? "page" : undefined}
                className="group flex min-w-16 flex-col items-center justify-end gap-1 pb-2"
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "grid size-[3.25rem] shrink-0 place-items-center rounded-full bg-hotend text-on-hotend",
                    "shadow-[0_0_0_4px_var(--surface),var(--shadow-scan)]",
                    "transition-[transform,background-color] duration-150 ease-out group-hover:bg-hotend-hover group-active:scale-95",
                  )}
                >
                  <Icon className="size-6" strokeWidth={2.1} />
                </span>
                <span className={cn(TAB_LABEL, active ? "text-hotend-text" : "text-fg-muted")}>Scan</span>
              </ScanLink>
            </li>
          );
        }
        return (
          <li key={item.href} className="flex">
            <Link
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                TAB_LABEL,
                "relative flex flex-1 flex-col items-center justify-end gap-1 pb-2 transition-colors duration-150 ease-out",
                active ? "text-hotend-text" : "text-fg-muted active:text-fg",
              )}
            >
              {active ? (
                <span aria-hidden="true" className="absolute top-0 h-[3px] w-7 rounded-b-full bg-hotend-text" />
              ) : null}
              <span className="relative">
                <Icon className="size-6" aria-hidden="true" strokeWidth={active ? 2.2 : 1.75} />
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
