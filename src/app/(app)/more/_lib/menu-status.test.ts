import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSpools } from "@/lib/inventory/spools";
import { bambuJadeWhite } from "@/lib/inventory/__tests__/fixtures";
import { openTestDb, type TestDb } from "../../../../../test/db/test-db";
import { loadMenuFacts } from "./load-menu-facts";
import { menuStatus, type MenuFacts } from "./menu-status";

const NOTHING: MenuFacts = { printing: 0, printsThisMonth: 0, activeProjects: 0, queued: 0, accessoriesLow: 0, overdue: 0, dueSoon: 0, onTheWay: 0, drying: 0, toDry: 0 };

describe("menuStatus", () => {
  it("says nothing when there is nothing to say", () => {
    expect(menuStatus(NOTHING)).toEqual({});
  });

  it("puts each count in words next to its link", () => {
    expect(menuStatus({ ...NOTHING, printing: 2, printsThisMonth: 1200, activeProjects: 3, queued: 4, accessoriesLow: 1, dueSoon: 1, onTheWay: 2, toDry: 1 })).toEqual({
      "/printers": { text: "2 printing" },
      "/prints": { text: "1,200 this month" },
      "/projects": { text: "3" },
      "/queue": { text: "4 waiting" },
      "/accessories": { text: "1 low", hot: true },
      "/maintenance": { text: "1 due soon" },
      "/receive": { text: "2 on the way" },
      "/drying": { text: "1 to dry" },
    });
  });

  it("overdue goes before due soon, what is drying before what should", () => {
    expect(menuStatus({ ...NOTHING, overdue: 1, dueSoon: 5, drying: 2, toDry: 3 })).toEqual({
      "/maintenance": { text: "1 overdue", hot: true },
      "/drying": { text: "2 drying" },
    });
  });
});

describe("loadMenuFacts", () => {
  let t: TestDb;
  beforeEach(() => {
    t = openTestDb();
  });
  afterEach(() => t.close());

  it("is all zero for an empty household and counts ordered spools", () => {
    const now = new Date(2026, 11, 12, 12);
    expect(loadMenuFacts(t.db, now)).toEqual(NOTHING);
    const product = bambuJadeWhite(t.db);
    createSpools(t.db, { productId: product.id, quantity: 2, status: "ordered" }, now);
    createSpools(t.db, { productId: product.id, quantity: 1, status: "sealed" }, now);
    expect(loadMenuFacts(t.db, now)).toEqual({ ...NOTHING, onTheWay: 2 });
  });
});
