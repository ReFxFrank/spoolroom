"use server";

import { z } from "zod";
import { getDb } from "@/db/client";
import { actionFail, type ActionState } from "@/components/forms/action-state";
import { actorMemberId } from "@/lib/auth/actor";
import { requireSession } from "@/lib/auth/session";
import { isInventoryError } from "@/lib/inventory/errors";
import { saveReceivingSession, type ReceivingSessionInput } from "@/lib/receiving/session";
import { productPictures } from "@/lib/pictures/service";
import { resolveScan } from "@/lib/scan/resolve";
import { failureState, refreshInventoryViews } from "../inventory/_lib/action-helpers";
import { buildSummary, orderedSpoolsOf, productInfo, scanAppOrigin, toLineProduct, toOrderedRefs } from "./data";
import { catalogCandidateViews } from "../scan/_lib/views";
import type { CatalogHit, KnownHit, ProductInfo, ReceiveSummary, UnknownHit } from "./receive-logic";

/*
 * Receiving screen ("Receive a delivery"). The scanned list lives on the client (sessionStorage)
 * until Save, so resolving a read and looking up a hand-picked product are called directly (like
 * the counting screen's actions) and return plain results; the save is a (prevState, formData)
 * action that maps InventoryError onto ActionState, with item errors keyed "items.N.field".
 */

export type ReceiveScanResult =
  | { kind: "known"; hit: KnownHit }
  | { kind: "catalog"; hit: CatalogHit }
  | { kind: "unknown"; hit: UnknownHit }
  | { kind: "ignored"; reason: "spool" | "url" | "text"; message: string }
  | { kind: "error"; message: string };

export type ProductInfoResult = { ok: true; info: ProductInfo } | { ok: false; message: string };

export type ReceiveSaveState = ActionState & { summary?: ReceiveSummary };

const scanSchema = z.object({
  raw: z.string().max(600),
  format: z.string().max(40).nullable().optional(),
  source: z.enum(["camera", "manual", "wedge"]).optional(),
});

/**
 * One read from the camera, a wedge scanner or typed in: known product, a catalog GTIN match
 * (materialized when the delivery is saved), unknown code, or ignored.
 */
export async function resolveReceivingScan(input: unknown): Promise<ReceiveScanResult> {
  await requireSession();
  const parsed = scanSchema.safeParse(input);
  if (!parsed.success) return { kind: "error", message: "That code couldn't be read. Try again." };
  const { raw } = parsed.data;
  // Typed and wedge codes carry the scanner's "Unknown" format; the resolver treats null the same.
  const format = parsed.data.format && parsed.data.format !== "Unknown" ? parsed.data.format : null;
  const db = getDb();
  try {
    const r = resolveScan(db, raw, format, {
      appOrigin: scanAppOrigin(),
      // A USB scanner most likely read a vendor barcode: only "S-0042" counts as a spool code.
      strictSpoolCodes: parsed.data.source === "wedge",
    });
    switch (r.kind) {
      case "spool":
      case "spool_not_found":
        return { kind: "ignored", reason: "spool", message: `Skipped spool label ${r.code}` };
      case "not_a_product":
        return {
          kind: "ignored",
          reason: r.type,
          message: r.type === "url" ? "Skipped a web link" : "Skipped: not a product barcode",
        };
      case "known":
        return {
          kind: "known",
          hit: {
            barcode: { raw, format, code: r.code, display: r.display },
            product: toLineProduct(r.product, r.product.archived, {
              picture: productPictures(db, [r.product.id]).get(r.product.id),
              format: r.product.format,
            }),
            pricePaidCents: r.defaults.pricePaidCents,
            orderedSpools: toOrderedRefs(db, r.orderedSpools),
            needsConfirmation: r.needsConfirmation,
          },
        };
      case "catalog": {
        const candidates = catalogCandidateViews(db, r.candidates);
        // Spools on order of the product each color + packaging already is (receive like a product line).
        const ownedOrdered = candidates.flatMap((c) =>
          (["spool", "refill"] as const).flatMap((f) => {
            const owned = c.owned?.[f];
            return owned && !owned.archived && owned.orderedSpools.length
              ? [{ catalogItemId: c.catalogItemId, format: f, orderedSpools: orderedSpoolsOf(db, owned.productId) }]
              : [];
          }),
        );
        return {
          kind: "catalog",
          hit: {
            barcode: { raw, format, code: r.code, display: r.display },
            candidates,
            ...(ownedOrdered.length ? { ownedOrdered } : {}),
          },
        };
      }
      case "unknown":
        return {
          kind: "unknown",
          hit: {
            barcode: {
              raw,
              format,
              code: r.code,
              display: r.display,
              ...(r.invalidCheckDigit ? { invalidCheckDigit: true } : {}),
            },
            brandGuess: r.brandGuess?.name ?? null,
            suggestions: (() => {
              const pics = productPictures(db, r.suggestions.map((s) => s.id));
              return r.suggestions.map((s) => toLineProduct(s, false, { picture: pics.get(s.id) }));
            })(),
          },
        };
    }
  } catch (e) {
    if (isInventoryError(e)) return { kind: "error", message: e.message };
    throw e;
  }
}

/** Price prefill and ordered spools for a product picked by hand (manual add or an unknown code). */
export async function receivingProductInfo(productId: unknown): Promise<ProductInfoResult> {
  await requireSession();
  const id = typeof productId === "number" ? productId : Number(productId);
  if (!Number.isSafeInteger(id) || id <= 0) return { ok: false, message: "Pick a product." };
  const info = productInfo(getDb(), id);
  return info ? { ok: true, info } : { ok: false, message: "That product doesn't exist anymore." };
}

/** Large enough for 200 lines with long batch numbers and codes; anything bigger isn't from the screen. */
const MAX_SESSION_JSON = 1_000_000;

/** Saves the whole delivery at once (formData "session": the JSON from buildSaveInput). */
export async function saveReceiving(_prev: ReceiveSaveState, formData: FormData): Promise<ReceiveSaveState> {
  const session = await requireSession();
  const raw = formData.get("session");
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_SESSION_JSON) {
    return actionFail("The list couldn't be read. Try again.");
  }
  let input: unknown;
  try {
    input = JSON.parse(raw);
  } catch {
    return actionFail("The list couldn't be read. Try again.");
  }
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return actionFail("The list couldn't be read. Try again.");
  }
  const db = getDb();
  try {
    // Re-validated in full by the service (zod); the cast only names the shape.
    const result = saveReceivingSession(db, input as ReceivingSessionInput, new Date(), actorMemberId(session.actor));
    const summary = buildSummary(db, result);
    // Manual shopping items for these products are done (automatic ones close once restocked).
    refreshInventoryViews({ receivedProductIds: result.items.map((i) => i.productId) });
    const n = result.counts.spools;
    return { ok: true, message: `Saved ${n} ${n === 1 ? "spool" : "spools"}`, summary };
  } catch (e) {
    // No form values echoed: the payload is the whole list, and the client still has it.
    return failureState(e);
  }
}
