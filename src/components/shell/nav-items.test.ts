import { describe, expect, it } from "vitest";
import { backFor, MORE_ITEMS, NAV_GROUPS, TAB_ITEMS } from "./nav-items";

describe("backFor (phone top bar back link)", () => {
  it.each([
    ["/", null],
    ["/inventory", null],
    ["/scan", null],
    ["/shopping", null],
    ["/more", null],
    ["/receive", { href: "/more", label: "More" }],
    ["/labels", { href: "/more", label: "More" }],
    ["/catalog", { href: "/more", label: "More" }],
    ["/locations", { href: "/more", label: "More" }],
    ["/purchases", { href: "/more", label: "More" }],
    ["/stats", { href: "/more", label: "More" }],
    ["/drying", { href: "/more", label: "More" }],
    ["/settings", { href: "/more", label: "More" }],
    ["/settings/printers", { href: "/settings", label: "Settings" }],
    ["/settings/barcodes", { href: "/settings", label: "Settings" }],
    ["/printers", { href: "/more", label: "More" }],
    ["/accessories", { href: "/more", label: "More" }],
    ["/accessories/new", { href: "/accessories", label: "Accessories" }],
    ["/accessories/12", { href: "/accessories", label: "Accessories" }],
    ["/maintenance", { href: "/more", label: "More" }],
    ["/maintenance/new", { href: "/maintenance", label: "Maintenance" }],
    ["/maintenance/3", { href: "/maintenance", label: "Maintenance" }],
    ["/prints", { href: "/more", label: "More" }],
    ["/prints/models", { href: "/prints", label: "Prints" }],
    ["/prints/7", { href: "/prints", label: "Prints" }],
    ["/projects", { href: "/more", label: "More" }],
    ["/projects/3", { href: "/projects", label: "Projects" }],
    ["/queue", { href: "/more", label: "More" }],
    ["/catalog/new", { href: "/catalog", label: "Catalog" }],
    ["/catalog/12", { href: "/catalog", label: "Catalog" }],
    ["/catalog/12/edit", { href: "/catalog/12", label: "Product" }],
    ["/catalog/brands", { href: "/catalog", label: "Catalog" }],
    ["/catalog/brands/new", { href: "/catalog/brands", label: "Brands" }],
    ["/catalog/brands/3/edit", { href: "/catalog/brands", label: "Brands" }],
    ["/inventory/new", { href: "/inventory", label: "Inventory" }],
    ["/inventory/count", { href: "/inventory", label: "Inventory" }],
    ["/inventory/S-0042", { href: "/inventory", label: "Inventory" }],
    ["/inventory/s-0042/edit", { href: "/inventory/S-0042", label: "S-0042" }],
    ["/locations/new", { href: "/locations", label: "Locations" }],
    ["/locations/4/edit", { href: "/locations", label: "Locations" }],
    ["/locations/printers/new", { href: "/locations", label: "Locations" }],
    ["/locations/printers/2", { href: "/locations", label: "Locations" }],
    ["/purchases/new", { href: "/purchases", label: "Purchases" }],
    ["/purchases/7", { href: "/purchases", label: "Purchases" }],
    ["/purchases/7/edit", { href: "/purchases/7", label: "Purchase" }],
  ])("%s", (path, expected) => {
    expect(backFor(path)).toEqual(expected);
  });

  it("is null while the pathname is unknown", () => {
    expect(backFor(null)).toBeNull();
  });
});

describe("navigation entries", () => {
  it("keeps Scan as the raised center tab (a link to /scan before hydration)", () => {
    expect(TAB_ITEMS.map((i) => i.href)).toEqual(["/", "/inventory", "/scan", "/shopping", "/more"]);
  });

  it("lists Receive and Labels on the More screen and in the sidebar", () => {
    expect(MORE_ITEMS.map((i) => i.href)).toEqual(["/receive", "/catalog", "/locations", "/labels", "/drying", "/printers", "/prints", "/projects", "/queue", "/accessories", "/maintenance", "/purchases", "/stats", "/settings"]);
    expect(NAV_GROUPS.map((g) => g.label)).toEqual(["Filament", "Printers", "Money"]);
  });
});
