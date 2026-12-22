import { PackageCheck, Printer, SquarePen } from "lucide-react";
import type { Metadata } from "next";
import { ManualCodeEntry } from "@/components/scan-flow/manual-code-entry";
import { OpenScannerButton, ScanFrame } from "@/components/scan-flow/scan-link";
import { PageHeader } from "@/components/ui/page-header";
import { Row, Rows } from "@/components/ui/rows";
import { Section } from "@/components/ui/section";

export const metadata: Metadata = { title: "Scan" };

const OTHER_WAYS = [
  { href: "/receive", icon: PackageCheck, title: "Receive a delivery", sub: "Scan box after box, save one order" },
  { href: "/labels", icon: Printer, title: "Print labels", sub: "QR stickers for spools without one" },
  { href: "/inventory/new", icon: SquarePen, title: "Add a spool by hand", sub: "No barcode needed" },
] as const;

/*
 * Fallback for the scanner overlay: Scan buttons open the camera in place, so this page is what a
 * link to /scan shows before the app has hydrated, from the PWA's "Scan" shortcut, or with the
 * camera unavailable. The camera never opens on its own here: the beep needs a tap to unlock
 * audio (iOS), so the way in is a button. Static: no data is read on this page; the scan flow's
 * Server Actions check the session.
 */
export default function ScanPage() {
  return (
    <div className="flex max-w-2xl flex-col gap-9">
      <PageHeader title="Scan" description="Box barcode, QR code or Spoolroom label." />
      <div className="flex flex-col gap-3">
        <OpenScannerButton className="scan-door press">
          <ScanFrame />
          Open the camera
        </OpenScannerButton>
        <p className="muted text-sm">A USB or Bluetooth barcode scanner works on any screen without opening this.</p>
      </div>

      <Section title="Type a code">
        <ManualCodeEntry />
      </Section>

      <nav aria-label="Other ways to add spools">
        <Rows closed>
          {OTHER_WAYS.map(({ href, icon: Icon, title, sub }) => (
            <Row key={href} href={href} leading={<Icon className="size-[1.375rem]" aria-hidden="true" strokeWidth={1.75} />} title={title} sub={sub} />
          ))}
        </Rows>
      </nav>
    </div>
  );
}
