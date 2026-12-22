"use client";

/**
 * On or off, at once. For a choice that is saved with a form, use a check box.
 *
 * Name it with `labelledBy` (the id of the text next to it) or `label`.
 */
export function Switch({
  checked,
  onChange,
  label,
  labelledBy,
  describedBy,
  disabled,
  testId,
}: {
  checked: boolean;
  onChange: (on: boolean) => void;
  label?: string;
  labelledBy?: string;
  describedBy?: string;
  disabled?: boolean;
  testId?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      data-testid={testId}
      className="switch"
    >
      <span className="switch-track" aria-hidden="true" />
    </button>
  );
}
