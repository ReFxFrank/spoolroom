import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { ActionForm } from "../../locations/_components/action-form";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { KeyValueList } from "@/components/ui/key-value";
import { PageHeader } from "@/components/ui/page-header";
import { SubmitButton } from "@/components/ui/submit-button";
import { getDb } from "@/db/client";
import { PRINTER_MODELS } from "@/db/schema/inventory";
import { attributionName, attributionNames } from "@/lib/auth/household";
import { requireSession } from "@/lib/auth/session";
import { upkeepClock } from "@/lib/accessories/hours";
import { formatHours } from "@/lib/accessories/hours-math";
import { accessoryInstallHistory, fitsModelOptions, getAccessory, stockLocationOptions } from "@/lib/accessories/service";
import { formatDate } from "@/lib/format";
import { getOwnerDisplayName } from "@/lib/inventory/settings";
import { ACCESSORY_SUGGESTION_DISCLAIMER } from "@/lib/maintenance/accessory-suggestions";
import { DUE_LABEL } from "@/lib/maintenance/due";
import { listTasks, offeredAccessorySuggestions } from "@/lib/maintenance/service";
import { AccessorySuggestions } from "../../maintenance/_components/accessory-suggestions";
import { archiveAccessoryAction, unarchiveAccessoryAction, updateAccessoryAction } from "../actions";
import { AccessoryForm } from "../_components/accessory-form";
import { AccessoryPicture } from "@/components/accessories/accessory-picture";
import { PicturePanel } from "@/components/pictures/picture-panel";
import { catalogTitle } from "@/lib/accessories/catalog-shared";
import { accessoryVisuals } from "@/lib/accessories/visuals";
import { pictureDetails } from "@/lib/pictures/service";
import { safeExternalHref } from "@/lib/safe-url";

export const metadata: Metadata = { title: "Hotend or plate" };

export default function AccessoryPage({ params }: PageProps<"/accessories/[id]">) {
  return (
    <div className="max-w-3xl">
      <Suspense fallback={<PageSkeleton />}>
        <Accessory params={params} />
      </Suspense>
    </div>
  );
}

async function Accessory({ params }: { params: PageProps<"/accessories/[id]">["params"] }) {
  await requireSession();
  const { id: raw } = await params;
  await connection();
  const id = /^\d{1,9}$/.test(raw) ? Number(raw) : NaN;
  const db = getDb();
  const now = upkeepClock();
  const a = Number.isFinite(id) ? getAccessory(db, id, now) : null;
  if (!a) notFound();
  const history = accessoryInstallHistory(db, a.id, now);
  const names = attributionNames(db, getOwnerDisplayName(db));
  const jobs = listTasks(db, { now }).filter((t) => t.accessoryId === a.id);
  const offered = offeredAccessorySuggestions(db, a.id).map((s) => ({ key: s.key, title: s.title, intervalHours: s.intervalHours, notes: s.notes, sourceUrl: s.sourceUrl, sourceLabel: s.sourceLabel }));
  const visuals = accessoryVisuals(db, [a]);
  const catalog = a.catalogRef ? (visuals.catalog.get(a.catalogRef) ?? null) : null;
  const picture = pictureDetails(db, { kind: "accessory", id: a.id });
  const sourceHref = catalog ? safeExternalHref(catalog.sourceUrl) : null;

  return (
    <>
      <PageHeader
        title={a.title}
        description={a.label ?? undefined}
        actions={
          a.archivedAt === null ? (
            <Link href={`/maintenance/new?accessory=${a.id}`} className={buttonVariants({ variant: "secondary", size: "sm" })}>
              Add a maintenance job
            </Link>
          ) : null
        }
      />
      <div className="flex flex-col gap-4">
        <Card aria-label="Picture">
          <PicturePanel
            subject={{ kind: "accessory", id: a.id }}
            details={picture}
            picture={<AccessoryPicture a={a} visuals={visuals} size="lg" priority />}
          />
          {catalog ? (
            <p className="mt-3 text-sm text-fg-2" data-testid="accessory-catalog">
              {catalogTitle(catalog)}
              {sourceHref ? (
                <>
                  {" · "}
                  <a href={sourceHref} className="link" target="_blank" rel="noopener noreferrer">
                    Maker&apos;s page
                  </a>
                </>
              ) : null}
            </p>
          ) : null}
        </Card>
        <Card>
          <KeyValueList
            columns={2}
            items={[
              { label: "Where", value: a.archivedAt ? "Archived" : a.installedPrinterName ? `On ${a.installedPrinterName} since ${formatDate(a.installedAt)}` : (a.locationName ?? "No place set") },
              { label: "Print hours", value: `${formatHours(a.hours)}${a.startHours ? ` (incl. ${formatHours(a.startHours)} before SPOOLROOM)` : ""}` },
              { label: "Fits", value: a.fitsModels.length ? a.fitsModels.join(", ") : "Any printer" },
              { label: "Added", value: `${formatDate(a.createdAt)}${names.show ? ` by ${attributionName(names, a.createdByMemberId)}` : ""}` },
            ]}
          />
        </Card>

        {jobs.length > 0 || offered.length > 0 ? (
          <Card aria-labelledby="acc-jobs" data-testid="accessory-upkeep">
            <CardTitle id="acc-jobs">Maintenance</CardTitle>
            {jobs.length === 0 ? <p className="muted mt-1 text-sm">No upkeep jobs yet.</p> : null}
            <ul className="mt-2 flex flex-col gap-1">
              {jobs.map((j) => (
                <li key={j.id} className="text-sm">
                  <Link href={`/maintenance/${j.id}`} className="link">
                    {j.title}
                  </Link>{" "}
                  <span className="text-fg-muted tabular">
                    {formatHours(j.usedHours)} of {formatHours(j.intervalHours)}
                  </span>{" "}
                  <span className="text-xs text-fg-muted">{DUE_LABEL[j.state]}</span>
                </li>
              ))}
            </ul>
            <AccessorySuggestions accessoryId={a.id} itemName={a.title} items={offered} disclaimer={ACCESSORY_SUGGESTION_DISCLAIMER} />
          </Card>
        ) : null}

        <Card aria-labelledby="acc-edit">
          <CardTitle id="acc-edit" className="mb-4">
            Edit
          </CardTitle>
          <AccessoryForm
            action={updateAccessoryAction}
            editing
            initial={{ ...a, installed: a.installedPrinterId !== null }}
            fitsOptions={fitsModelOptions(db, PRINTER_MODELS)}
            locations={stockLocationOptions(db)}
            cancelHref="/accessories"
            submitLabel="Save"
          />
        </Card>

        <Card aria-labelledby="acc-history">
          <CardTitle id="acc-history">Installed on</CardTitle>
          {history.length === 0 ? (
            <p className="muted mt-1 text-sm">Never installed while SPOOLROOM was tracking it.</p>
          ) : (
            <ul className="mt-2 flex flex-col divide-y divide-line">
              {history.map((h) => (
                <li key={h.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2 text-sm">
                  <span>
                    {h.printerName}: {formatDate(h.installedAt)} – {h.removedAt ? formatDate(h.removedAt) : "now"}
                    {names.show ? <span className="text-fg-muted"> · by {attributionName(names, h.installedByMemberId)}</span> : null}
                  </span>
                  <span className="text-xs text-fg-muted tabular">{formatHours(h.hours)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card>
          {a.archivedAt ? (
            <ActionForm action={unarchiveAccessoryAction} hidden={{ id: a.id }}>
              <SubmitButton variant="secondary">Restore to stock</SubmitButton>
            </ActionForm>
          ) : a.installedPrinterId !== null ? (
            <p className="text-sm text-fg-2">
              To archive it, first{" "}
              <Link href={`/accessories/install?printer=${a.installedPrinterId}&kind=${a.kind}`} className="link">
                take it off {a.installedPrinterName}
              </Link>
              .
            </p>
          ) : (
            <ActionForm action={archiveAccessoryAction} hidden={{ id: a.id }}>
              <p className="muted text-sm">Worn out or gone? Archive it; it stays on record with its hours.</p>
              <ConfirmButton submit variant="secondary" confirmLabel="Tap again to archive" className="self-start">
                Archive
              </ConfirmButton>
            </ActionForm>
          )}
        </Card>
      </div>
    </>
  );
}
