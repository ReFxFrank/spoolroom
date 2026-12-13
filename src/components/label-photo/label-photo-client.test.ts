// The browser upload: a plain fetch to POST /api/label-photo (outside Next's Server Action queue,
// abortable by Cancel). The status action is mocked; nothing here reaches a server.
import { describe, expect, it, vi } from "vitest";

const status = vi.hoisted(() => ({ calls: 0, value: { configured: true, enabled: false, capCents: 5000, spentCents: 0, calls: 0, resetsAt: 0, lastError: null } }));
vi.mock("@/lib/label-photo/actions", () => ({
  labelPhotoStatusAction: async () => {
    status.calls++;
    return { ...status.value };
  },
}));

const { LABEL_PHOTO_UPLOAD_URL, invalidateLabelPhotoStatus, labelPhotoStatusForMount, loadLabelPhotoStatus, uploadLabelPhoto } = await import(
  "./label-photo-client"
);

const photo = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], { type: "image/jpeg" });

describe("uploadLabelPhoto", () => {
  it("posts the photo as multipart field image and returns the read", async () => {
    const result = { ok: true, result: { fields: {}, candidates: [], model: "claude-opus-5-5", estCostCents: 1 } };
    const fetcher = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const file = (init?.body as FormData).get("image") as File;
      expect(file.type).toBe("image/jpeg");
      expect(file.size).toBe(4);
      return Response.json(result);
    });
    expect(await uploadLabelPhoto(photo, undefined, fetcher as typeof fetch)).toEqual(result);
    expect(fetcher).toHaveBeenCalledWith(LABEL_PHOTO_UPLOAD_URL, expect.objectContaining({ method: "POST" }));
  });

  it("passes a server refusal through, and maps the route guards' { error } to a network error with its text", async () => {
    const refusal = { ok: false, code: "hourly_limit", message: "That's 20 label reads this hour." };
    expect(await uploadLabelPhoto(photo, undefined, (async () => Response.json(refusal)) as typeof fetch)).toEqual(refusal);
    const guard = (async () => Response.json({ error: "Not signed in." }, { status: 401 })) as typeof fetch;
    expect(await uploadLabelPhoto(photo, undefined, guard)).toEqual({ ok: false, code: "network", message: "Not signed in." });
    const junk = (async () => new Response("<html>", { status: 502 })) as typeof fetch;
    expect(await uploadLabelPhoto(photo, undefined, junk)).toMatchObject({ ok: false, code: "network" });
  });

  it("an aborted upload (Cancel) is reported as aborted, not as an error", async () => {
    const controller = new AbortController();
    const fetcher = ((_url: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      })) as typeof fetch;
    const pending = uploadLabelPhoto(photo, controller.signal, fetcher);
    controller.abort();
    expect(await pending).toEqual({ ok: false, code: "aborted", message: "" });
    expect(await uploadLabelPhoto(photo, undefined, (async () => Promise.reject(new TypeError("offline"))) as typeof fetch)).toMatchObject({
      code: "network",
    });
  });
});

describe("status cache", () => {
  it("is shared for 30 s, never trusts a cached 'blocked' status on mount, and Settings can clear it", async () => {
    invalidateLabelPhotoStatus();
    status.calls = 0;
    await loadLabelPhotoStatus();
    await loadLabelPhotoStatus();
    expect(status.calls).toBe(1);
    // Cached status says "off": a remounting button asks again (the owner may have just turned it on).
    await labelPhotoStatusForMount();
    expect(status.calls).toBe(2);
    // The owner turns it on in Settings and comes back: shown at once.
    status.value = { ...status.value, enabled: true };
    expect((await labelPhotoStatusForMount())?.enabled).toBe(true);
    const before = status.calls;
    await labelPhotoStatusForMount(); // allowed: the cache is trusted
    expect(status.calls).toBe(before);
    invalidateLabelPhotoStatus(); // Settings saved
    await loadLabelPhotoStatus();
    expect(status.calls).toBe(before + 1);
  });
});
