import { RemoveSampleForm } from "./sample-data-forms";

/** Home, while sample data is present: what this is, and the way out. */
export function SampleBanner({ isOwner, askOwner }: { isOwner: boolean; askOwner: string }) {
  return (
    <section aria-label="Sample data" data-testid="sample-banner" className="home-sample">
      <div className="min-w-0">
        <p className="home-strong">You&apos;re looking at sample data.</p>
        <p className="caption">
          {isOwner
            ? "Everything here is made up so you can try every screen. Removing it takes out only the sample rows, never anything you add."
            : `Everything here is made up so you can try every screen. ${askOwner}`}
        </p>
      </div>
      {isOwner ? <RemoveSampleForm /> : null}
    </section>
  );
}
