import { describe, expect, it } from "vitest";
import { filamentType, filamentTypeKey } from "./filament-type";

describe("filamentType", () => {
  it("splits variant lines from the plain material", () => {
    expect(filamentType("PLA", "PLA Matte")).toBe("PLA Matte");
    expect(filamentType("PLA", "PLA Silk+")).toBe("PLA Silk+");
    expect(filamentType("PETG", "PETG HF")).toBe("PETG HF");
    expect(filamentType("PETG", "PETG Matte")).toBe("PETG Matte");
    expect(filamentType("PLA", "PLA+")).toBe("PLA+");
    expect(filamentType("PLA", "PLA-CF")).toBe("PLA-CF");
  });

  it("keeps the plain material for Basic, no line, or a line that doesn't name the material", () => {
    expect(filamentType("PLA", "PLA Basic")).toBe("PLA");
    expect(filamentType("PLA", null)).toBe("PLA");
    expect(filamentType("PLA", "")).toBe("PLA");
    expect(filamentType("PLA", "Overture Easy")).toBe("PLA");
    expect(filamentType("PA", "PAHT-CF")).toBe("PA");
  });

  it("groups a hand-entered 'PLA MATTE' material with the catalog's PLA + PLA Matte", () => {
    expect(filamentType("PLA MATTE", "PLA Matte")).toBe("PLA Matte");
    expect(filamentType("PLA Matte", "PLA Matte")).toBe("PLA Matte");
    expect(filamentType("PLA MATTE", null)).toBe("PLA MATTE");
    expect(filamentTypeKey(filamentType("PLA MATTE", null))).toBe(filamentTypeKey(filamentType("PLA", "PLA Matte")));
  });
});
