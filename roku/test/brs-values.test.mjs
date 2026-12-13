/**
 * Runs test/brs/values_test.brs together with the channel's values.brs in the
 * off-device BrightScript interpreter (@rokucommunity/brs), so the pure helpers
 * are executed, not just compiled. SceneGraph rendering is not covered here.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("values.brs helpers behave as expected in BrightScript", () => {
  const cli = path.join(ROOT, "node_modules", "@rokucommunity", "brs", "bin", "cli.js");
  const run = spawnSync(process.execPath, [cli, "--no-color", "src/components/common/values.brs", "test/brs/values_test.brs"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  const output = `${run.stdout}${run.stderr}`.trim();
  assert.equal(run.status, 0, output);
  assert.match(output, /^PASS \d+$/m, output);
  assert.doesNotMatch(output, /FAIL/, output);
});
