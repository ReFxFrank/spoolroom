// What the Shopping screen shows (server-only): brings the list and alerts up to date first (a
// safety net in case a write path missed the hook; cheap, idempotent, never throws), then reads.
import "server-only";
import { accessoryDrawing } from "@/components/pictures/specs";
import { accessoryStock } from "@/lib/accessories/service";
import { accessoryVisuals } from "@/lib/accessories/visuals";
import { currentNeeds } from "@/lib/alerts/evaluate";
import { afterStockChange } from "@/lib/alerts/hooks";
import type { AlertView } from "@/lib/alerts/logic";
import { listOpenAlerts } from "@/lib/alerts/service";
import type { DbLike } from "@/lib/inventory/db";
import { listLowStapleGroups } from "@/lib/inventory/staple-groups";
import { listLowStock } from "@/lib/inventory/summary";
import { storePrices } from "@/lib/sale-watch/service";
import type { ShoppingListItem } from "./logic";
import { listShopping } from "./service";

/** `reader`: whose alert read state to show (null = the owner, else household_members.id). */
export function loadShoppingScreen(
  db: DbLike,
  reader: number | null,
  now: number = Date.now(),
): { items: ShoppingListItem[]; alerts: AlertView[] } {
  afterStockChange({ db, now });
  const groups = listLowStapleGroups(db, now);
  const needs = currentNeeds(db, now, listLowStock(db, now), groups);
  const details = new Map(needs.map((n) => [n.subjectKey, n.detail]));
  const suggestions = new Map(needs.flatMap((n) => (n.suggestion ? [[n.subjectKey, n.suggestion] as const] : [])));
  const items = listShopping(db, details, suggestions);

  const groupGrams = new Map(groups.map((g) => [g.groupId, g.remainingG]));
  const prices = storePrices(db, now);
  const parts = partPictures(db, items, now);
  return {
    items: items.map((item) => {
      const inGroup = item.suggestion ? groupGrams.get(item.suggestion.groupId) : undefined;
      const price = item.productId !== null ? prices.get(item.productId) : undefined;
      return {
        ...item,
        // An any-brand staple is as full as everything that fits it.
        thumb: item.thumb && inGroup !== undefined ? { ...item.thumb, remainingG: inGroup } : item.thumb,
        part: item.accessorySpecKey ? (parts.get(item.accessorySpecKey) ?? null) : null,
        // The price belongs to the product's own page, not to another link typed for this item.
        price: price && price.pageUrl === item.storeUrl ? { cents: price.cents, currency: price.currency, wasCents: price.wasCents } : null,
      };
    }),
    alerts: listOpenAlerts(db, reader),
  };
}

/** Hotends and plates on the list: a picture of one of that kind, else the drawing. */
function partPictures(db: DbLike, items: readonly ShoppingListItem[], now: number): Map<string, NonNullable<ShoppingListItem["part"]>> {
  const wanted = new Set(items.flatMap((i) => (i.accessorySpecKey ? [i.accessorySpecKey] : [])));
  if (wanted.size === 0) return new Map();
  const kinds = accessoryStock(db, now)
    .filter((g) => wanted.has(g.specKey))
    .map((g) => ({ g, one: g.inStock[0] ?? g.installed[0] ?? null }));
  const visuals = accessoryVisuals(db, kinds.map((k) => k.one));
  return new Map(
    kinds.map(({ g, one }) => {
      const catalog = one?.catalogRef ? (visuals.catalog.get(one.catalogRef) ?? null) : null;
      return [g.specKey, { picture: (one && visuals.pictures.get(one.id)) ?? null, drawing: accessoryDrawing(g.spec, catalog) }];
    }),
  );
}
