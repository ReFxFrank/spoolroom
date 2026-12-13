import type { Metadata } from "next";
import { PendingWritesList } from "@/components/offline/pending-writes";
import { PageHeader } from "@/components/ui/page-header";

export const metadata: Metadata = { title: "Waiting to sync" };

/**
 * Changes saved on this phone that haven't synced yet (Phase 7 offline write queue), with Retry and
 * Discard. The list lives in this browser's IndexedDB only, so the page reads no server data; the
 * layout's session gate still applies.
 */
export default function SyncPage() {
  return (
    <>
      <PageHeader
        title="Waiting to sync"
        description="Changes saved on this phone sync in the order you made them, with the time you made them."
      />
      <PendingWritesList />
    </>
  );
}
