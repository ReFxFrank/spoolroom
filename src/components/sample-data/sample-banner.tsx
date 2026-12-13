import { FlaskConical } from "lucide-react";
import { RemoveSampleForm } from "./sample-data-forms";

/** Home, while sample data is present: what you're looking at, and the way out. */
export function SampleBanner({ isOwner, askOwner }: { isOwner: boolean; askOwner: string }) {
  return (
    <section
      aria-label="Sample data"
      data-testid="sample-banner"
      className="surface mb-4 flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between lg:mb-5"
    >
      <div className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-sunken text-fg-muted">
          <FlaskConical className="size-[1.125rem]" aria-hidden="true" />
        </span>
        <div>
          <p className="text-sm font-semibold text-fg">You&apos;re looking at sample data.</p>
          <p className="muted mt-0.5 text-sm leading-relaxed">
            {isOwner
              ? "Everything here is made up so you can try every screen. Removing it takes out only the sample rows, never anything you add."
              : `Everything here is made up so you can try every screen. ${askOwner}`}
          </p>
        </div>
      </div>
      {isOwner ? <RemoveSampleForm /> : null}
    </section>
  );
}
