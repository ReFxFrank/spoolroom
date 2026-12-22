"use client";

import { ListPlus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { buttonVariants } from "@/components/ui/button";
import { Tile } from "@/components/ui/tile";
import { useToast } from "@/components/ui/toast";
import { addToQueueAction } from "@/app/(app)/queue/actions";
import { cn } from "@/lib/utils";

/**
 * "Add to queue" for a model printed before (its print-history key): a quiet link in the list of
 * models, a tile on a print's page, a button elsewhere. The toast offers "Open queue".
 */
export function AddToQueueButton({
  modelKey,
  name,
  look = "button",
  className,
}: {
  modelKey: string;
  name: string;
  look?: "button" | "link" | "tile";
  className?: string;
}) {
  const { toast } = useToast();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const add = () =>
    startTransition(async () => {
      const r = await addToQueueAction({ key: modelKey });
      if (!r.ok) toast(r.message ?? "Couldn't add it to the queue", { tone: "error" });
      else toast(r.message ?? "Added to the queue", { action: { label: "Open queue", onClick: () => router.push("/queue") } });
    });
  const words = (
    <span>
      {pending ? "Adding…" : "Add to queue"}
      <span className="sr-only"> {name}</span>
    </span>
  );
  if (look === "tile") {
    return (
      <Tile icon={ListPlus} disabled={pending} data-testid="add-to-queue" className={className} onClick={add}>
        {words}
      </Tile>
    );
  }
  return (
    <button
      type="button"
      disabled={pending}
      data-testid="add-to-queue"
      className={cn(look === "link" ? "link prints-quiet-link relative disabled:opacity-60" : cn(buttonVariants({ variant: "secondary" }), "relative"), className)}
      onClick={add}
    >
      {look === "button" ? <ListPlus className="size-[1.125rem]" aria-hidden="true" /> : null}
      {words}
    </button>
  );
}
