import { describe, expect, it } from "vitest";
import { cleanEnglishTitle, englishFor, MAX_ENGLISH_LENGTH, MAX_NAME_LENGTH, needsTranslation, normalizeName } from "../detect";

describe("needsTranslation", () => {
  it.each([
    "厨房手机支架", // Chinese
    "龙猫 摆件",
    "ベンチー", // katakana
    "ひらがな",
    "한글 이름", // Hangul
    "Кухонная подставка", // Cyrillic
    "حامل هاتف", // Arabic
    "מעמד", // Hebrew
    "ขาตั้งโทรศัพท์", // Thai
    "Σχάρα", // Greek
    "Phone stand 手机架 v2", // mixed: one non-Latin letter is enough
  ])("%s -> yes", (n) => expect(needsTranslation(n)).toBe(true));

  it.each([
    "Benchy",
    "Rear Dry Pod AMS 2 PRO ",
    "Halter", // German-looking Latin: never guessed
    "Support téléphone cuisine", // French, accents are Latin
    "Żółć ąę", // Polish
    "Đồ đựng điện thoại", // Vietnamese (Latin with marks)
    "Cable clip v2_plate_1 (3).3mf",
    "M3 × 20mm — 50% ✓ 🙂",
    "12345",
    "",
    "   ",
  ])("%j -> no", (n) => expect(needsTranslation(n)).toBe(false));

  it("null and undefined are no", () => {
    expect(needsTranslation(null)).toBe(false);
    expect(needsTranslation(undefined)).toBe(false);
  });
});

describe("normalizeName", () => {
  it("collapses whitespace, trims and cuts to the limit", () => {
    expect(normalizeName("  龙猫   摆件\n")).toBe("龙猫 摆件");
    expect(normalizeName("字".repeat(MAX_NAME_LENGTH + 50))).toHaveLength(MAX_NAME_LENGTH);
    expect(normalizeName(null)).toBe("");
  });
});

describe("englishFor", () => {
  const map = new Map([["龙猫 摆件", "Totoro Figurine"], ["Привет", "привет"]]);
  it("returns the title for a translated name, whatever the spacing", () => {
    expect(englishFor(map, "龙猫 摆件")).toBe("Totoro Figurine");
    expect(englishFor(map, " 龙猫  摆件 ")).toBe("Totoro Figurine");
  });
  it("is null for untranslated names, Latin names and no name", () => {
    expect(englishFor(map, "厨房手机支架")).toBeNull();
    expect(englishFor(new Map([["Benchy", "Benchy"]]), "Benchy")).toBeNull();
    expect(englishFor(map, null)).toBeNull();
  });
  it("hides a translation that only repeats the name", () => {
    expect(englishFor(new Map([["Привет", "Привет"]]), "Привет")).toBeNull();
  });
});

describe("cleanEnglishTitle", () => {
  it("strips quotes and whitespace, keeps one line", () => {
    expect(cleanEnglishTitle('  "Kitchen Phone Stand"\n')).toBe("Kitchen Phone Stand");
    expect(cleanEnglishTitle("“Totoro\nFigurine”")).toBe("Totoro Figurine");
  });
  it("cuts long answers at a word boundary within the limit", () => {
    const out = cleanEnglishTitle("word ".repeat(40))!;
    expect(out.length).toBeLessThanOrEqual(MAX_ENGLISH_LENGTH);
    expect(out.endsWith("word")).toBe(true);
  });
  it("is null for nothing", () => {
    expect(cleanEnglishTitle("  ")).toBeNull();
    expect(cleanEnglishTitle('""')).toBeNull();
    expect(cleanEnglishTitle(null)).toBeNull();
  });
});
