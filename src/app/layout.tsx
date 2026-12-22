import type { Metadata, Viewport } from "next";
import { Mona_Sans } from "next/font/google";
import { AppUpdater } from "@/components/pwa/app-freshness";
import { ServiceWorkerRegistration } from "@/components/pwa/service-worker-registration";
import { StudioSprite } from "@/components/studio/sketch";
import "./globals.css";

/*
 * Mona Sans, one variable face for everything: the width axis makes the one big number of a screen
 * wide (font-stretch 116 %) without a second family. Bundled at build time rather than the system
 * stack: the app is used on phones and desktops of every kind and should look the same on all of them.
 */
const mona = Mona_Sans({
  variable: "--font-mona",
  subsets: ["latin"],
  axes: ["wdth"],
});

/** Matches --canvas in globals.css so the status bar blends with the page. */
const THEME_LIGHT = "#e4e5e5";
const THEME_DARK = "#171818";

export const metadata: Metadata = {
  title: { default: "Spoolroom", template: "%s · Spoolroom" },
  description: "Filament spool inventory: scan, track and reorder.",
  applicationName: "Spoolroom",
  // Private single-user app: keep it out of search engines.
  robots: { index: false, follow: false },
  formatDetection: { telephone: false, email: false, address: false },
  appleWebApp: {
    capable: true,
    title: "Spoolroom",
    // "default" keeps status-bar text legible in both light and dark themes.
    statusBarStyle: "default",
  },
  icons: {
    icon: [{ url: "/icons/icon-192.png", type: "image/png", sizes: "192x192" }],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180" }],
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: THEME_LIGHT },
    { media: "(prefers-color-scheme: dark)", color: THEME_DARK },
  ],
  colorScheme: "light dark",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${mona.variable} antialiased`}>
      <body>
        {/* The parts every drawn spool shares. */}
        <StudioSprite />
        <ServiceWorkerRegistration>{children}</ServiceWorkerRegistration>
        {/* A new deploy takes effect by itself: reloads at a safe moment (no typing, no open sheet). */}
        <AppUpdater />
      </body>
    </html>
  );
}
