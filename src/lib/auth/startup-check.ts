// Node-only startup gate, imported dynamically by src/instrumentation.ts.
import { validateProductionConfig, type AuthEnv } from "./config";

/**
 * Logs a loud error and exits the process when the production config would break passkeys,
 * cookies or the Origin check. A thrown error in register() alone is not enough: Next keeps the
 * port open and answers every request with 500. Exiting makes the container fail its start (and
 * the deploy's health check) with the reason at the top of `docker logs`.
 */
export function assertProductionConfig(env: AuthEnv = process.env): void {
  const problems = validateProductionConfig(env);
  if (problems.length === 0) return;
  const banner = "=".repeat(72);
  console.error(
    [banner, "SPOOLROOM: invalid configuration, refusing to start.", ...problems.map((p) => `  - ${p}`), banner].join("\n"),
  );
  process.exit(1);
}
