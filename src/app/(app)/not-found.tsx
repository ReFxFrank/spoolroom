import type { Metadata } from "next";
import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";

export const metadata: Metadata = { title: "Not found" };

/** An address that leads to nothing: a mistyped code, or something that was deleted. */
export default function NotFound() {
  return (
    <div className="max-w-md pt-6">
      <h1 className="page-title">Nothing here</h1>
      <p className="mt-2 text-fg-2">This doesn&rsquo;t exist, or it was deleted. Archived spools are still in Inventory, under Archived.</p>
      <div className="mt-6 flex flex-wrap gap-3">
        <Link href="/inventory" className={buttonVariants({ variant: "primary" })}>
          Open Inventory
        </Link>
        <Link href="/" className={buttonVariants()}>
          Home
        </Link>
      </div>
    </div>
  );
}
