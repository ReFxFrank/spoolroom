// What is mounted on a printer (hotend and build plate, with print hours), and the "which hotend is
// on it now?" question when the printer reports another nozzle. Server components; used on the
// Printers screen and on Accessories.
import { ChevronRight, Clock, Layers, Nut, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { ActionForm } from "@/app/(app)/locations/_components/action-form";
import { dismissNozzleCheckAction } from "@/app/(app)/accessories/actions";
import { buttonVariants } from "@/components/ui/button";
import { Row, Rows } from "@/components/ui/rows";
import { SubmitButton } from "@/components/ui/submit-button";
import { formatHours } from "@/lib/accessories/hours-math";
import type { NozzleCheckView } from "@/lib/accessories/nozzle";
import type { AccessoryView, PrinterInstalledView } from "@/lib/accessories/service";
import { formatDiameter } from "@/lib/accessories/spec";
import type { AccessoryVisuals } from "@/lib/accessories/visuals";
import { AccessoryPicture, accessoryCatalogName } from "./accessory-picture";

type Kind = "hotend" | "build_plate";

const KINDS: readonly { kind: Kind; label: string; icon: LucideIcon; item: (p: PrinterInstalledView) => AccessoryView | null }[] = [
  { kind: "hotend", label: "Hotend", icon: Nut, item: (p) => p.hotend },
  { kind: "build_plate", label: "Build plate", icon: Layers, item: (p) => p.plate },
];

function installHref(printerId: number, kind: Kind, returnTo: string): string {
  return `/accessories/install?printer=${printerId}&kind=${kind}&returnTo=${encodeURIComponent(returnTo)}`;
}

function ChangeLink({ printerId, kind, label, returnTo, className }: { printerId: number; kind: Kind; label: string; returnTo: string; className?: string }) {
  return (
    <Link href={installHref(printerId, kind, returnTo)} className={className} aria-label={`Change the ${label.toLowerCase()} on this printer`}>
      Change
    </Link>
  );
}

/** The same in a few lines, for the facts under a printer's AMS. */
export function InstalledLines({ printer, returnTo }: { printer: PrinterInstalledView; returnTo: string }) {
  return (
    <div data-testid={`installed-${printer.printerId}`} className="min-w-0">
      <h3 className="printers-fact-title">
        <Link href="/accessories" className="printers-fact-all">
          Installed
          <span className="sr-only">: all hotends and plates</span>
          <ChevronRight className="row-chevron" aria-hidden="true" />
        </Link>
      </h3>
      {KINDS.map(({ kind, label, icon: Icon, item }) => {
        const a = item(printer);
        return (
          <div key={kind} className="printers-fact">
            <Icon aria-hidden="true" />
            {a ? (
              <Link href={`/accessories/${a.id}`} className="printers-fact-main">
                <span>
                  {a.title}
                  {a.label ? ` (${a.label})` : ""}, <span className="whitespace-nowrap">{formatHours(a.hours)}</span>
                </span>
              </Link>
            ) : (
              <span className="printers-fact-main">{label} not set</span>
            )}
            <ChangeLink printerId={printer.printerId} kind={kind} label={label} returnTo={returnTo} className="printers-fact-change" />
          </div>
        );
      })}
      <p className="printers-fact">
        <Clock aria-hidden="true" />
        {formatHours(printer.hours)} of printing
      </p>
    </div>
  );
}

/** The printer reports another nozzle than the one on record: which hotend is it now? */
export function NozzleQuestion({ check, returnTo, lead = false }: { check: NozzleCheckView; returnTo: string; lead?: boolean }) {
  const addHref =
    check.knownDiameterMm !== null
      ? `/accessories/new?kind=hotend&diameter=${formatDiameter(check.knownDiameterMm)}${check.material && check.material !== "other" ? `&material=${check.material}` : ""}&install=${check.printerId}&returnTo=${encodeURIComponent(returnTo)}`
      : `/accessories/new?kind=hotend&install=${check.printerId}&returnTo=${encodeURIComponent(returnTo)}`;
  return (
    <div className="printers-question" data-testid={`nozzle-check-${check.printerId}`}>
      <div>
        <p className="row-title">Which hotend is on {check.printerName}?</p>
        <p className="row-sub">
          The printer reports a {check.reported} nozzle. {check.installedTitle ? `SPOOLROOM has the ${check.installedTitle} on it.` : "SPOOLROOM doesn't know which hotend is on it."}
        </p>
      </div>
      <div className="printers-choices">
        <Link href={installHref(check.printerId, "hotend", returnTo)} className={buttonVariants({ variant: lead ? "primary" : "secondary", size: "sm" })}>
          Pick from stock
        </Link>
        <Link href={addHref} className={buttonVariants({ size: "sm" })}>
          Add new<span className="sr-only"> hotend</span>
        </Link>
        <ActionForm action={dismissNozzleCheckAction} hidden={{ printerId: check.printerId }}>
          <SubmitButton variant="ghost" size="sm" className="px-1 lg:px-3" pendingLabel="Saving…">
            Keep as is
          </SubmitButton>
        </ActionForm>
      </div>
    </div>
  );
}

/** Hotend and plate on one printer as rows, with hours and the nozzle question if one is open. */
export function InstalledCard({
  printer,
  check,
  returnTo,
  titleAs = "printer",
  visuals,
}: {
  printer: PrinterInstalledView;
  check: NozzleCheckView | null;
  returnTo: string;
  titleAs?: "printer" | "installed";
  /** Pictures and catalog names of the installed items (accessoryVisuals). */
  visuals?: AccessoryVisuals;
}) {
  const titleId = `installed-${printer.printerId}`;
  return (
    <section aria-labelledby={titleId} data-testid={`installed-${printer.printerId}`} className="min-w-0">
      <h3 id={titleId} className="section-title [overflow-wrap:anywhere]">
        {titleAs === "printer" ? printer.name : `Installed on ${printer.name}`}
      </h3>
      <p className="caption mb-2">
        {printer.model}, {formatHours(printer.hours)} of printing{printer.serial ? "" : " (hours count once printer sync records its prints)"}
      </p>
      {check ? <NozzleQuestion check={check} returnTo={returnTo} /> : null}
      <Rows>
        {KINDS.map(({ kind, label, item }) => {
          const a = item(printer);
          const catalogName = a && visuals ? accessoryCatalogName(a, visuals) : null;
          return (
            <Row
              key={kind}
              leading={a && visuals ? <AccessoryPicture a={a} visuals={visuals} size="sm" /> : null}
              title={
                a ? (
                  <Link href={`/accessories/${a.id}`} className="hover:underline">
                    {a.title}
                    {a.label ? <span className="font-normal text-fg-muted"> {a.label}</span> : null}
                  </Link>
                ) : (
                  `${label} not set`
                )
              }
              sub={a ? [catalogName, `${label}, ${formatHours(a.hours)} of printing`].filter(Boolean).join(". ") : kind === "build_plate" ? "The printer can't tell which one is on it." : null}
              action={<ChangeLink printerId={printer.printerId} kind={kind} label={label} returnTo={returnTo} className={buttonVariants({ size: "sm" })} />}
            />
          );
        })}
      </Rows>
    </section>
  );
}
