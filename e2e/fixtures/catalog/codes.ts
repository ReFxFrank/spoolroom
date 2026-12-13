// Barcodes and names in the e2e catalog fixtures (bambustudio.json, ofd.json, spoolmandb.json in
// this folder). All FICTIONAL test data. Point the server at this folder with
// SPOOLROOM_CATALOG_FIXTURES=e2e/fixtures/catalog and run a catalog refresh to load it.
//
// GTINs start with 2 (GS1 restricted-circulation numbers), so they never collide with real
// products, and every one passes the GS1 check digit.

export const E2E_CATALOG = {
  /** OFD brand with 2 lines ("E2E Silk PLA": 5 colors, "E2E Tough PETG": 2 colors). */
  brand: "E2E Filaments",
  lines: { silk: "E2E Silk PLA", tough: "E2E Tough PETG" },

  /** Spool with a known format: E2E Filaments / E2E Silk PLA / "E2E Test Coral" (#F28482), 1000 g. */
  gtinKnownSpool: "2009876543213",
  /** Refill with a known format: E2E Filaments / E2E Silk PLA / "E2E Test Graphite" (#3A3A3C). */
  gtinKnownRefill: "2009876543244",
  /**
   * No spool/refill marker in the source -> format null, no conflict: the sheet shows Spool/Refill
   * once and the choice is saved with the barcode. "E2E Test Indigo".
   */
  gtinNullFormat: "2009876543220",
  /**
   * Listed on a spool AND a refill size of "E2E Test Plum" (E2E Silk PLA) -> format null and
   * formatConflict: never saved, the sheet asks Spool/Refill on every scan.
   */
  gtinFormatConflict: "2009876543275",
  /** One GTIN, two variants: "E2E Test Pearl" by E2E Filaments and by E2E Rebadge Co (choices first). */
  gtinTwoVariants: "2009876543237",
  /** E2E Filaments / E2E Tough PETG / "E2E Test Sand", spool, 1000 g, empty spool 210 g. */
  gtinPetgSpool: "2009876543268",
  /** OFD Bambu Lab size that joins BambuStudio code 99001 ("E2E Test Lagoon"), spool, 1000 g. */
  gtinBambuJoined: "2009876543251",

  /** Starts with a Bambu Lab prefix (697533703) but is in no fixture: brand guess = Bambu Lab. */
  gtinBambuPrefixUnknown: "6975337039990",
  /** In no fixture and under no known prefix: plain learn flow (prefix learning offers "2009876"). */
  gtinUnknown: "2009876543992",

  /** "Bambu Lab" / "PLA Basic" colors from bambustudio.json, searchable by name or 5-digit code. */
  bambu: [
    { code: "99001", name: "E2E Test Lagoon", hex: "#2A6F97" },
    { code: "99002", name: "E2E Test Ember", hex: "#C8553D" },
    { code: "99003", name: "E2E Test Meadow", hex: "#6A994E" },
  ],

  /** SpoolmanDB-only colors (not in OFD): added to the catalog. */
  spoolmanOnly: [
    { brand: "E2E Filaments", material: "PLA", name: "E2E Test Mint", hex: "#98D8C8" },
    { brand: "E2E Spool Works", material: "PETG", name: "E2E Test Rust", hex: "#B7410E" },
  ],
} as const;
