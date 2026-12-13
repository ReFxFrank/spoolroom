"use client";

import { Star } from "lucide-react";
import { useActionState, useEffect, useRef } from "react";
import { INITIAL_ACTION_STATE, type ActionState } from "@/components/forms/action-state";
import { Field, NumberInput } from "@/components/forms/field";
import { SubmitButton } from "@/components/forms/submit-button";
import { useToast } from "@/components/ui/toast";
import { formatGrams } from "@/lib/format";
import { daysLeftText, FORECAST_WINDOW_DAYS } from "@/lib/forecast/logic";
import { gramsLow, sealedLow, stapleRuleText } from "@/lib/shopping/logic";
import { setStapleAction } from "../actions";

type StapleFormProps = {
  productId: number;
  isStaple: boolean;
  minSealed: number | null;
  /** The rule's grams limit; null = none. */
  minGrams: number | null;
  /** The rule's days-left limit; null = none. */
  minDays: number | null;
  /** Days what is on hand lasts at the recent pace (runs-out forecast); null = not enough history. */
  daysLeft: number | null;
  sealedCount: number;
  /** Open + loaded spools. */
  inUseCount: number;
  /** Grams left on the sealed, open and loaded spools. */
  gramsOnHand: number;
  orderedCount: number;
};

/**
 * Staple rule editor with a plain explanation (the owner asked what "staple" means). A staple is a
 * filament the owner always wants on the shelf: when fewer sealed spools than "keep at least" are left,
 * fewer grams than "remind me under", or fewer days left at the recent pace than "days left under",
 * it shows under Low stock, goes on the shopping list and sends an alert. Each limit can be off
 * (sealed 0 / grams blank / days blank), not all three.
 */
export function StapleForm({
  productId,
  isStaple,
  minSealed,
  minGrams,
  minDays,
  daysLeft,
  sealedCount,
  inUseCount,
  gramsOnHand,
  orderedCount,
}: StapleFormProps) {
  const [state, formAction] = useActionState(setStapleAction, INITIAL_ACTION_STATE);
  const { toast } = useToast();
  const shown = useRef<ActionState>(INITIAL_ACTION_STATE);

  useEffect(() => {
    if (state === shown.current) return;
    shown.current = state;
    if (state.message) toast(state.message, { tone: state.ok ? "success" : "error" });
  }, [state, toast]);

  const rule = { minSealed: minSealed ?? 1, minGrams, minDays };
  const lowSealed = isStaple && sealedLow({ sealed: sealedCount, minSealed: rule.minSealed });
  const lowGrams = isStaple && gramsLow({ remainingG: gramsOnHand, minGrams: rule.minGrams });
  const lowDays = isStaple && rule.minDays !== null && daysLeft !== null && daysLeft < rule.minDays;
  const now = [
    `${sealedCount} sealed`,
    inUseCount > 0 ? `${inUseCount} in use` : null,
    `${formatGrams(gramsOnHand)} on hand`,
    daysLeft !== null ? daysLeftText(daysLeft) : null,
    orderedCount > 0 ? `${orderedCount} on order` : null,
  ].filter(Boolean);

  return (
    <form action={formAction} className="flex flex-col gap-3" data-testid="staple-form">
      <input type="hidden" name="id" value={productId} />
      <div className="flex items-start gap-3">
        <Star
          className={isStaple ? "mt-0.5 size-5 shrink-0 fill-current text-warning" : "mt-0.5 size-5 shrink-0 text-fg-muted"}
          aria-hidden="true"
        />
        <div className="min-w-0">
          <h2 className="section-title">{isStaple ? "Staple" : "Not a staple"}</h2>
          <p className="muted mt-0.5 text-sm leading-relaxed">
            A staple is a filament you always want on the shelf. When it runs low, SPOOLROOM shows it under Low
            stock, puts it on the shopping list and sends an alert.
          </p>
          {isStaple ? (
            <p className="mt-1 text-sm text-fg" data-testid="staple-rule">
              {stapleRuleText(rule)}.
            </p>
          ) : null}
          {isStaple ? (
            <p className="muted mt-1 text-sm tabular" data-testid="staple-now">
              {lowSealed || lowGrams || lowDays ? <span className="font-medium text-fg">Low now: </span> : "Now: "}
              {now.join(" · ")}
              {lowGrams && rule.minGrams !== null ? ` (under ${formatGrams(rule.minGrams)})` : null}
            </p>
          ) : null}
        </div>
      </div>

      {isStaple ? (
        <>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Keep at least" hint="0 = off" error={state.fieldErrors?.minSealed}>
              <NumberInput
                key={`s${rule.minSealed}`}
                name="minSealed"
                inputMode="numeric"
                unit="sealed"
                defaultValue={String(rule.minSealed)}
              />
            </Field>
            <Field label="Remind me under" hint="Blank = off" error={state.fieldErrors?.minGrams}>
              <NumberInput
                key={`g${rule.minGrams ?? ""}`}
                name="minGrams"
                inputMode="decimal"
                unit="g"
                placeholder="500"
                defaultValue={rule.minGrams === null ? "" : String(rule.minGrams)}
              />
            </Field>
            <Field label="Days left under" hint="Blank = off" error={state.fieldErrors?.minDays}>
              <NumberInput
                key={`d${rule.minDays ?? ""}`}
                name="minDays"
                inputMode="numeric"
                unit="days"
                placeholder="14"
                defaultValue={rule.minDays === null ? "" : String(rule.minDays)}
              />
            </Field>
          </div>
          <p className="field-hint -mt-1">
            Grams count what is left on sealed, open and loaded spools, the same figures as Inventory. Days left use how
            fast you used it in the last {FORECAST_WINDOW_DAYS} days; until there are 2 weeks and 50 g of use, that limit
            waits. Spools on order don&apos;t count as on hand; while they cover what is missing, it stays off the
            shopping list.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <SubmitButton name="staple" value="1" variant="secondary" size="sm">
              Save
            </SubmitButton>
            <SubmitButton name="staple" value="0" variant="ghost" size="sm" pendingLabel="Saving…">
              Remove staple
            </SubmitButton>
          </div>
        </>
      ) : (
        <SubmitButton name="staple" value="1" variant="secondary" size="block" pendingLabel="Saving…">
          <Star className="size-4" aria-hidden="true" />
          Mark as staple
        </SubmitButton>
      )}

      {!state.ok && state.message ? (
        <p role="alert" className="field-error">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}
