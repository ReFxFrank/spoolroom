import { ClipboardList, Plus, ScanLine } from "lucide-react";
import { LoadSampleForm } from "@/components/sample-data/sample-data-forms";
import { ScanLink } from "@/components/scan-flow/scan-link";
import type { BoxScene } from "@/components/studio/scene";
import { StudioView } from "@/components/studio/studio-view";
import { buttonVariants } from "@/components/ui/button";
import { Row, Rows } from "@/components/ui/rows";
import { MoreLink } from "@/components/ui/section";
import { cn } from "@/lib/utils";

/** A carton that opens. Its spool has no color: nothing is on the shelf yet to take one from. */
const CARTON: BoxScene = { kind: "box", hexes: [], fill: 1, open: 1, rise: 0.62, zoom: 3, ty: 0.45 };
const CLOSED: BoxScene = { ...CARTON, open: 0, rise: 0 };

/** No spool yet: the whole page is one invitation. */
export function FirstRun({ offerSample, connect }: { offerSample: boolean; connect: boolean }) {
  return (
    <section aria-labelledby="home-get-started" className="home-first">
      <StudioView scene={CARTON} opening={CLOSED} openingMs={1100} className="home-carton" />
      <div>
        <h2 id="home-get-started" className="home-first-title">
          Scan your first box
        </h2>
        <p className="caption max-w-sm">Point the camera at the barcode on a filament box, or count the spools you already own in one go.</p>
        {/* Opens the scanner in place; a link to /scan until the page is ready. */}
        <ScanLink className={cn(buttonVariants({ variant: "primary", size: "block" }), "mt-4")}>
          <ScanLine className="size-[1.125rem]" aria-hidden="true" />
          Scan a box
        </ScanLink>
        <Rows closed className="mt-6">
          <Row href="/inventory/count" leading={<ClipboardList className="size-5" aria-hidden="true" />} title="Count spools you already own" />
          <Row href="/inventory/new" leading={<Plus className="size-5" aria-hidden="true" />} title="Add one manually" />
          {offerSample ? (
            <li data-testid="sample-offer" className="home-sample-offer">
              <p className="caption">
                Just looking around? Load a made-up household of spools, orders, printers and history to see every screen working. One tap removes it again.
              </p>
              <LoadSampleForm />
            </li>
          ) : null}
        </Rows>
        {connect ? <MoreLink href="/settings/printers">Connect your printers</MoreLink> : null}
      </div>
    </section>
  );
}
