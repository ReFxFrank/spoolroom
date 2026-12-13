// Target of a printed spool QR label ("https://spoolroom.my.test/s/S-0042"). Signed-out visitors are
// sent to /login?next=/s/S-0042 by the proxy and come back here after signing in. A known code
// redirects to the spool's detail page with ?from=label (quick actions first); anything else is a 404.
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { getSpoolByCode } from "@/lib/inventory/spools";
import { SpoolDetailSkeleton } from "../../inventory/_components/skeletons";
import { labelRedirectPath, labelSegmentToCode } from "./label-target";

export async function generateMetadata({ params }: PageProps<"/s/[code]">): Promise<Metadata> {
  const { code } = await params;
  return { title: labelSegmentToCode(code) ?? "Spool" };
}

export default function SpoolLabelPage({ params }: PageProps<"/s/[code]">) {
  return (
    <Suspense fallback={<SpoolDetailSkeleton />}>
      <SpoolLabelRedirect params={params} />
    </Suspense>
  );
}

async function SpoolLabelRedirect({ params }: { params: Promise<{ code: string }> }): Promise<never> {
  await requireSession();
  const { code: rawCode } = await params;
  const code = labelSegmentToCode(rawCode);
  if (!code) notFound();
  await connection();
  const spool = getSpoolByCode(getDb(), code);
  if (!spool) notFound();
  redirect(labelRedirectPath(spool.code));
}
