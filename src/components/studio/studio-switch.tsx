"use client";

import { useId, useSyncExternalStore } from "react";
import { Switch } from "@/components/ui/switch";
import { STUDIO_CHOICE_EVENT, chooseStudio, studioChosen, studioPossible } from "./choice";

function subscribe(changed: () => void): () => void {
  window.addEventListener(STUDIO_CHOICE_EVENT, changed);
  // Another tab.
  window.addEventListener("storage", changed);
  return () => {
    window.removeEventListener(STUDIO_CHOICE_EVENT, changed);
    window.removeEventListener("storage", changed);
  };
}

/** Settings: 3D spools or drawn ones, on this device. */
export function StudioSwitch() {
  const possible = useSyncExternalStore(subscribe, studioPossible, () => true);
  const chosen = useSyncExternalStore(subscribe, studioChosen, () => true);
  const label = useId();
  const text = useId();
  return (
    <div className="row" data-testid="studio-switch">
      <div className="min-w-0 flex-1">
        <p id={label} className="row-title">
          3D spools on this device
        </p>
        <p id={text} className="row-sub">
          {possible ? "Off shows drawn ones. They look the same but stand still, and save battery." : "This browser can’t show them, so you see drawn ones."}
        </p>
      </div>
      <Switch checked={possible && chosen} disabled={!possible} onChange={chooseStudio} labelledBy={label} describedBy={text} />
    </div>
  );
}
