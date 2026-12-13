"use client";

/**
 * The picture section of a product or accessory page: the picture (lg), where it came from, and
 * the controls: "Find picture" (official, from the store page), "Take or upload a photo" (own),
 * "Use a link" (own) and "Remove my photo". Own wins over official, official over the drawing.
 */
import { Camera, ImageOff, Link2, Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useActionState, useRef, useState, type ReactNode } from "react";
import { fieldError, INITIAL_ACTION_STATE } from "@/components/forms/action-state";
import { Field, Input } from "@/components/forms/field";
import { FormMessage } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { browserDownscaleDeps, downscaleLabelPhoto } from "@/components/label-photo/downscale";
import { Button } from "@/components/ui/button";
import { findPictureAction, removeOwnPictureAction, setPictureLinkAction } from "@/lib/pictures/actions";
import { subjectFields, type PictureDetails, type PictureSubject } from "@/lib/pictures/types";

function SubjectFields({ subject }: { subject: PictureSubject }) {
  const f = subjectFields(subject);
  return (
    <>
      <input type="hidden" name="subjectKind" value={f.subjectKind} />
      <input type="hidden" name="subjectId" value={f.subjectId} />
    </>
  );
}

function sourceLine(details: PictureDetails): string {
  const own = details.own;
  if (details.shown?.source === "own") return own?.ownKind === "link" ? "Your picture (from a link)." : "Your photo.";
  if (details.shown?.source === "official") return "Official picture from the store page.";
  const off = details.official;
  if (off?.status === "pending") return "Drawing for now. SPOOLROOM is fetching the official picture in the background.";
  if (off?.status === "none") return "Drawing: the store page has no picture SPOOLROOM can use.";
  if (off?.status === "failed") return `Drawing: couldn't get the official picture${off.lastError ? ` (${off.lastError})` : ""}.`;
  return details.officialPage ? "Drawing for now." : "Drawing. Add a store link, or your own photo, for a real picture.";
}

export function PicturePanel({ subject, details, picture }: { subject: PictureSubject; details: PictureDetails; picture?: ReactNode }) {
  const router = useRouter();
  const [findState, findAction] = useActionState(findPictureAction, INITIAL_ACTION_STATE);
  const [linkState, linkAction] = useActionState(setPictureLinkAction, INITIAL_ACTION_STATE);
  const [removeState, removeAction] = useActionState(removeOwnPictureAction, INITIAL_ACTION_STATE);
  const [upload, setUpload] = useState<{ busy: boolean; message?: string; ok?: boolean }>({ busy: false });
  const [showLink, setShowLink] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const editable = subject.kind !== "catalog";

  async function onFile(file: File | undefined) {
    if (!file) return;
    setUpload({ busy: true });
    try {
      const small = await downscaleLabelPhoto(file, browserDownscaleDeps);
      if (!small.ok) {
        setUpload({ busy: false, ok: false, message: small.reason === "decode" ? "That file couldn't be opened as a photo." : "That photo is too large." });
        return;
      }
      const form = new FormData();
      const f = subjectFields(subject);
      form.set("subjectKind", f.subjectKind);
      form.set("subjectId", f.subjectId);
      form.set("image", small.blob, "photo.jpg");
      const res = await fetch("/api/pictures", { method: "POST", body: form });
      const body = (await res.json().catch(() => null)) as { ok?: boolean; message?: string } | null;
      if (!res.ok || !body?.ok) {
        setUpload({ busy: false, ok: false, message: body?.message ?? "The photo couldn't be saved. Try again." });
        return;
      }
      setUpload({ busy: false, ok: true, message: "Photo saved." });
      router.refresh();
    } catch {
      setUpload({ busy: false, ok: false, message: "The photo couldn't be sent. Check the connection and try again." });
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  return (
    <section aria-label="Picture" className="flex flex-col gap-3 sm:flex-row sm:items-start sm:gap-5">
      {picture ?? null}
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <p className="text-sm text-fg-2" data-testid="picture-source">
          {sourceLine(details)}
        </p>
        <FormMessage state={findState} />
        <FormMessage state={removeState} />
        {upload.message ? <FormMessage state={{ ok: upload.ok, message: upload.message }} /> : null}
        <div className="flex flex-wrap gap-2">
          {details.officialPage ? (
            <form action={findAction}>
              <SubjectFields subject={subject} />
              <SubmitButton variant="secondary" size="sm" pendingLabel="Looking…">
                <Search className="size-4" aria-hidden="true" />
                {details.official?.hasFile ? "Fetch again" : "Find picture"}
              </SubmitButton>
            </form>
          ) : null}
          {editable ? (
            <>
              <input
                ref={fileRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,image/avif,image/heic,image/heif"
                className="sr-only"
                aria-label="Photo file"
                data-testid="picture-file"
                onChange={(e) => void onFile(e.currentTarget.files?.[0])}
              />
              <Button size="sm" disabled={upload.busy} onClick={() => fileRef.current?.click()}>
                <Camera className="size-4" aria-hidden="true" />
                {upload.busy ? "Saving photo…" : "Take or upload a photo"}
              </Button>
              <Button size="sm" variant="ghost" aria-expanded={showLink} onClick={() => setShowLink((v) => !v)}>
                <Link2 className="size-4" aria-hidden="true" />
                Use a link
              </Button>
              {details.own ? (
                <form action={removeAction}>
                  <SubjectFields subject={subject} />
                  <SubmitButton variant="ghost" size="sm" pendingLabel="Removing…">
                    <ImageOff className="size-4" aria-hidden="true" />
                    Remove my photo
                  </SubmitButton>
                </form>
              ) : null}
            </>
          ) : null}
        </div>
        {editable && showLink ? (
          <form action={linkAction} className="flex flex-col gap-2">
            <SubjectFields subject={subject} />
            <FormMessage state={linkState} />
            <Field label="Picture or product page address" hint="https only. A page's main picture is used." error={fieldError(linkState, "url")}>
              <Input name="url" type="url" inputMode="url" autoComplete="off" placeholder="https://…" />
            </Field>
            <div>
              <SubmitButton size="sm" pendingLabel="Fetching…">
                Use this picture
              </SubmitButton>
            </div>
          </form>
        ) : null}
      </div>
    </section>
  );
}
