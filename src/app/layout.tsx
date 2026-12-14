import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { AppUpdater } from "@/components/pwa/app-freshness";
import { ServiceWorkerRegistration } from "@/components/pwa/service-worker-registration";
import "./globals.css";

/*
 * Geist Sans for UI, Geist Mono (tabular figures) for spool IDs, hex codes and
 * weights. A bundled face rather than the system stack: the app is used on an
 * iPhone and on a Windows desktop, and Geist looks the same on both, where the
 * system stack would swap SF Pro for Segoe UI.
 */
const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

/** Matches --canvas in globals.css so the status bar blends with the page. */
const THEME_LIGHT = "#f6f6f4";
const THEME_DARK = "#0f0f11";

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
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} antialiased`}>
      <body>
        <ServiceWorkerRegistration>{children}</ServiceWorkerRegistration>
        {/* A new deploy takes effect by itself: reloads at a safe moment (no typing, no open sheet). */}
        <AppUpdater />
      </body>
    </html>
  );
}
