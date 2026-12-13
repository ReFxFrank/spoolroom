// What is installed on one printer (hotend + build plate, with print hours) and, when the printer
// reports a nozzle that disagrees, the "which hotend is on it now?" question. Server component; used
// on the Printers screen and on Accessories.
import { CircleHelp } from "lucide-react";
import Link from "next/link";
import { ActionForm } from "@/app/(app)/locations/_components/action-form";
import { dismissNozzleCheckAction } from "@/app/(app)/accessories/actions";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { SubmitButton } from "@/components/ui/submit-button";
import { formatHours } from "@/lib/accessories/hours-math";
import type { NozzleCheckView } from "@/lib/accessories/nozzle";
import type { AccessoryView, PrinterInstalledView } from "@/lib/accessories/service";
import { formatDiameter } from "@/lib/accessories/spec";
import type { AccessoryVisuals } from "@/lib/accessories/visuals";
import { AccessoryPicture, accessoryCatalogName } from "./accessory-picture";

function installHref(printerId: number, kind: "hotend" | "build_plate", returnTo: string): string {
  return `/accessories/install?printer=${printerId}&kind=${kind}&returnTo=${encodeURIComponent(returnTo)}`;
}

function Row({ label, item, href, empty, visuals }: { label: string; item: AccessoryView | null; href: string; empty: string; visuals?: AccessoryVisuals }) {
  const catalogName = item && visuals ? accessoryCatalogName(item, visuals) : null;
  return (
    <li className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2">
      {item && visuals ? <AccessoryPicture a={item} visuals={visuals} size="sm" /> : null}
      <span className="min-w-0 flex-1">
        <span className="block text-xs text-fg-muted">{label}</span>
        {item ? (
          <Link href={`/accessories/${item.id}`} className="text-sm font-medium text-fg hover:underline">
            {item.title}
            {item.label ? <span className="font-normal text-fg-muted"> · {item.label}</span> : null}
          </Link>
        ) : (
          <span className="text-sm text-fg-2">{empty}</span>
        )}
        {catalogName ? <span className="block truncate text-xs text-fg-muted">{catalogName}</span> : null}
        {item ? <span className="block text-xs text-fg-muted tabular">{formatHours(item.hours)} of printing</span> : null}
      </span>
      <Link href={href} className={buttonVariants({ variant: "secondary", size: "sm" })} aria-label={`Change the ${label.toLowerCase()} on this printer`}>
        Change
      </Link>
    </li>
  );
}

export function NozzleQuestion({ check, returnTo }: { check: NozzleCheckView; returnTo: string }) {
  const addHref =
    check.knownDiameterMm !== null
      ? `/accessories/new?kind=hotend&diameter=${formatDiameter(check.knownDiameterMm)}${check.material && check.material !== "other" ? `&material=${check.material}` : ""}&install=${check.printerId}&returnTo=${encodeURIComponent(returnTo)}`
      : `/accessories/new?kind=hotend&install=${check.printerId}&returnTo=${encodeURIComponent(returnTo)}`;
  return (
    <div className="surface-raised flex flex-col gap-2 p-3" data-testid={`nozzle-check-${check.printerId}`}>
      <p className="flex items-start gap-2 text-sm text-fg">
        <CircleHelp className="mt-0.5 size-4 shrink-0 text-hotend-text" aria-hidden="true" />
        <span>
          {check.printerName} reports a <strong>{check.reported}</strong> nozzle.{" "}
          {check.installedTitle ? `SPOOLROOM has the ${check.installedTitle} on it.` : "SPOOLROOM doesn't know which hotend is on it."} Which hotend is
          installed now?
        </span>
      </p>
      <div className="flex flex-wrap gap-2">
        <Link href={installHref(check.printerId, "hotend", returnTo)} className={buttonVariants({ variant: "primary", size: "sm" })}>
          Pick from stock
        </Link>
        <Link href={addHref} className={buttonVariants({ variant: "secondary", size: "sm" })}>
          Add it as a new hotend
        </Link>
        <ActionForm action={dismissNozzleCheckAction} hidden={{ printerId: check.printerId }}>
          <SubmitButton variant="ghost" size="sm" pendingLabel="Saving…">
            Keep as is
          </SubmitButton>
        </ActionForm>
      </div>
    </div>
  );
}

/** Hotend and plate on one printer, with hours and the nozzle question if one is open. */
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
    <Card aria-labelledby={titleId} data-testid={`installed-${printer.printerId}`}>
      <CardHeader>
        <div className="min-w-0">
          <CardTitle id={titleId} className="truncate">
            {titleAs === "printer" ? printer.name : `Installed on ${printer.name}`}
          </CardTitle>
          <p className="muted text-xs tabular">
            {printer.model} · {formatHours(printer.hours)} of printing{printer.serial ? "" : " (hours count once printer sync records its prints)"}
          </p>
        </div>
      </CardHeader>
      {check ? <NozzleQuestion check={check} returnTo={returnTo} /> : null}
      <ul className="flex flex-col divide-y divide-line">
        <Row label="Hotend" item={printer.hotend} href={installHref(printer.printerId, "hotend", returnTo)} empty="Not set" visuals={visuals} />
        <Row label="Build plate" item={printer.plate} href={installHref(printer.printerId, "build_plate", returnTo)} empty="Not set (the printer can't tell)" visuals={visuals} />
      </ul>
    </Card>
  );
}
