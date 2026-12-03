import type { Metadata, Viewport } from "next";
import { HealthBanner } from "@/components/health-banner";
import "./globals.css";

export const viewport: Viewport = {
  themeColor: "#f5f8f8",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export const metadata: Metadata = {
  title: "Keel · Tracked tokens",
  description: "Keel token tracker with Conf80 locks",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="bg-paper">
      <body className="font-sans">
        <HealthBanner />
        <main className="k-main">{children}</main>
      </body>
    </html>
  );
}
