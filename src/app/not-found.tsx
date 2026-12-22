import type { Metadata } from "next";
import Link from "next/link";
import { Wordmark } from "@/components/brand-mark";
import { buttonVariants } from "@/components/ui/button";

export const metadata: Metadata = { title: "Not found" };

/** An address no screen has. Static, without the app around it: the reader may be signed out. */
export default function NotFound() {
  return (
    <main className="px-gutter pt-safe mx-auto max-w-md">
      <div className="pt-6">
        <Wordmark />
      </div>
      <h1 className="page-title mt-16">Page not found</h1>
      <p className="mt-2 text-fg-2">Nothing has this address.</p>
      <Link href="/" className={`${buttonVariants({ variant: "primary" })} mt-6`}>
        Open Spoolroom
      </Link>
    </main>
  );
}
