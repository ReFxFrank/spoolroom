"use client";

import { Plus } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { NewProjectForm } from "./project-forms";

export function NewProjectButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <Plus className="size-[1.125rem]" aria-hidden="true" />
        New project
      </Button>
      <Sheet open={open} onOpenChange={setOpen} title="Start a project">
        {open ? <NewProjectForm /> : null}
      </Sheet>
    </>
  );
}
