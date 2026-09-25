import type { ReactNode } from "react";
import { IBM_Plex_Sans, IBM_Plex_Mono } from "next/font/google";
import "./globals.css";

const plexSans = IBM_Plex_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-plex-sans",
  display: "swap",
});

const plexMono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500"],
  variable: "--font-plex-mono",
  display: "swap",
});

// Rendered per request so the middleware's CSP nonce lands on every script tag
// (a static prerender would carry no nonce and the strict policy would block the app).
// Privy is NOT mounted here: it lives in a lazy second React root
// (lib/privy-service.ts), so the page loads without its bundle.
export const dynamic = "force-dynamic";

export const metadata = {
  title: "God's Eye View Prediction Market",
  description: "Bet on the real world, resolved from free public data.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${plexSans.variable} ${plexMono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
