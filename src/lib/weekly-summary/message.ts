/**
 * Weekly summary: the message text (pure, client-safe; no DB, no server-only imports).
 *
 * Push (short; phones show a few lines):
 *   title "Your week: 12 prints, 640 g"
 *   "11 finished, 1 failed · Benchy ×4, Hook ×3"
 *   "$8.40 of filament · $54.00 spent on orders"
 *   "Low: PLA Basic Jade White, Textured PEI + 1 more"
 *   "Runs out first: PETG Black, about 9 days left"
 *   "Upkeep: Clean the wiper (P1S) overdue + 1 more"
 * Discord: the same, a little longer (one line per item, up to DISCORD_MAX_ITEMS per part).
 * A week with nothing in it (no prints, no use, no spend, nothing low, running out or due) is
 * "quiet": the scheduled summary sends nothing (the test button still shows it).
 * Tapping opens Home (low stock, staples, printer upkeep and the link to Stats are all there).
 */
import { formatGrams, formatMoney } from "@/lib/format";
import { daysLeftText } from "@/lib/forecast/logic";

export interface WeeklyMoney {
  currency: string;
  cents: number;
}

export interface WeeklySummaryInput {
  /** The 7 days covered: [from, to). */
  from: number;
  to: number;
  prints: {
    /** Prints started in the week (printer sync). */
    total: number;
    finished: number;
    failed: number;
    printing: number;
    /** Most printed models, most first. */
    topModels: readonly { name: string; englishName: string | null; count: number }[];
  };
  /** Grams used in the week (Stats' counting rule: every printer, weigh-ins too). */
  usedG: number;
  /** What those grams cost, per currency, rounded once (app currency first). */
  filamentCost: readonly WeeklyMoney[];
  /** Grams of that use without a known price. */
  unpricedG: number;
  /** Spent on purchases in the week (Stats' spend rule), per currency. */
  spent: readonly WeeklyMoney[];
  /** Staples, any-brand staples and hotend / plate specs below their rule, with why. */
  low: readonly { label: string; detail: string }[];
  /** What runs out soonest at the recent pace (not already low). */
  runningOut: readonly { label: string; daysLeft: number }[];
  /** Maintenance due soon or overdue. */
  maintenance: readonly { title: string; target: string; state: "overdue" | "due_soon"; hours: number }[];
}

export interface WeeklySummaryNotice {
  title: string;
  /** The push body (short). */
  body: string;
  /** The Discord text after the title (longer). */
  discordBody: string;
  href: string;
  tag: string;
  /** Nothing happened and nothing needs doing. */
  quiet: boolean;
}

export const WEEKLY_HREF = "/";
export const WEEKLY_TAG = "weekly-summary";
/** Items named per part in the push before "+ N more". */
export const PUSH_MAX_ITEMS = 2;
/** Items listed per part on Discord before "+ N more". */
export const DISCORD_MAX_ITEMS = 8;
const LINE_MAX = 110;
const PUSH_BODY_MAX = 480;
/** discordMessage() cuts at 1900 with the title and link; stay well under. */
const DISCORD_BODY_MAX = 1600;

function clip(text: string, max = LINE_MAX): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function money(list: readonly WeeklyMoney[]): string {
  return list.map((m) => formatMoney(m.cents, m.currency)).join(" + ");
}

/** "Benchy, Hook + 2 more" with at most `max` names. */
function names(items: readonly string[], max: number): string {
  const shown = items.slice(0, max).join(", ");
  return items.length > max ? `${shown} + ${items.length - max} more` : shown;
}

function modelName(m: { name: string; englishName: string | null }): string {
  return m.englishName ? `${m.name} · ${m.englishName}` : m.name;
}

/** "Benchy ×4", or just "Hook" for one print. */
function modelCount(m: { name: string; englishName: string | null; count: number }): string {
  return m.count > 1 ? `${modelName(m)} ×${m.count}` : modelName(m);
}

function hoursText(h: number): string {
  const n = Math.max(0, Math.round(h));
  return `${n} h`;
}

function upkeepText(m: WeeklySummaryInput["maintenance"][number]): string {
  return m.state === "overdue" ? `${m.title} (${m.target}): overdue by ${hoursText(m.hours)}` : `${m.title} (${m.target}): due in ${hoursText(m.hours)}`;
}

function dateText(ms: number): string {
  return new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function isQuietWeek(w: WeeklySummaryInput): boolean {
  return w.prints.total === 0 && !(w.usedG >= 1) && w.spent.length === 0 && w.low.length === 0 && w.runningOut.length === 0 && w.maintenance.length === 0;
}

/** "Your week: 12 prints, 640 g", "Your week: 1 print", "Your week: 640 g used", "Your week in SPOOLROOM". */
export function weeklyTitle(w: WeeklySummaryInput): string {
  const parts: string[] = [];
  if (w.prints.total > 0) parts.push(plural(w.prints.total, "print"));
  if (w.usedG >= 1) parts.push(parts.length ? formatGrams(Math.round(w.usedG)) : `${formatGrams(Math.round(w.usedG))} used`);
  return parts.length ? `Your week: ${parts.join(", ")}` : "Your week in SPOOLROOM";
}

/** "11 finished, 1 failed, 1 printing". */
function outcomesText(p: WeeklySummaryInput["prints"]): string {
  const parts: string[] = [];
  if (p.finished > 0) parts.push(`${p.finished} finished`);
  if (p.failed > 0) parts.push(`${p.failed} failed`);
  if (p.printing > 0) parts.push(`${p.printing} printing`);
  const other = p.total - p.finished - p.failed - p.printing;
  if (other > 0) parts.push(`${other} end not seen`);
  return parts.join(", ");
}

/** "$8.40 of filament (120 g without a price)". */
function filamentText(w: WeeklySummaryInput): string | null {
  if (!(w.usedG >= 1)) return null;
  if (w.filamentCost.length === 0) return w.unpricedG > 0 ? "filament without a price" : null;
  const base = `${money(w.filamentCost)} of filament`;
  return w.unpricedG >= 1 ? `${base} (${formatGrams(Math.round(w.unpricedG))} without a price)` : base;
}

export function buildWeeklySummary(w: WeeklySummaryInput): WeeklySummaryNotice {
  const title = clip(weeklyTitle(w), 120);
  const quiet = isQuietWeek(w);

  // --- Push: one short line per part.
  const push: string[] = [];
  if (w.prints.total > 0) {
    const top = w.prints.topModels.map(modelCount);
    push.push(clip([outcomesText(w.prints), top.length ? names(top, PUSH_MAX_ITEMS) : ""].filter(Boolean).join(" · ")));
  }
  const moneyParts = [filamentText(w), w.spent.length ? `${money(w.spent)} spent on orders` : null].filter((x): x is string => Boolean(x));
  if (moneyParts.length) push.push(clip(moneyParts.join(" · ")));
  if (w.low.length) push.push(clip(`Low: ${names(w.low.map((l) => l.label), PUSH_MAX_ITEMS)}`));
  if (w.runningOut.length) push.push(clip(`Runs out first: ${w.runningOut[0].label}, ${daysLeftText(w.runningOut[0].daysLeft)}`));
  if (w.maintenance.length) {
    const first = w.maintenance[0];
    const more = w.maintenance.length > 1 ? ` + ${w.maintenance.length - 1} more` : "";
    push.push(clip(`Upkeep: ${first.title} (${first.target}) ${first.state === "overdue" ? "overdue" : "due soon"}${more}`));
  }
  if (quiet) push.push("A quiet week: nothing printed, nothing low, nothing due.");
  let body = push.join("\n");
  if (body.length > PUSH_BODY_MAX) body = `${body.slice(0, PUSH_BODY_MAX - 1).trimEnd()}…`;

  // --- Discord: a few short parts, one line per item.
  const d: string[] = [`${dateText(w.from)} to ${dateText(w.to)}`];
  const list = (heading: string, items: readonly string[]) => {
    if (!items.length) return;
    d.push("", heading);
    for (const item of items.slice(0, DISCORD_MAX_ITEMS)) d.push(`- ${clip(item)}`);
    if (items.length > DISCORD_MAX_ITEMS) d.push(`- + ${items.length - DISCORD_MAX_ITEMS} more`);
  };
  if (w.prints.total > 0) {
    d.push("", `Prints: ${outcomesText(w.prints)}`);
    for (const m of w.prints.topModels.slice(0, 3)) d.push(`- ${clip(modelCount(m))}`);
  }
  if (w.usedG >= 1) {
    const f = filamentText(w);
    d.push("", `Filament used: ${formatGrams(Math.round(w.usedG))}${f ? `, ${f}` : ""}`);
  }
  if (w.spent.length) d.push("", `Spent on orders: ${money(w.spent)}`);
  list("Low stock:", w.low.map((l) => (l.detail ? `${l.label}: ${l.detail}` : l.label)));
  list("Runs out soonest:", w.runningOut.map((r) => `${r.label}: ${daysLeftText(r.daysLeft)}`));
  list("Maintenance:", w.maintenance.map(upkeepText));
  if (quiet) d.push("", "A quiet week: nothing printed, nothing low, nothing due.");
  let discordBody = d.join("\n");
  if (discordBody.length > DISCORD_BODY_MAX) discordBody = `${discordBody.slice(0, DISCORD_BODY_MAX - 1).trimEnd()}…`;

  return { title, body, discordBody, href: WEEKLY_HREF, tag: WEEKLY_TAG, quiet };
}
