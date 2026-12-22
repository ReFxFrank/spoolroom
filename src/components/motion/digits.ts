/**
 * Widths of Mona Sans' digits in em (measured at 1000px), so a rolling digit can sit in a cell that
 * is exactly as wide as the digit it shows: 1 is a third narrower than 0, and a fixed cell would
 * leave holes around it. The cell glides to its new width while the digit rolls.
 */

/** The big number: weight 600, 116 % wide. */
const WIDE = [0.714, 0.396, 0.607, 0.642, 0.688, 0.652, 0.674, 0.6, 0.655, 0.674] as const;
/** Normal width, weight 600 to 640. */
const NORMAL = [0.617, 0.405, 0.569, 0.587, 0.638, 0.599, 0.624, 0.575, 0.603, 0.624] as const;

export type DigitCell = { key: string; char: string; digit: number | null };

/**
 * One cell per character. Keys count from the right, so when 98 becomes 104 the ones stay the ones
 * and roll, and the new hundred is the one that appears.
 */
export function digitCells(text: string): DigitCell[] {
  const chars = [...text];
  return chars.map((char, i) => {
    const place = chars.length - i;
    const digit = char >= "0" && char <= "9" ? Number(char) : null;
    return { key: digit === null ? `${place}${char}` : `${place}`, char, digit };
  });
}

/** Width of a digit's cell in em. `tracking` is the letter-spacing in em (the big number's is -0.045). */
export function digitWidth(digit: number, wide: boolean, tracking = 0): number {
  return Math.round(((wide ? WIDE : NORMAL)[digit] + tracking) * 1000) / 1000;
}
