import { execFileSync } from "node:child_process";
import path from "node:path";
import { ROOT_DIR } from "./env.mjs";

/**
 * Renders the fake-camera clips (skips the ones already up to date). Runs the generator in its own
 * Node process so the zxing-wasm writer and reader never load into the test runner.
 */
export default function globalSetup(): void {
  execFileSync(process.execPath, [path.join(ROOT_DIR, "scripts", "gen-test-videos.mjs")], {
    cwd: ROOT_DIR,
    stdio: "inherit",
  });
}
