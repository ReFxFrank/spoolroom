"use client";

import { useEffect } from "react";
import { Button } from "@/components/ui/button";

/** A screen that failed to load. The tab bar and the sidebar still work. */
export default function ScreenError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  const digest = error instanceof Error && "digest" in error ? String(error.digest) : null;

  return (
    <div role="alert" className="max-w-md pt-6">
      <h1 className="page-title">This screen didn&rsquo;t load</h1>
      <p className="mt-2 text-fg-2">Nothing you saved is lost. Try again, or open another screen.</p>
      <Button variant="primary" className="mt-6" onClick={() => retry()}>
        Try again
      </Button>
      {digest ? (
        <p className="mt-6 text-sm text-fg-muted">
          For the server log: <span className="code">{digest}</span>
        </p>
      ) : null}
    </div>
  );
}
