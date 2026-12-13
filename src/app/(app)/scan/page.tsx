import { ChevronRight, PackageCheck, Printer, ScanLine, SquarePen, type LucideIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { ManualCodeEntry } from "@/components/scan-flow/manual-code-entry";
import { OpenScannerButton } from "@/components/scan-flow/scan-link";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Scan" };

/*
 * Fallback for the scanner overlay: Scan buttons open the camera in place, so this page is what a
 * link to /scan shows before the app has hydrated, from the PWA's "Scan" shortcut, or with the
 * camera unavailable. The camera never opens on its own here: the beep needs a tap to unlock
 * audio (iOS), so "Open scanner" is a button. Static: no data is read on this page; the scan
 * flow's Server Actions check the session.
 */
export default function ScanPage() {
  return (
    <>
      <PageHeader title="Scan" description="Box barcode, QR code or Spoolroom label." />
      <div className="mx-auto flex max-w-xl flex-col gap-4">
        <Card className="flex flex-col items-center gap-3 px-5 py-6 text-center">
          <span aria-hidden="true" className="grid size-14 place-items-center rounded-full bg-hotend-soft text-hotend-text">
            <ScanLine className="size-7" strokeWidth={2} />
          </span>
          <p className="muted max-w-sm text-sm leading-relaxed">
            Point the camera at the barcode on a filament box or at a spool&apos;s QR label. A USB or Bluetooth barcode
            scanner works on any screen without opening this.
          </p>
          <OpenScannerButton className={cn(buttonVariants({ variant: "primary", size: "block" }), "min-h-[3.25rem] text-base")}>
            <ScanLine className="size-5" aria-hidden="true" />
            Open scanner
          </OpenScannerButton>
        </Card>

        <Card>
          <CardTitle>Type a code</CardTitle>
          <div className="mt-3">
            <ManualCodeEntry />
          </div>
        </Card>

        <nav aria-label="Other ways to add spools" className="surface overflow-hidden">
          <ul className="divide-y divide-line">
            <ScanPageLink href="/receive" icon={PackageCheck} label="Receive a delivery" hint="Scan box after box, save one order" />
            <ScanPageLink href="/labels" icon={Printer} label="Print labels" hint="QR stickers for spools without one" />
            <ScanPageLink href="/inventory/new" icon={SquarePen} label="Add a spool by hand" hint="No barcode needed" />
          </ul>
        </nav>
      </div>
    </>
  );
}

function ScanPageLink({ href, icon: Icon, label, hint }: { href: string; icon: LucideIcon; label: string; hint: string }) {
  return (
    <li>
      <Link
        href={href}
        className="flex min-h-[3.25rem] items-center gap-3 px-4 py-2 text-fg transition-colors duration-150 ease-out hover:bg-hover active:bg-press"
      >
        <span className="grid size-8 shrink-0 place-items-center rounded-[0.5rem] bg-sunken text-fg-2">
          <Icon className="size-[1.125rem]" aria-hidden="true" strokeWidth={1.9} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-base font-medium">{label}</span>
          <span className="muted block truncate text-sm">{hint}</span>
        </span>
        <ChevronRight className="size-[1.125rem] shrink-0 text-fg-muted" aria-hidden="true" />
      </Link>
    </li>
  );
}
