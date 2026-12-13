import { describe, expect, it } from "vitest";
import {
  actionFail,
  actionOk,
  fieldError,
  fieldValue,
  formValues,
  INITIAL_ACTION_STATE,
  issuesToFieldErrors,
} from "./action-state";
import { hexDraftStatus, hexSubmitValue, normalizeHexInput, uppercaseHexDraft } from "./hex";

describe("normalizeHexInput", () => {
  it("accepts 6-digit hex with or without # and uppercases it", () => {
    expect(normalizeHexInput("#00ae42")).toBe("#00AE42");
    expect(normalizeHexInput("00AE42")).toBe("#00AE42");
    expect(normalizeHexInput("  #00ae42 ")).toBe("#00AE42");
  });

  it("expands 3-digit shorthand", () => {
    expect(normalizeHexInput("#0a4")).toBe("#00AA44");
  });

  it("rejects empty, malformed and alpha values", () => {
    expect(normalizeHexInput("")).toBeNull();
    expect(normalizeHexInput(null)).toBeNull();
    expect(normalizeHexInput("#12345")).toBeNull();
    expect(normalizeHexInput("#GGGGGG")).toBeNull();
    expect(normalizeHexInput("#00AE42FF")).toBeNull();
    expect(normalizeHexInput("jade")).toBeNull();
  });
});

describe("hex draft helpers", () => {
  it("classifies drafts", () => {
    expect(hexDraftStatus("")).toBe("empty");
    expect(hexDraftStatus("  ")).toBe("empty");
    expect(hexDraftStatus("#00AE42")).toBe("valid");
    expect(hexDraftStatus("#00AE4")).toBe("invalid");
  });

  it("uppercases, strips spaces and caps length while typing", () => {
    expect(uppercaseHexDraft("#00 ae42")).toBe("#00AE42");
    expect(uppercaseHexDraft("#00ae42ff")).toBe("#00AE42");
  });

  it("submits normalized, empty or the raw invalid text", () => {
    expect(hexSubmitValue("00ae42")).toBe("#00AE42");
    expect(hexSubmitValue("")).toBe("");
    expect(hexSubmitValue(" #12 ")).toBe("#12");
  });
});

describe("action state helpers", () => {
  it("reads field errors and echoed values", () => {
    const state = actionFail("Check the highlighted fields.", { name: "Required" }, { name: "" });
    expect(state.ok).toBe(false);
    expect(fieldError(state, "name")).toBe("Required");
    expect(fieldError(state, "other")).toBeUndefined();
    expect(fieldValue(state, "name")).toBe("");
    expect(fieldError(INITIAL_ACTION_STATE, "name")).toBeUndefined();
    expect(fieldError(null, "name")).toBeUndefined();
  });

  it("omits empty fieldErrors and builds ok states", () => {
    expect(actionFail("Nope", {})).toEqual({ ok: false, message: "Nope" });
    expect(actionOk()).toEqual({ ok: true });
    expect(actionOk("Saved")).toEqual({ ok: true, message: "Saved" });
  });

  it("collects string form values, joins repeats and skips files and React internals", () => {
    const fd = new FormData();
    fd.append("name", "Polymaker");
    fd.append("tag", "a");
    fd.append("tag", "b");
    fd.append("$ACTION_ID_abc", "");
    fd.append("photo", new Blob(["x"]), "x.png");
    expect(formValues(fd)).toEqual({ name: "Polymaker", tag: "a,b" });
  });

  it("maps zod-style issues to the first message per top-level field", () => {
    const errors = issuesToFieldErrors({
      issues: [
        { path: ["name"], message: "Required" },
        { path: ["name"], message: "Too long" },
        { path: ["spools", 0, "price"], message: "Bad price" },
        { path: [], message: "Form-level" },
      ],
    });
    expect(errors).toEqual({ name: "Required", spools: "Bad price", _form: "Form-level" });
  });
});
