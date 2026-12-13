// Shared order import test data (not a test file). Fictional orders over the fictional catalog
// fixtures (src/lib/catalog/__tests__/catalog-fixtures.ts). No test ever calls the real API.
import fs from "node:fs";
import path from "node:path";
import type { BetaMessage } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { OrderLineOutput, OrderOutput } from "../prompt";

export function line(over: Partial<OrderLineOutput> = {}): OrderLineOutput {
  return {
    title: "PLA Basic - Test Teal (99101) / 1 kg / Filament with spool",
    isFilament: true,
    brand: "Bambu Lab",
    line: "PLA Basic",
    material: "PLA",
    colorName: "Test Teal",
    colorCode: "99101",
    variant: "spool",
    netWeightG: 1000,
    diameterMm: null,
    quantity: 2,
    unitPrice: 19.99,
    lineTotal: 39.98,
    confidence: 0.95,
    ...over,
  };
}

/** A Bambu store order: two Teal spools, one Teal refill, an unknown color, a build plate. */
export function bambuOrder(over: Partial<OrderOutput> = {}): OrderOutput {
  return {
    isOrderConfirmation: true,
    vendor: "Bambu Lab US Store",
    orderNumber: "#US-TEST-1001",
    orderDate: "2026-12-03",
    currency: "USD",
    lines: [
      line(),
      line({ title: "PLA Basic - Test Teal (99101) / Refill", variant: "refill", quantity: 1, unitPrice: 15.99, lineTotal: 15.99 }),
      line({ title: "PLA Matte - Test Fog (99909)", line: "PLA Matte", colorName: "Test Fog", colorCode: "99909", quantity: 1, unitPrice: 19.99, lineTotal: 19.99 }),
      line({
        title: "Textured PEI Plate",
        isFilament: false,
        line: null,
        material: null,
        colorName: null,
        colorCode: null,
        variant: null,
        netWeightG: null,
        quantity: 1,
        unitPrice: 39.99,
        lineTotal: 39.99,
      }),
    ],
    subtotal: 115.95,
    shipping: 5.99,
    tax: 9.57,
    discount: null,
    total: 131.51,
    confidence: 0.95,
    ...over,
  };
}

/** A third-party shop order (Testbrand Lime from the OFD fixture). */
export function testbrandOrder(): OrderOutput {
  return bambuOrder({
    vendor: "Testbrand Shop",
    orderNumber: "TB-77",
    lines: [
      line({
        title: "Testline PLA 750 g - Lime Testcolor",
        brand: "Testbrand",
        line: "Testline PLA",
        colorName: "Lime Testcolor",
        colorCode: null,
        variant: null,
        netWeightG: 750,
        quantity: 3,
        unitPrice: 21.5,
        lineTotal: 64.5,
      }),
    ],
    subtotal: 64.5,
    shipping: 0,
    tax: 0,
    total: 64.5,
  });
}

export function orderMessage(output: OrderOutput | null, over: { stop_reason?: string; text?: string | null; model?: string; usage?: Record<string, unknown> } = {}): BetaMessage {
  const text = over.text !== undefined ? over.text : output ? JSON.stringify(output) : null;
  return {
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: over.model ?? "claude-opus-5-5",
    content: text === null ? [] : [{ type: "text", text, citations: null }],
    stop_reason: over.stop_reason ?? "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 5000, output_tokens: 1200, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, ...over.usage },
  } as unknown as BetaMessage;
}

/** The committed e2e fixtures (fictional), read as the e2e fake reads them. */
export const E2E_ORDER_FIXTURES = path.join(process.cwd(), "e2e", "fixtures", "order-import");

export function e2eFixture(name: string): { output: OrderOutput } {
  return JSON.parse(fs.readFileSync(path.join(E2E_ORDER_FIXTURES, name), "utf8")) as { output: OrderOutput };
}

/** A tiny one-page PDF (uncompressed page objects). */
export function pdfBytes(pages = 1): Uint8Array {
  const kids = Array.from({ length: pages }, (_, i) => `${i + 3} 0 R`).join(" ");
  const pageObjs = Array.from({ length: pages }, (_, i) => `${i + 3} 0 obj << /Type /Page /Parent 2 0 R >> endobj`).join("\n");
  const s = `%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [${kids}] /Count ${pages} >> endobj\n${pageObjs}\ntrailer << /Root 1 0 R >>\n%%EOF\n`;
  return new Uint8Array(Buffer.from(s, "latin1"));
}
