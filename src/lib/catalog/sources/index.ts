import "server-only";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { CatalogRecord, CatalogSource } from "@/lib/catalog/types";
import { BAMBUSTUDIO_URL, parseBambuStudio } from "./bambustudio";
import { conditionalGet, maybeGunzip, parseJsonBody } from "./fetch";
import { mergeCatalog } from "./merge";
import { OFD_ALL_URL, OFD_INDEX_URL, parseOfd } from "./ofd";
import { parseSpoolmanDb, SPOOLMANDB_URL } from "./spoolmandb";

// Catalog sources: what each one is, how to fetch it politely, how to parse it, and how to merge
// them. Server-only. The refresher (src/lib/catalog/refresh) stores the results.

export { mergeCatalog };

export interface SourceMeta {
  source: CatalogSource;
  label: string;
  url: string;
  homepage: string;
  license: string;
  attribution: string;
}

export const SOURCE_META: Record<CatalogSource, SourceMeta> = {
  bambustudio: {
    source: "bambustudio",
    label: "Bambu Lab (BambuStudio color table)",
    url: BAMBUSTUDIO_URL,
    homepage: "https://github.com/bambulab/BambuStudio",
    license: "AGPL-3.0 (facts only; the file is fetched at runtime, not redistributed)",
    attribution:
      "Bambu Lab line, color name, 5-digit color code, filament id and store hex from the BambuStudio filament color table (github.com/bambulab/BambuStudio, AGPL-3.0). The hex is Bambu's store color, not the AMS value.",
  },
  ofd: {
    source: "ofd",
    label: "Open Filament Database",
    url: OFD_ALL_URL,
    homepage: "https://openfilamentdatabase.org",
    license: "MIT",
    attribution:
      "Filament data from the Open Filament Database (https://openfilamentdatabase.org). Copyright © 2025 SimplyPrint ApS and the Open Filament Database contributors. Missing or wrong filament? Add it at https://openfilamentdatabase.org",
  },
  spoolmandb: {
    source: "spoolmandb",
    label: "SpoolmanDB",
    url: SPOOLMANDB_URL,
    homepage: "https://github.com/Donkie/SpoolmanDB",
    license: "MIT",
    attribution:
      "Filament data from SpoolmanDB (https://github.com/Donkie/SpoolmanDB), Copyright (c) 2024 Donkie. Community data: colors may be sampled from product photos.",
  },
};

export interface SourcePrev {
  etag: string | null;
  lastModified: string | null;
  version: string | null;
}

export interface SourceFetchResult {
  source: CatalogSource;
  notModified: boolean;
  version: string | null;
  etag: string | null;
  lastModified: string | null;
  /** Empty when notModified. */
  records: CatalogRecord[];
  warnings: string[];
}

export interface FetchSourceOptions {
  fetchImpl?: typeof fetch;
  /** Read <fixtureDir>/<source>.json instead of the network (e2e). */
  fixtureDir?: string | null;
  signal?: AbortSignal;
  /** Overrides the 60 s timeout (tests). */
  timeoutMs?: number;
}

/** Pure: turns a source's payload (already JSON-parsed, decompressed) into records. Throws on a wrong top-level shape. */
export function parseSource(source: CatalogSource, payload: unknown): { records: CatalogRecord[]; warnings: string[] } {
  switch (source) {
    case "bambustudio":
      return parseBambuStudio(payload);
    case "ofd":
      return parseOfd(payload);
    case "spoolmandb":
      return parseSpoolmanDb(payload);
  }
}

const ofdIndexSchema = z.object({ version: z.string().optional(), commit: z.string().optional() }).loose();

/** "2026.12.11@515062a" from OFD's index.json, or null. */
function ofdVersion(index: unknown): string | null {
  const r = ofdIndexSchema.safeParse(index);
  if (!r.success) return null;
  const v = r.data.version?.trim();
  const c = r.data.commit?.trim();
  if (v && c && /^[0-9a-f]{7,40}$/i.test(c)) return `${v}@${c.slice(0, 7)}`;
  return v || null;
}

async function fetchFixture(source: CatalogSource, prev: SourcePrev | null, dir: string): Promise<SourceFetchResult> {
  // turbopackIgnore: the folder is only known at runtime. Without it Turbopack traces every *.json
  // of the repo (the fictional fixtures, tsconfig, package.json) into .next/standalone.
  const file = path.join(/* turbopackIgnore: true */ dir, `${source}.json`);
  let body: Buffer;
  try {
    body = await readFile(/* turbopackIgnore: true */ file);
  } catch {
    return {
      source,
      notModified: false,
      version: null,
      etag: null,
      lastModified: null,
      records: [],
      warnings: [`${source}: fixture file ${source}.json not found in the fixture directory.`],
    };
  }
  const hash = createHash("sha256").update(body).digest("hex").slice(0, 16);
  const etag = `"fixture-${hash}"`;
  const version = `fixture-${hash}`;
  if (prev?.etag === etag) return { source, notModified: true, version: prev.version ?? version, etag, lastModified: null, records: [], warnings: [] };
  const { records, warnings } = parseSource(source, parseJsonBody(body, source));
  return { source, notModified: false, version, etag, lastModified: null, records, warnings };
}

/**
 * Fetches one source with a conditional GET and parses it. notModified -> no records (keep the
 * stored rows). Network, HTTP and format errors throw an Error whose message is safe to store
 * and show (host + status, no secrets, no bodies).
 */
export async function fetchSource(source: CatalogSource, prev: SourcePrev | null, opts: FetchSourceOptions = {}): Promise<SourceFetchResult> {
  if (opts.fixtureDir) return fetchFixture(source, prev, opts.fixtureDir);
  const common = { fetchImpl: opts.fetchImpl, signal: opts.signal, timeoutMs: opts.timeoutMs, label: source };
  const warnings: string[] = [];
  let version: string | null = null;

  if (source === "ofd") {
    // One small extra GET for the dataset version; if it matches what we imported, skip the 3.5 MB file.
    try {
      const idx = await conditionalGet(OFD_INDEX_URL, null, { ...common, maxBytes: 1024 * 1024 });
      if (!idx.notModified) version = ofdVersion(parseJsonBody(idx.body, source));
    } catch (e) {
      if (opts.signal?.aborted) throw e;
      warnings.push(`ofd: could not read the dataset version (${e instanceof Error ? e.message : "unknown error"}).`);
    }
    if (version && prev?.version === version && (prev.etag || prev.lastModified)) {
      return { source, notModified: true, version, etag: prev.etag, lastModified: prev.lastModified, records: [], warnings };
    }
  }

  const url = SOURCE_META[source].url;
  const res = await conditionalGet(url, prev, common);
  if (res.notModified) {
    return {
      source,
      notModified: true,
      version: version ?? prev?.version ?? res.etag ?? res.lastModified,
      etag: res.etag,
      lastModified: res.lastModified,
      records: [],
      warnings,
    };
  }
  const body = await maybeGunzip(res.body, source);
  const parsed = parseSource(source, parseJsonBody(body, source));
  return {
    source,
    notModified: false,
    version: version ?? res.etag ?? res.lastModified,
    etag: res.etag,
    lastModified: res.lastModified,
    records: parsed.records,
    warnings: [...warnings, ...parsed.warnings],
  };
}
