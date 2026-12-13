import fs from "node:fs";
import path from "node:path";
import { expect, type Locator, type Page } from "@playwright/test";
import { LABEL_FAKE_DIR, LABEL_PHOTO_FIXTURE_DIR } from "../env.mjs";

// Helpers for the Phase 4 label photo specs.
//
// The e2e server reads labels with the fake reader (SPOOLROOM_LABEL_PARSE_FAKE=LABEL_FAKE_DIR, set
// by e2e/start-server.mjs). It answers from <dir>/<sha256 of the uploaded bytes>.json, else
// <dir>/default.json. The browser re-encodes every photo to JPEG before upload, so the hash isn't
// known ahead: specs choose the next answer by copying a canned file over default.json. The fake
// reads the file on every call, so the swap applies at once. Everything in e2e/fixtures/label-photo
// is fictional.

/** The canned answers in e2e/fixtures/label-photo. */
export type LabelAnswer = "bambu-ember" | "bambu-line-only" | "bambu-lagoon-learn" | "third-party" | "refusal" | "max-tokens" | "unreadable";

/** Makes `answer` what the fake reader returns for the next reads. */
export function setLabelAnswer(answer: LabelAnswer): void {
  const from = path.join(LABEL_PHOTO_FIXTURE_DIR, `${answer}.json`);
  if (!fs.existsSync(LABEL_FAKE_DIR)) {
    throw new Error(`${LABEL_FAKE_DIR} is missing: is the e2e server running from e2e/start-server.mjs?`);
  }
  // Write then rename, so a read never sees a half-written file.
  const tmp = path.join(LABEL_FAKE_DIR, `default.json.${process.pid}.tmp`);
  fs.copyFileSync(from, tmp);
  fs.renameSync(tmp, path.join(LABEL_FAKE_DIR, "default.json"));
}

/** The fictional test photos (PNG). Their content doesn't matter to the fake; they must decode. */
export const PHOTOS = {
  bambu: path.join(LABEL_PHOTO_FIXTURE_DIR, "label-bambu.png"),
  thirdParty: path.join(LABEL_PHOTO_FIXTURE_DIR, "label-third-party.png"),
  blurry: path.join(LABEL_PHOTO_FIXTURE_DIR, "label-blurry.png"),
} as const;

/** The label photo sheet (any phase): a dialog holding the reading, error or review body. */
export function labelSheet(page: Page): Locator {
  return page
    .getByRole("dialog")
    .filter({
      has: page.locator(
        '[data-testid="label-photo-reading"], [data-testid="label-photo-error"], [data-testid="label-review"], [data-testid="label-review-confirm"], [data-testid="label-review-search"]',
      ),
    })
    .last();
}

/** Closes the label photo sheet with its header's Close (X), in any phase. */
export async function closeLabelSheet(page: Page): Promise<void> {
  const sheet = labelSheet(page);
  await sheet.getByRole("button", { name: "Close", exact: true }).first().click();
  await expect(sheet).toHaveCount(0);
}

/** The review body (fields + candidates). */
export function labelReview(page: Page): Locator {
  return page.getByTestId("label-review");
}

/**
 * "Takes" a photo with the photo button in `scope`: the camera input gets the file, as iOS hands
 * it over after the shutter. Waits until the read has finished (review or error shown).
 */
export async function takeLabelPhoto(page: Page, scope: Locator | Page, file: string = PHOTOS.bambu): Promise<void> {
  const button = scope.getByTestId("label-photo-button");
  await expect(button).toBeEnabled();
  await scope.getByTestId("label-photo-input").setInputFiles(file);
  await expect(page.getByTestId("label-review").or(page.getByTestId("label-photo-error"))).toBeVisible({ timeout: 15_000 });
}

/** One field's input in the review. */
export function labelField(page: Page, name: string): Locator {
  return page.getByTestId(`label-field-${name}`);
}

const BADGE_TEXT = {
  High: ", confidence High",
  Check: ", confidence Check",
  "Not found": ", Not found",
  Edited: ", Edited",
} as const;

export type Badge = keyof typeof BADGE_TEXT;

/**
 * Asserts a review field's confidence badge. The field's <label> holds its name and the pill, with
 * a screen-reader prefix: "Brand, confidence High", "Hex on the label, Not found", "Line, Edited".
 */
export async function expectBadge(page: Page, fieldLabel: string, badge: Badge): Promise<void> {
  const escaped = fieldLabel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const label = labelReview(page).locator("label").filter({ hasText: new RegExp(`^${escaped},`) });
  await expect(label).toHaveCount(1);
  await expect(label).toHaveText(`${fieldLabel}${BADGE_TEXT[badge]}`);
}
