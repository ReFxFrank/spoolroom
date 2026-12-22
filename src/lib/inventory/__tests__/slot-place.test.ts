import { describe, expect, it } from "vitest";
import { slotPlace } from "../queries";

describe("slotPlace", () => {
  it("says a slot in few words", () => {
    expect(slotPlace("P1S · AMS 1 · Slot 2", false)).toBe("P1S, slot 2");
    expect(slotPlace("P1S · AMS 1 · Slot 2", true)).toBe("P1S, AMS 1, slot 2");
    // A printer's name may hold the separator itself.
    expect(slotPlace("Garage · P1S · AMS 2 · Slot 4", false)).toBe("Garage · P1S, slot 4");
  });

  it("keeps the name of a holder without slots", () => {
    expect(slotPlace("P1S · External", false)).toBe("P1S, external");
    expect(slotPlace("X1C · AMS HT 1", true)).toBe("X1C, AMS HT 1");
    expect(slotPlace("External", false)).toBe("External");
  });
});
