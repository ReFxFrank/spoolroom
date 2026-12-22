"use client";

import { Archive, ArchiveRestore, CircleDashed, Droplets, MapPin, PackageCheck, PackageOpen, Scale, Undo2, type LucideIcon } from "lucide-react";
import { useState, useTransition } from "react";
import { useOfflineWrite } from "@/components/offline/offline-provider";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { useToast } from "@/components/ui/toast";
import type { SpoolStatus } from "@/db/schema/inventory";
import { statusActionLabel } from "@/lib/inventory/status";
import { outcomeState } from "@/lib/offline/form-payloads";
import { cn } from "@/lib/utils";

/** The word on the tile is short; its accessible name says the whole thing and holds the word. */
function TileFace({ icon: Icon, name, word }: { icon: LucideIcon; name: string; word: string }) {
  return (
    <span className="spool-tile-face">
      <Icon className="size-[1.375rem]" aria-hidden="true" strokeWidth={1.75} />
      {name === word ? (
        <span>{word}</span>
      ) : (
        <>
          <span className="sr-only">{name}</span>
          <span aria-hidden="true">{word}</span>
        </>
      )}
    </span>
  );
}

export function ActionTile({
  icon,
  name,
  word = name,
  ink = false,
  disabled,
  onClick,
}: {
  icon: LucideIcon;
  name: string;
  word?: string;
  ink?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" className={cn("tile press spool-tile", ink && "spool-tile-ink")} disabled={disabled} onClick={onClick}>
      <TileFace icon={icon} name={name} word={word} />
    </button>
  );
}

export const WeighTile = ({ ink = true, onClick }: { ink?: boolean; onClick: () => void }) => (
  <ActionTile icon={Scale} name="Weigh in" word="Weigh" ink={ink} onClick={onClick} />
);
export const MoveTile = ({ onClick }: { onClick: () => void }) => <ActionTile icon={MapPin} name="Move" onClick={onClick} />;
export const DryTile = ({ onClick }: { onClick: () => void }) => <ActionTile icon={Droplets} name="Dry" onClick={onClick} />;

function stepIcon(from: SpoolStatus, to: SpoolStatus): LucideIcon {
  if (from === "archived") return ArchiveRestore;
  if (from === "ordered" && to === "sealed") return PackageCheck;
  if (from === "empty" && to === "open") return Undo2;
  if (to === "empty") return CircleDashed;
  if (to === "archived") return Archive;
  return PackageOpen;
}

/** A status step as a tile. Emptying and archiving need a second tap. */
export function StepTile({
  from,
  to,
  word,
  ink = false,
  disabled,
  confirmLabel = to === "empty" ? "Tap again: mark empty" : "Tap again to archive",
  onStep,
}: {
  from: SpoolStatus;
  to: SpoolStatus;
  word: string;
  ink?: boolean;
  disabled?: boolean;
  confirmLabel?: string;
  onStep: (to: SpoolStatus) => void;
}) {
  const icon = stepIcon(from, to);
  const name = statusActionLabel(from, to);
  if (from === "archived" || (to !== "empty" && to !== "archived")) {
    return <ActionTile icon={icon} name={name} word={word} ink={ink} disabled={disabled} onClick={() => onStep(to)} />;
  }
  return (
    <ConfirmButton
      className={cn("tile press spool-tile", ink && "spool-tile-ink")}
      variant="secondary"
      disabled={disabled}
      confirmLabel={confirmLabel}
      onConfirm={() => onStep(to)}
    >
      <TileFace icon={icon} name={name} word={word} />
    </ConfirmButton>
  );
}

/** A status step through the offline write queue, with its toast and what went wrong. */
export function useSpoolStep(spool: { id: number; code: string; status: SpoolStatus }) {
  const { toast } = useToast();
  const save = useOfflineWrite();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function step(to: SpoolStatus, onSaved?: () => void) {
    setError(null);
    startTransition(async () => {
      const result = outcomeState(await save("spool.status", { spoolId: spool.id, to }, `${statusActionLabel(spool.status, to)}: ${spool.code}`));
      toast(result.message ?? (result.ok ? "Saved" : "Couldn't change the status"), {
        tone: result.ok ? (result.queued ? "info" : "success") : "error",
      });
      if (result.ok) onSaved?.();
      else setError(result.message ?? "Couldn't change the status");
    });
  }

  return { step, pending, error };
}
