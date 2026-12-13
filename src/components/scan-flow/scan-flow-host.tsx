import { connection } from "next/server";
import { Suspense } from "react";
import { labelOrigin } from "@/lib/labels/data";
import { ScanFlow } from "./scan-flow";

/**
 * Mounts the app-wide scan flow inside ScanProvider (src/components/shell/app-shell.tsx).
 *
 * The shell is prerendered, but APP_URL is a runtime setting (the Docker image is built without
 * it), so the origin is read at request time behind <Suspense>. The client classifies its own
 * spool labels against this origin, never against window.location, so a page opened from another
 * address can't make a foreign QR code count as ours. No user data is read here; the flow's
 * Server Actions check the session themselves.
 */
export function ScanFlowHost() {
  return (
    <Suspense fallback={null}>
      <ScanFlowWithOrigin />
    </Suspense>
  );
}

async function ScanFlowWithOrigin() {
  await connection();
  let origin = "";
  try {
    origin = labelOrigin();
  } catch {
    // Production without APP_URL: the startup check refuses to boot anyway. With no origin, no URL
    // counts as a label, so label scans fall through to the server (and to "web address").
  }
  return <ScanFlow appOrigin={origin} />;
}
