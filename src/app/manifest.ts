import type { MetadataRoute } from "next";

/** Light canvas (--canvas in globals.css); the layout adds a dark theme-color for dark mode. */
const BACKGROUND = "#f6f6f4";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "Spoolroom",
    short_name: "Spoolroom",
    description: "Filament spool inventory: scan, track and reorder.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "any",
    background_color: BACKGROUND,
    theme_color: BACKGROUND,
    categories: ["productivity", "utilities"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    shortcuts: [
      {
        name: "Scan",
        short_name: "Scan",
        description: "Scan a box barcode, QR code or spool label",
        url: "/scan",
        icons: [{ src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }],
      },
      {
        name: "Inventory",
        short_name: "Inventory",
        description: "Browse spools on hand",
        url: "/inventory",
        icons: [{ src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }],
      },
    ],
  };
}
