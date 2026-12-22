/**
 * "Needs you" on Home (pure, client-safe): everything that waits for a person as one list, one line
 * and one action each, the most urgent first. Data in, rows out: a print that may stop comes before
 * a question, a question before the shopping, the shopping before the upkeep.
 */
import { formatHours } from "@/lib/accessories/hours-math";
import { openTooLongText, type OpenTooLong } from "@/lib/drying/logic";
import { capitalize, daysLeftText } from "@/lib/forecast/logic";
import { formatGrams } from "@/lib/format";
import type { PrinterCardView } from "@/lib/printer-sync/view";
import { slotHref } from "./print";

export interface Need {
  key: string;
  title: string;
  sub: string | null;
  /** Something is about to go wrong. */
  hot?: boolean;
  action: { label: string; href: string; testId?: string };
  testId?: string;
}

export interface LowStaple {
  label: string;
  /** What to buy: the product, or an any-brand rule's suggestion (null when none matches). */
  productId: number | null;
  sealed: number;
  remainingG: number;
  ordered: number;
  daysLeft: number | null;
  onSale: boolean;
}

export interface NeedsInput {
  printers: readonly PrinterCardView[];
  /** Open questions about printers and slots. */
  questions: number;
  /** Spools whose grams don't agree with the AMS. */
  drift: number;
  nozzles: readonly { printerId: number; printerName: string; reported: string; installedTitle: string | null }[];
  lowStaples: readonly LowStaple[];
  upkeep: readonly { id: number; title: string; targetName: string; usedHours: number; intervalHours: number; state: "ok" | "due_soon" | "overdue" }[];
  reorder: readonly { specKey: string; title: string; inStock: readonly unknown[]; minInStock: number | null }[];
  /** Drying sessions past their planned time. */
  dried: readonly { key: string; spools: readonly { code: string; colorName: string }[] }[];
  toDry: readonly { spool: { code: string; colorName: string }; flag: Pick<OpenTooLong, "days" | "from"> }[];
}

/** "a", "a and b", "a, b and 3 more". */
export function listed(names: readonly string[], most = 2): string {
  if (names.length > most) return `${names.slice(0, most).join(", ")} and ${names.length - most} more`;
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : (names[0] ?? "");
}

/** "AMS 1 slot 2" in the middle of a sentence: "slot 2" where the printer has one unit. */
function slotWords(p: PrinterCardView, key: string, label: string): string {
  const unit = p.units.find((u) => u.slots.some((s) => s.key === key));
  const slot = unit?.slots.find((s) => s.key === key);
  const single = p.units.filter((u) => u.slots.length > 1).length === 1;
  return unit && slot && unit.slots.length > 1 && single ? slot.shortLabel.toLowerCase() : label;
}

function runouts(printers: readonly PrinterCardView[]): Need[] {
  return printers.flatMap((p) =>
    (p.print?.runoutWarnings ?? []).map((w): Need => {
      const slot = p.units.flatMap((u) => u.slots).find((s) => s.key === w.slotKey);
      const grams = `Needs about ${formatGrams(w.neededG)}, about ${formatGrams(w.leftG)} left`;
      return {
        key: `runout:${p.serial}:${w.slotKey}`,
        title: w.text,
        sub: [`${p.name}, ${slotWords(p, w.slotKey, w.slotLabel)}`, grams, w.backup && `${w.backup.code} may take over`].filter(Boolean).join(". "),
        hot: true,
        action: { label: "Swap", href: slotHref(slot?.locationId) },
      };
    }),
  );
}

function drifting(input: NeedsInput): Need[] {
  if (input.drift === 0) return [];
  const slots = input.printers.flatMap((p) => p.units.flatMap((u) => u.slots)).filter((s) => s.spool && s.drift?.drifting);
  const one = input.drift === 1 ? slots[0] : undefined;
  if (one?.spool && one.drift) {
    return [
      {
        key: "drift",
        title: `${one.spool.code} doesn't match the AMS`,
        sub: `${one.spool.colorName}, ${formatGrams(one.spool.remainingG)} here, ${formatGrams(one.drift.amsG)} in the AMS`,
        action: { label: "Check", href: slotHref(one.locationId) },
      },
    ];
  }
  return [
    {
      key: "drift",
      title: input.drift === 1 ? "1 spool doesn't match the AMS" : `${input.drift} spools don't match the AMS`,
      sub: slots.length > 0 ? listed(slots.map((s) => s.spool!.code)) : null,
      action: { label: "Check", href: "/printers" },
    },
  ];
}

const MOST_IN_A_LINK = 100;

function staples(low: readonly LowStaple[]): Need[] {
  if (low.length === 0) return [];
  const ids = [...new Set(low.map((s) => s.productId).filter((id): id is number => id !== null))].slice(0, MOST_IN_A_LINK);
  const [one] = low;
  const about = (s: LowStaple) =>
    [
      `${s.sealed} sealed, ${formatGrams(Math.floor(s.remainingG))} on hand`,
      s.daysLeft === null ? null : capitalize(daysLeftText(s.daysLeft)),
      s.ordered > 0 ? `${s.ordered} on order` : null,
      s.onSale ? "On sale" : null,
    ]
      .filter(Boolean)
      .join(". ");
  return [
    {
      key: "staples",
      title: low.length === 1 ? `${one.label} is low` : `${low.length} staples are low`,
      sub: low.length === 1 ? about(one) : listed(low.map((s) => s.label)),
      action: { label: "Reorder", href: `/reorder?product=${ids.join(",")}`, testId: "home-reorder" },
    },
  ];
}

function upkeep(tasks: NeedsInput["upkeep"]): Need[] {
  const due = [...tasks].filter((t) => t.state !== "ok").sort((a, b) => Number(b.state === "overdue") - Number(a.state === "overdue"));
  return due.map((t) => ({
    key: `upkeep:${t.id}`,
    title: t.title,
    sub: `${t.state === "overdue" ? "Overdue" : "Due soon"}. ${t.targetName}, ${formatHours(t.usedHours)} of ${formatHours(t.intervalHours)}`,
    hot: t.state === "overdue",
    action: { label: "Open", href: "/maintenance" },
    testId: "home-upkeep",
  }));
}

function toDry(list: NeedsInput["toDry"]): Need[] {
  if (list.length === 0) return [];
  const [one] = list;
  return [
    {
      key: "dry",
      title: list.length === 1 ? `Dry ${one.spool.code} ${one.spool.colorName}` : `${list.length} open spools need drying`,
      sub: list.length === 1 ? openTooLongText(one.flag) : listed(list.map((x) => x.spool.colorName)),
      action: { label: "Dry", href: "/drying" },
      testId: "home-needs-drying",
    },
  ];
}

export function homeNeeds(input: NeedsInput): Need[] {
  return [
    ...runouts(input.printers),
    ...(input.questions > 0
      ? [{ key: "questions", title: `${input.questions} ${input.questions === 1 ? "question" : "questions"} about your printers`, sub: null, action: { label: "Answer", href: "/printers" } }]
      : []),
    ...input.nozzles.map((n) => ({
      key: `nozzle:${n.printerId}`,
      title: `Which hotend is on ${n.printerName}?`,
      sub: `It reports ${n.reported}${n.installedTitle ? `, not ${n.installedTitle}` : ""}`,
      action: { label: "Answer", href: "/printers" },
    })),
    ...drifting(input),
    ...staples(input.lowStaples),
    ...upkeep(input.upkeep),
    ...input.reorder.map((g) => ({
      key: `reorder:${g.specKey}`,
      title: `Reorder: ${g.title}`,
      sub: `${g.inStock.length} in stock${g.minInStock === null ? "" : `, keep ${g.minInStock}`}`,
      action: { label: "Open", href: "/accessories" },
    })),
    ...input.dried.map((s) => ({
      key: `dried:${s.key}`,
      title: `Drying time is up for ${listed(s.spools.map((x) => x.code))}`,
      sub: listed(s.spools.map((x) => x.colorName)),
      action: { label: "Finish", href: "/drying" },
    })),
    ...toDry(input.toDry),
  ];
}
