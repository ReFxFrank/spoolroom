/**
 * Test-only: a large, realistic household for performance work (Phase 7). Used by the query-count
 * guard (test/perf/query-count.test.ts) and by the measurement run (test/perf/run.ts, `pnpm perf`).
 *
 * Deterministic (seeded PRNG), fictional names and hexes (not catalog data). Defaults: 20 brands,
 * 150 products, 520 spools in every status, ~14 months of usage events, purchases with prices,
 * two printers with AMS units and loaded slots, shelves and dry boxes, staples (so the shopping
 * list and Home's low-stock row have work), picture rows for a third of the products, and a print
 * job (print history) for every print event, a few with an unbooked slot.
 *
 * Brands, products, printers and locations go through the app's own services; spools, purchases
 * and usage events are bulk inserts in one transaction (the services would take minutes for this
 * many rows and add nothing the guard needs).
 */
import { owner } from "@/db/schema/auth";
import {
  purchases,
  spools,
  usageEvents,
  type SpoolStatus,
} from "@/db/schema/inventory";
import { itemPictures } from "@/db/schema/pictures";
import { printerSyncPrintJobs, printerSyncPrintUsage } from "@/db/schema/printer-sync";
import type { Db } from "@/db/client";
import { formatSpoolCode } from "@/db/ids";
import { createBrand } from "@/lib/inventory/brands";
import {
  addAmsUnit,
  createLocation,
  createPrinter,
} from "@/lib/inventory/locations";
import { createProduct, setStaple } from "@/lib/inventory/products";

export interface LargeSeedOptions {
  brands?: number;
  products?: number;
  spools?: number;
  /** Months of usage history. */
  months?: number;
  now?: number;
  /** Owner row (needed by a real server; the query guard doesn't care). */
  withOwner?: boolean;
  /** Picture rows (default true). Off for screenshots: the seeded rows have no image files. */
  pictures?: boolean;
}

export interface LargeSeed {
  brandIds: number[];
  productIds: number[];
  spoolCount: number;
  usageEventCount: number;
  purchaseCount: number;
}

const MATERIALS: readonly [string, string | null, string[]][] = [
  ["PLA", "PLA Basic", []],
  ["PLA", "PLA Matte", ["matte"]],
  ["PLA", "PLA Silk", ["silk"]],
  ["PETG", "PETG HF", []],
  ["PETG", null, []],
  ["ABS", null, []],
  ["ASA", null, []],
  ["TPU", "TPU 95A", []],
  ["PLA", "PLA-CF", ["cf"]],
  ["PA", "PA6-CF", ["cf"]],
];
const COLORS = [
  "Ivory",
  "Charcoal",
  "Signal Red",
  "Ocean Blue",
  "Moss Green",
  "Sunflower",
  "Lilac",
  "Graphite",
  "Coral",
  "Teal",
  "Sand",
  "Plum",
  "Mint",
  "Copper",
  "Sky",
  "Rust",
  "Olive",
  "Bone",
  "Cherry",
  "Slate",
  "Lemon",
  "Navy",
  "Peach",
  "Forest",
];
const STATUS_MIX: readonly [SpoolStatus, number][] = [
  ["sealed", 0.34],
  ["open", 0.22],
  ["loaded", 0.03],
  ["empty", 0.18],
  ["archived", 0.2],
  ["ordered", 0.03],
];

/** mulberry32: small deterministic PRNG. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DAY = 86_400_000;
const PRINT_SERIALS = ["01P00APERF00001", "22E00APERF00002"] as const;
const PRINT_MODELS = ["Cable clip", "Rear Dry Pod AMS 2 PRO", "Hook", "龙猫 摆件", "Bracket", "Benchy"] as const;

export function seedLargeHousehold(
  db: Db,
  opts: LargeSeedOptions = {},
): LargeSeed {
  const nBrands = opts.brands ?? 20;
  const nProducts = opts.products ?? 150;
  const nSpools = opts.spools ?? 520;
  const months = opts.months ?? 14;
  const now = opts.now ?? Date.now();
  const rand = prng(42);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;
  const hex = () =>
    `#${Math.floor(rand() * 0xffffff)
      .toString(16)
      .padStart(6, "0")
      .toUpperCase()}`;

  if (opts.withOwner) {
    db.insert(owner)
      .values({
        id: 1,
        passwordHash: "$argon2id$v=19$m=19456,t=2,p=1$perf$perf",
        webauthnUserId: "perf-owner",
        createdAt: new Date(now),
        updatedAt: new Date(now),
      })
      .run();
  }

  // Brands and products (services).
  const brandIds: number[] = [];
  for (let b = 0; b < nBrands; b++) {
    brandIds.push(
      createBrand(db, {
        name:
          b === 0 ? "Bambu Lab" : `Perf Brand ${String(b).padStart(2, "0")}`,
        defaultEmptySpoolWeightG: 150 + (b % 5) * 25,
      }).id,
    );
  }
  const productIds: number[] = [];
  for (let p = 0; p < nProducts; p++) {
    const [material, line, modifiers] = MATERIALS[p % MATERIALS.length]!;
    const multi = p % 23 === 0;
    const noHex = p % 17 === 0;
    const product = createProduct(db, {
      brandId: brandIds[p % nBrands]!,
      line: line ?? undefined,
      material,
      modifiers,
      colorName: `${COLORS[p % COLORS.length]} ${Math.floor(p / COLORS.length) + 1}`,
      storeHex: noHex || multi ? undefined : hex(),
      colorHexes: multi ? [hex(), hex()] : undefined,
      netWeightG: p % 9 === 0 ? 750 : 1000,
      defaultPriceCents: 1599 + (p % 7) * 200,
    });
    productIds.push(product.id);
    if (p % 6 === 0) setStaple(db, product.id, true, { minSealed: 2 });
  }

  // Printers, AMS units, shelves.
  const p1s = createPrinter(db, { name: "Perf P1S", model: "P1S" });
  const p2s = createPrinter(db, { name: "Perf P2S", model: "P2S" });
  const slotIds = [
    ...addAmsUnit(db, { printerId: p1s.id, kind: "ams" }).slots.map(
      (s) => s.id,
    ),
    ...addAmsUnit(db, { printerId: p2s.id, kind: "ams2_pro" }).slots.map(
      (s) => s.id,
    ),
  ];
  const shelfIds: number[] = [];
  for (let r = 0; r < 4; r++) {
    const rack = createLocation(db, { name: `Rack ${r + 1}`, type: "shelf" });
    shelfIds.push(rack.id);
    for (let s = 0; s < 3; s++)
      shelfIds.push(
        createLocation(db, {
          name: `Shelf ${s + 1}`,
          type: "shelf",
          parentId: rack.id,
        }).id,
      );
    shelfIds.push(
      createLocation(db, {
        name: `Dry box ${r + 1}`,
        type: "dry_box",
        parentId: rack.id,
      }).id,
    );
  }

  let purchaseCount = 0;
  let usageEventCount = 0;
  let printCount = 0;
  const historyStart = now - months * 30 * DAY;

  db.transaction((tx) => {
    // Purchases: one order every ~10 days, each with a handful of spools.
    const purchaseIds: { id: number; at: number }[] = [];
    for (
      let at = historyStart;
      at < now - 3 * DAY;
      at += (7 + Math.floor(rand() * 7)) * DAY
    ) {
      const row = tx
        .insert(purchases)
        .values({
          vendor: pick(["Bambu Lab Store", "Perf Filament Co", "Amazon"]),
          orderNumber: `PERF-${purchaseIds.length + 1}`,
          orderedAt: new Date(at),
          receivedAt: new Date(at + 4 * DAY),
          subtotalCents: 0,
          shippingCents: Math.floor(rand() * 800),
          taxCents: Math.floor(rand() * 600),
          totalCents: 0,
          createdAt: new Date(at),
          updatedAt: new Date(at),
        })
        .returning({ id: purchases.id })
        .get();
      purchaseIds.push({ id: row.id, at });
      purchaseCount++;
    }

    let slotCursor = 0;
    for (let i = 0; i < nSpools; i++) {
      const seq = i + 1;
      const productIdx = Math.floor(rand() * nProducts);
      const productId = productIds[productIdx]!;
      const initial = productIdx % 9 === 0 ? 750 : 1000;
      let r = rand();
      let status: SpoolStatus = "sealed";
      for (const [s, w] of STATUS_MIX) {
        if (r < w) {
          status = s;
          break;
        }
        r -= w;
      }
      if (status === "loaded" && slotCursor >= slotIds.length) status = "open";
      const purchase = purchaseIds.length
        ? purchaseIds[
            Math.min(
              purchaseIds.length - 1,
              Math.floor((i / nSpools) * purchaseIds.length),
            )
          ]!
        : null;
      const createdAt = purchase
        ? purchase.at
        : historyStart + (i / nSpools) * (now - historyStart);
      const opened =
        status === "open" ||
        status === "loaded" ||
        status === "empty" ||
        status === "archived";
      const openedAt = opened
        ? createdAt + (5 + Math.floor(rand() * 40)) * DAY
        : null;
      const emptied = status === "empty" || status === "archived";
      const remaining = emptied
        ? 0
        : opened
          ? Math.round(initial * (0.05 + rand() * 0.9))
          : initial;
      const locationId =
        status === "loaded"
          ? slotIds[slotCursor++]!
          : status === "ordered" || status === "archived"
            ? null
            : pick(shelfIds);
      const spoolRow = tx
        .insert(spools)
        .values({
          seq,
          code: formatSpoolCode(seq),
          productId,
          status,
          purchaseId: status === "ordered" ? null : (purchase?.id ?? null),
          pricePaidCents: 1599 + (productIdx % 7) * 200,
          orderedAt: new Date(createdAt - 4 * DAY),
          receivedAt: status === "ordered" ? null : new Date(createdAt),
          openedAt: openedAt ? new Date(Math.min(openedAt, now - DAY)) : null,
          emptiedAt: emptied
            ? new Date(Math.min((openedAt ?? createdAt) + 30 * DAY, now - DAY))
            : null,
          archivedAt:
            status === "archived"
              ? new Date(
                  Math.min((openedAt ?? createdAt) + 40 * DAY, now - DAY),
                )
              : null,
          initialNetG: initial,
          remainingG: remaining,
          remainingSource: opened
            ? pick(["weigh_in", "estimate", "manual"] as const)
            : "estimate",
          remainingUpdatedAt: opened
            ? new Date(Math.min((openedAt ?? createdAt) + 20 * DAY, now - DAY))
            : null,
          locationId,
          batchNumber:
            i % 4 === 0
              ? `B${(100000 + i * 7).toString(36).toUpperCase()}`
              : null,
          notes: i % 11 === 0 ? "Perf seed note: keep dry" : null,
          createdAt: new Date(createdAt),
          updatedAt: new Date(createdAt),
        })
        .returning({ id: spools.id })
        .get();

      // Usage history: an initial event, then prints over the following weeks.
      tx.insert(usageEvents)
        .values({
          spoolId: spoolRow.id,
          occurredAt: new Date(createdAt),
          kind: "initial",
          remainingG: initial,
          createdAt: new Date(createdAt),
        })
        .run();
      usageEventCount++;
      if (openedAt) {
        const used = initial - remaining;
        const prints = 3 + Math.floor(rand() * 8);
        let left = initial;
        for (let k = 0; k < prints; k++) {
          const at = Math.min(
            openedAt + k * (2 + rand() * 6) * DAY,
            now - 60_000,
          );
          const delta = Math.round(used / prints);
          left = Math.max(0, left - delta);
          const weigh = k === prints - 1 && rand() < 0.3;
          const event = tx
            .insert(usageEvents)
            .values({
              spoolId: spoolRow.id,
              occurredAt: new Date(at),
              kind: weigh ? "weigh_in" : "manual",
              gramsDelta: -delta,
              remainingG: left,
              grossG: weigh ? left + 200 : null,
              note: weigh ? null : `Perf print ${k + 1}`,
              createdAt: new Date(at),
            })
            .returning({ id: usageEvents.id })
            .get();
          usageEventCount++;
          if (!weigh) {
            printCount++;
            const job = tx
              .insert(printerSyncPrintJobs)
              .values({
                serial: PRINT_SERIALS[printCount % 2]!,
                taskId: String(100000 + printCount),
                subtaskName: PRINT_MODELS[printCount % PRINT_MODELS.length]!,
                status: "booked",
                result: printCount % 13 === 0 ? "FAILED" : "FINISH",
                startedAt: at - 2 * 3_600_000,
                endedAt: at,
                lastPercent: 100,
                snapshot: [{ unit: 0, tray: 0, flat: 0, locationId: null, spoolId: spoolRow.id, trayUuid: null, filamentId: null, type: "PLA", color: null, mapped: true }],
              })
              .returning({ id: printerSyncPrintJobs.id })
              .get();
            tx.insert(printerSyncPrintUsage)
              .values({ jobId: job.id, unitIndex: 0, trayIndex: 0, spoolId: spoolRow.id, grams: delta, status: "booked", usageEventId: event.id, createdAt: at })
              .run();
            if (printCount % 10 === 0) {
              tx.insert(printerSyncPrintUsage)
                .values({ jobId: job.id, unitIndex: 0, trayIndex: 1, spoolId: null, grams: 5, status: "unbooked", reason: "No spool was in AMS 1 slot 2 when the print started.", createdAt: at })
                .run();
            }
          }
        }
      }
    }

    // Pictures for a third of the products (ready rows with a file key; the files themselves are
    // not needed for render timing, the thumbnail route answers 404 for them).
    for (let p = 0; opts.pictures !== false && p < nProducts; p += 3) {
      tx.insert(itemPictures)
        .values({
          productId: productIds[p]!,
          source: p % 2 === 0 ? "official" : "own",
          ownKind: p % 2 === 0 ? null : "upload",
          status: "ready",
          fileKey: (p + 1).toString(16).padStart(32, "0"),
          width: 512,
          height: 512,
          pageUrl: p % 2 === 0 ? "https://example.com/perf" : null,
        })
        .run();
    }
  });

  return {
    brandIds,
    productIds,
    spoolCount: nSpools,
    usageEventCount,
    purchaseCount,
  };
}
