import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { Card, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { Pill } from "@/components/ui/status-pill";
import { SubmitButton } from "@/components/forms/submit-button";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { getLocation, listLocationTree, type LocationNode } from "@/lib/inventory/locations";
import {
  archiveLocationAction,
  deleteLocationAction,
  unarchiveLocationAction,
  updateLocationAction,
} from "../../actions";
import { ActionForm } from "../../_components/action-form";
import { ContentSkeleton } from "../../_components/content-skeleton";
import { LocationForm } from "../../_components/location-form";
import { parentOptions } from "../../_lib/parents";

export const metadata: Metadata = { title: "Edit location" };

export default function EditLocationPage({ params }: PageProps<"/locations/[id]/edit">) {
  return (
    <div className="max-w-xl">
      <Suspense fallback={<ContentSkeleton rows={3} />}>
        <EditLocation params={params} />
      </Suspense>
    </div>
  );
}

function findNode(nodes: LocationNode[], id: number): LocationNode | null {
  for (const n of nodes) {
    if (n.id === id) return n;
    const hit = findNode(n.children, id);
    if (hit) return hit;
  }
  return null;
}

async function EditLocation({ params }: { params: PageProps<"/locations/[id]/edit">["params"] }) {
  await requireSession();
  const { id: rawId } = await params;
  const id = /^\d{1,9}$/.test(rawId) ? Number(rawId) : NaN;
  if (!Number.isFinite(id)) notFound();
  await connection();
  const db = getDb();
  const location = getLocation(db, id);
  if (!location) notFound();
  // AMS slots and printer holders are managed with their printer.
  if (location.amsUnitId !== null && location.printerId !== null) redirect(`/locations/printers/${location.printerId}`);

  const tree = listLocationTree(db, { includeArchived: true });
  const node = findNode(tree, id);
  const options = parentOptions(tree, id).filter((o) => {
    const n = findNode(tree, o.id);
    return !n?.archivedAt || o.id === location.parentId;
  });
  const spoolCount = node?.spoolCount ?? 0;
  const archived = location.archivedAt !== null;

  return (
    <>
      <PageHeader
        title={location.name}
        description={
          <>
            {archived ? <Pill tone="muted">Archived</Pill> : null}{" "}
            <Link href={`/inventory?location=${location.id}`} className="link">
              {spoolCount === 0 ? "No spools here" : spoolCount === 1 ? "1 spool here" : `${spoolCount} spools here`}
            </Link>
          </>
        }
      />
      <div className="flex flex-col gap-4">
        <Card>
          <LocationForm
            action={updateLocationAction}
            location={location}
            parentOptions={options}
            submitLabel="Save changes"
          />
        </Card>

        {!archived ? (
          <Card>
            <CardTitle>Inside this location</CardTitle>
            <p className="muted mt-1 text-sm">Add a dry box or bin that sits in {location.name}.</p>
            <Link
              href={`/locations/new?parent=${location.id}`}
              className="link mt-1 inline-flex min-h-11 items-center text-sm lg:min-h-0"
            >
              Add a location inside
            </Link>
          </Card>
        ) : null}

        <Card aria-labelledby="location-manage">
          <CardTitle id="location-manage">Archive or delete</CardTitle>
          <p className="muted mt-1 mb-3 text-sm">
            {archived
              ? "Archived locations are hidden from pickers but kept on record."
              : "Archiving hides it from pickers and keeps its history. It needs to be empty first."}{" "}
            Delete only works for a location that never held a spool.
          </p>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
            {archived ? (
              <ActionForm action={unarchiveLocationAction} hidden={{ id: location.id }}>
                <SubmitButton variant="secondary" pendingLabel="Restoring…">
                  Restore location
                </SubmitButton>
              </ActionForm>
            ) : (
              <ActionForm action={archiveLocationAction} hidden={{ id: location.id }}>
                <ConfirmButton submit variant="secondary" confirmLabel="Tap again to archive" pendingLabel="Archiving…">
                  Archive location
                </ConfirmButton>
              </ActionForm>
            )}
            <ActionForm action={deleteLocationAction} hidden={{ id: location.id }}>
              <ConfirmButton submit confirmLabel="Tap again to delete" pendingLabel="Deleting…">
                Delete location
              </ConfirmButton>
            </ActionForm>
          </div>
        </Card>
      </div>
    </>
  );
}
