"use client";

import { ListPlus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { buttonVariants } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { addToQueueAction } from "@/app/(app)/queue/actions";
import { cn } from "@/lib/utils";

/**
 * "Add to queue" for a model printed before (its print-history key). A link-styled button on the
 * model cards, a secondary button elsewhere. The toast offers "Open queue".
 */
export function AddToQueueButton({
  modelKey,
  name,
  look = "button",
  className,
}: {
  modelKey: string;
  name: string;
  look?: "button" | "link";
  className?: string;
}) {
  const { toast } = useToast();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <button
      type="button"
      disabled={pending}
      data-testid="add-to-queue"
      className={cn(
        look === "link" ? "link inline-flex min-h-11 items-center text-sm disabled:opacity-60 lg:min-h-0" : buttonVariants({ variant: "secondary", size: "sm" }),
        className,
      )}
      onClick={() =>
        startTransition(async () => {
          const r = await addToQueueAction({ key: modelKey });
          if (!r.ok) toast(r.message ?? "Couldn't add it to the queue", { tone: "error" });
          else toast(r.message ?? "Added to the queue", { action: { label: "Open queue", onClick: () => router.push("/queue") } });
        })
      }
    >
      {look === "button" ? <ListPlus className="size-4" aria-hidden="true" /> : null}
      {pending ? "Adding…" : "Add to queue"}
      <span className="sr-only"> {name}</span>
    </button>
  );
}
