import {
  ChartColumn,
  History,
  Ellipsis,
  House,
  Layers3,
  Library,
  ListOrdered,
  MapPin,
  Package,
  PackageCheck,
  Printer,
  Receipt,
  ScanLine,
  Settings,
  ShoppingCart,
  Wrench,
  Bolt,
  Droplets,
  FolderKanban,
  type LucideIcon,
} from "lucide-react";

export type NavItem = {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Keyboard shortcut shown in the desktop sidebar. */
  shortcut?: string;
};

/** Phone bottom tab bar. Scan is the raised center action. */
export const TAB_ITEMS: readonly NavItem[] = [
  { href: "/", label: "Home", icon: House },
  { href: "/inventory", label: "Inventory", icon: Package },
  { href: "/scan", label: "Scan", icon: ScanLine },
  { href: "/shopping", label: "Shopping", icon: ShoppingCart },
  { href: "/more", label: "More", icon: Ellipsis },
];

export type NavGroup = { label: string; items: readonly NavItem[] };

/**
 * Secondary destinations in groups (the owner, 2026-12-13: "organize/modernize this a little better"):
 * the More screen on phones, the sidebar on desktop. Settings is apart (SETTINGS_ITEM): pinned at
 * the bottom of the sidebar, last on the More screen.
 */
export const NAV_GROUPS: readonly NavGroup[] = [
  {
    label: "Filament",
    items: [
      { href: "/receive", label: "Receive", icon: PackageCheck },
      { href: "/catalog", label: "Catalog", icon: Library },
      { href: "/locations", label: "Locations", icon: MapPin },
      { href: "/labels", label: "Labels", icon: Printer },
      { href: "/drying", label: "Drying log", icon: Droplets },
    ],
  },
  {
    label: "Printers",
    items: [
      { href: "/printers", label: "Printers", icon: Layers3 },
      { href: "/prints", label: "Prints", icon: History },
      { href: "/projects", label: "Projects", icon: FolderKanban },
      { href: "/queue", label: "Print queue", icon: ListOrdered },
      { href: "/accessories", label: "Accessories", icon: Bolt },
      { href: "/maintenance", label: "Maintenance", icon: Wrench },
    ],
  },
  {
    label: "Money",
    items: [
      { href: "/purchases", label: "Purchases", icon: Receipt },
      { href: "/stats", label: "Stats", icon: ChartColumn },
    ],
  },
];

export const SETTINGS_ITEM: NavItem = { href: "/settings", label: "Settings", icon: Settings };

/** Every secondary destination, in order (the More tab stays highlighted on each). */
export const MORE_ITEMS: readonly NavItem[] = [...NAV_GROUPS.flatMap((g) => g.items), SETTINGS_ITEM];

/** Desktop sidebar: primary destinations (Scan is a button above them). */
export const SIDEBAR_PRIMARY: readonly NavItem[] = [
  { href: "/", label: "Home", icon: House },
  { href: "/inventory", label: "Inventory", icon: Package },
  { href: "/shopping", label: "Shopping", icon: ShoppingCart },
];

export function isActive(pathname: string | null, href: string): boolean {
  if (pathname === null) return false;
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** Attribute marking the search field that the "/" shortcut focuses. */
export const SEARCH_SHORTCUT_ATTR = "data-shortcut-search";

export type BackLink = { href: string; label: string };

const CATALOG: BackLink = { href: "/catalog", label: "Catalog" };
const BRANDS: BackLink = { href: "/catalog/brands", label: "Brands" };
const INVENTORY: BackLink = { href: "/inventory", label: "Inventory" };
const LOCATIONS: BackLink = { href: "/locations", label: "Locations" };
const PURCHASES: BackLink = { href: "/purchases", label: "Purchases" };
const MORE: BackLink = { href: "/more", label: "More" };
const SETTINGS: BackLink = { href: "/settings", label: "Settings" };
const ACCESSORIES: BackLink = { href: "/accessories", label: "Accessories" };
const MAINTENANCE: BackLink = { href: "/maintenance", label: "Maintenance" };
const PRINTS: BackLink = { href: "/prints", label: "Prints" };
const PROJECTS: BackLink = { href: "/projects", label: "Projects" };

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * Phone top bar back link for screens below a tab (iOS navigation pattern).
 * Each sub-screen goes up one level in the route tree:
 * - /receive, /labels, /catalog, /locations, /purchases, /stats, /settings -> More
 * - /catalog/new, /catalog/brands, /catalog/[id] -> Catalog; /catalog/[id]/edit -> Product
 * - /catalog/brands/new, /catalog/brands/[id]/edit -> Brands
 * - /inventory/new, /inventory/count, /inventory/[code] -> Inventory; /inventory/[code]/edit -> S-0042
 * - /locations/new, /locations/[id]/edit, /locations/printers/* -> Locations
 * - /purchases/new, /purchases/[id] -> Purchases; /purchases/[id]/edit -> Purchase
 * - /printers -> More; /settings/printers, /settings/barcodes -> Settings
 * - /accessories, /maintenance -> More; their sub-screens -> Accessories / Maintenance
 * - /prints -> More; /prints/models, /prints/[id] -> Prints
 * - /projects -> More; /projects/[id] -> Projects
 * - /queue -> More
 */
export function backFor(pathname: string | null): BackLink | null {
  if (pathname === null) return null;
  const segments = pathname.split("/").filter(Boolean);
  if (segments.length === 0) return null;
  const [section, second, third, fourth] = segments;
  const depth = segments.length;

  switch (section) {
    case "inventory":
      if (depth === 1) return null; // a tab
      if (depth >= 3 && third === "edit" && second !== "new" && second !== "count") {
        const code = decodeSegment(second).toUpperCase();
        return { href: `/inventory/${encodeURIComponent(code)}`, label: code };
      }
      return INVENTORY;
    case "catalog":
      if (depth === 1) return MORE;
      if (second === "brands") return depth === 2 ? CATALOG : BRANDS;
      if (depth >= 3 && third === "edit" && second !== "new") {
        return { href: `/catalog/${encodeURIComponent(decodeSegment(second))}`, label: "Product" };
      }
      return CATALOG;
    case "locations":
      // /locations/printers/[id]/... sub-screens (if any) go back to the printer.
      if (second === "printers" && depth >= 4 && third !== "new" && fourth) {
        return { href: `/locations/printers/${encodeURIComponent(decodeSegment(third))}`, label: "Printer" };
      }
      return depth === 1 ? MORE : LOCATIONS;
    case "purchases":
      if (depth === 1) return MORE;
      if (depth >= 3 && third === "edit" && second !== "new") {
        return { href: `/purchases/${encodeURIComponent(decodeSegment(second))}`, label: "Purchase" };
      }
      return PURCHASES;
    case "settings":
      return depth === 1 ? MORE : SETTINGS;
    case "accessories":
      return depth === 1 ? MORE : ACCESSORIES;
    case "maintenance":
      return depth === 1 ? MORE : MAINTENANCE;
    case "prints":
      return depth === 1 ? MORE : PRINTS;
    case "projects":
      return depth === 1 ? MORE : PROJECTS;
    default:
      if (MORE_ITEMS.some((item) => isActive(pathname, item.href))) return MORE;
      return null;
  }
}
