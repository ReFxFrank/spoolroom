"use client";

import { useId, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { dispatchManualScan } from "./flow-logic";

/**
 * "Type a code" on the /scan page: the digits under a barcode, a Code 128 / QR text or a spool ID
 * ("S-0042"). It runs through the same scan flow as the camera, so a known code opens the confirm
 * sheet, an unknown one the learn sheet, and a spool ID its page.
 */
export function ManualCodeEntry() {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<"numeric" | "text">("numeric");
  const id = `manual-code-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = text.trim();
    if (!value) {
      setError("Type the code first.");
      return;
    }
    setError(null);
    dispatchManualScan(value);
    setText("");
  }

  return (
    <form onSubmit={handleSubmit} noValidate aria-label="Type a code">
      <Field label="Code" htmlFor={id} hint="Digits under the barcode, or a spool ID like S-0042." error={error}>
        <div className="flex flex-wrap gap-2">
          <Input
            id={id}
            name="code"
            value={text}
            onChange={(e) => setText(e.target.value)}
            inputMode={mode}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="characters"
            spellCheck={false}
            enterKeyHint="search"
            className="min-w-32 flex-1"
          />
          <Button
            variant="secondary"
            className="shrink-0"
            aria-label={mode === "numeric" ? "Switch to letters keyboard" : "Switch to number keypad"}
            onClick={() => setMode((m) => (m === "numeric" ? "text" : "numeric"))}
          >
            {mode === "numeric" ? "ABC" : "123"}
          </Button>
          <Button type="submit" variant="primary" className="max-lg:w-full">
            Look up code
          </Button>
        </div>
      </Field>
    </form>
  );
}
