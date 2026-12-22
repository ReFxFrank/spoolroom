/** What the More screen says next to a link: the wording (pure). */

export interface MenuFacts {
  printing: number;
  printsThisMonth: number;
  activeProjects: number;
  /** Models still to print. */
  queued: number;
  /** Hotend and plate kinds below their minimum. */
  accessoriesLow: number;
  overdue: number;
  dueSoon: number;
  /** Ordered spools that haven't arrived. */
  onTheWay: number;
  drying: number;
  toDry: number;
}

/** `hot`: something needs a person soon. */
export type MenuStatus = { text: string; hot?: boolean };

/** By link, only where there is something to say. */
export function menuStatus(f: MenuFacts): Readonly<Record<string, MenuStatus>> {
  const lines: [href: string, n: number, text: string, hot?: boolean][] = [
    ["/printers", f.printing, "printing"],
    ["/prints", f.printsThisMonth, "this month"],
    ["/projects", f.activeProjects, ""],
    ["/queue", f.queued, "waiting"],
    ["/accessories", f.accessoriesLow, "low", true],
    f.overdue > 0 ? ["/maintenance", f.overdue, "overdue", true] : ["/maintenance", f.dueSoon, "due soon"],
    ["/receive", f.onTheWay, "on the way"],
    f.drying > 0 ? ["/drying", f.drying, "drying"] : ["/drying", f.toDry, "to dry"],
  ];
  return Object.fromEntries(
    lines.filter(([, n]) => n > 0).map(([href, n, text, hot]) => [href, { text: `${n.toLocaleString("en-US")} ${text}`.trim(), ...(hot ? { hot } : {}) }]),
  );
}
