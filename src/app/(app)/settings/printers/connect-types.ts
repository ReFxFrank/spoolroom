// Result of the Settings > Printers Server Actions (plain module: both sides import it).

export interface PrinterSyncActionResult {
  ok: boolean;
  /** Shown to the owner (success toast, or the error next to the form). */
  message?: string;
  /** Form field the error belongs to. */
  field?: "email" | "code";
  /** PrinterSyncError reason (e.g. "tfa_required", "code_expired", "secrets_key"). */
  reason?: string;
  /** Normalized email the code went to (step 1). */
  email?: string;
  /** "Send a new code" works again from this time (epoch ms). */
  resendAfter?: number;
}
