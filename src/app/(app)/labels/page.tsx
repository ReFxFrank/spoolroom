import { ArrowLeft, Tags } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { FilterChips } from "@/components/ui/filter-chips";
import { PageHeader } from "@/components/ui/page-header";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { formatDate } from "@/lib/format";
import { isInventoryError } from "@/lib/inventory/errors";
import { getLabelSettings } from "@/lib/inventory/settings";
import { getLabelData, listUnlabeledSpools, type LabelData } from "@/lib/labels/data";
import { productTitle } from "../inventory/_lib/group";
import { LabelPrinter, type LabelRow } from "./label-printer";
import { isOpenParam, parseIdsParam } from "./labels-logic";

import { productPictures } from "@/lib/pictures/service";
import type { PictureRef } from "@/lib/pictures/types";

export const metadata: Metadata = { title: "Print labels" };

export default function LabelsPage({ searchParams }: PageProps<"/labels">) {
  return (
    <>
      <PageHeader title="Print labels" description="QR stickers that open the spool's page when you scan them." />
      <Suspense fallback={<PageSkeleton />}>
        <LabelsData searchParams={searchParams} />
      </Suspense>
    </>
  );
}

function toRow(l: LabelData, pictures: ReadonlyMap<number, PictureRef>): LabelRow {
  return {
    thumb: { storeHex: l.storeHex, colorHexes: l.colorHexes, format: l.format, picture: pictures.get(l.productId) ?? null },
    spoolId: l.spoolId,
    code: l.code,
    title: productTitle({ brandName: l.brandName, line: l.line, material: l.material }),
    colorName: l.colorName,
    hex: l.hex,
    status: l.status,
    dateLabel: formatDate(l.receivedOrCreatedAt),
  };
}

async function LabelsData({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireSession();
  const sp = await searchParams;
  await connection();
  const db = getDb();
  const settings = getLabelSettings(db);

  const idsParse = parseIdsParam(sp.ids);
  const includeOpen = isOpenParam(sp.open);
  let labels: LabelData[] = [];
  let error: string | null = null;
  if (idsParse && !idsParse.ok) {
    error = idsParse.error;
  } else if (idsParse) {
    try {
      labels = getLabelData(db, idsParse.ids);
    } catch (e) {
      if (!isInventoryError(e)) throw e;
      error = e.message;
    }
  } else {
    labels = listUnlabeledSpools(db, { includeOpen });
  }
  // One query for the pictures of every listed product.
  const pictures = productPictures(
    db,
    labels.map((l) => l.productId),
  );
  const rows = labels.map((l) => toRow(l, pictures));
  const single = idsParse?.ok && new Set(rows.map((r) => r.code)).size === 1 ? rows[0] : null;

  const modeNav = idsParse ? (
    <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2">
      {single ? (
        <Link href={`/inventory/${single.code}`} className="link inline-flex min-h-11 items-center gap-1.5 text-sm lg:min-h-8">
          <ArrowLeft className="size-4" aria-hidden="true" />
          Back to {single.code}
        </Link>
      ) : null}
      <Link href="/labels" className="link inline-flex min-h-11 items-center text-sm lg:min-h-8">
        Show all spools without a label
      </Link>
    </div>
  ) : (
    <FilterChips
      label="Which spools"
      className="mb-4"
      chips={[
        { key: "sealed", label: "Sealed", href: "/labels", selected: !includeOpen },
        { key: "open", label: "Sealed, open and loaded", href: "/labels?open=1", selected: includeOpen },
      ]}
    />
  );

  if (error) {
    return (
      <>
        {modeNav}
        <Card>
          <EmptyState icon={Tags} title="Those labels can't be printed" description={error} />
        </Card>
      </>
    );
  }

  if (rows.length === 0) {
    return (
      <>
        {modeNav}
        <Card>
          <EmptyState
            icon={Tags}
            title={idsParse ? "Nothing to print" : "Every spool has a label"}
            description={
              idsParse
                ? "Those spools are archived."
                : includeOpen
                  ? "Spools you add show up here until their label is printed."
                  : "Sealed spools you add show up here until their label is printed. Open and loaded spools without a label are under the other filter."
            }
            actions={
              <Link href="/inventory" className={buttonVariants({ variant: "secondary" })}>
                Go to inventory
              </Link>
            }
          />
        </Card>
      </>
    );
  }

  // A fresh printer after every change on the server (a print marked, the filter switched), so
  // the selection and the start cell start over from the saved state.
  const key = [rows.map((r) => r.spoolId).join(","), settings.templateId, settings.nextCell?.templateId, settings.nextCell?.index].join("|");

  return (
    <>
      {modeNav}
      <LabelPrinter key={key} rows={rows} defaultTemplateId={settings.templateId} nextCell={settings.nextCell} />
    </>
  );
}
