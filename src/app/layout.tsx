import type { Metadata, Viewport } from "next";
import "./globals.css";
import { DbUsageBanner } from "@/components/ui/db-usage-banner";

export const viewport: Viewport = {
  themeColor: "#101519",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export const metadata: Metadata = {
  title: "Keel",
  description: "A research terminal for token discovery, conviction locks, outcomes, and wallet-sourced evidence.",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="keel-root">
      <body>
        <DbUsageBanner />
        {children}
      </body>
    </html>
  );
}
