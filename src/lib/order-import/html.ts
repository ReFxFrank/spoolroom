/**
 * Pasted order emails: HTML source stripped to readable text. Pure (no I/O), used on the server
 * before the text is sent (and in tests). Plain text passes through with whitespace tidied.
 *
 * Not a sanitizer: the result is only ever sent to Claude as data and never rendered.
 */

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  euro: "€",
  pound: "£",
  yen: "¥",
  times: "×",
  hellip: "…",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
};

/** True when the text looks like HTML source (several tags), not plain text with a stray "<". */
export function looksLikeHtml(text: string): boolean {
  const tags = text.match(/<\/?(?:html|body|div|table|tr|td|p|br|span|a|img|style|head|meta|th|tbody|center|font|b|strong)\b[^>]*>/gi);
  return (tags?.length ?? 0) >= 3;
}

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : " ";
    }
    return ENTITIES[body.toLowerCase()] ?? whole;
  });
}

/** HTML source to text: scripts, styles and comments dropped, block tags become line breaks. */
export function htmlToText(html: string): string {
  const text = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|head|title)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6]|table|section|article|header|footer)\s*>/gi, "\n")
    .replace(/<\/(td|th)\s*>/gi, "\t")
    .replace(/<[^>]+>/g, " ");
  return decodeEntities(text);
}

/** Tidies whitespace: trailing spaces off, runs of blank lines collapsed, tabs/spaces squeezed. */
export function tidyText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t ]+/g, " ")
    .split("\n")
    .map((l) => l.trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Pasted input as the text Claude reads: HTML stripped when it is HTML, whitespace tidied. */
export function orderTextFromPaste(input: string): string {
  return tidyText(looksLikeHtml(input) ? htmlToText(input) : input);
}
