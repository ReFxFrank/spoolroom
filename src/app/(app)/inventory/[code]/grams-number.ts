import { formatGrams } from "@/lib/format";

/** "412" of "412 g", for the big figure: its unit stands smaller beside it. */
export function gramsNumber(g: number): string {
  return formatGrams(g).replace(/ g$/, "");
}

/** The big figure's size by its length, so "1,000" fits a phone and 200 % text. */
export function figureSize(text: string): string {
  if (text.length <= 3) return "min(6.5rem, 27vw)";
  if (text.length <= 5) return "min(5.25rem, 21vw)";
  return "min(4rem, 16vw)";
}
