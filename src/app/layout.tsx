import type { Metadata, Viewport } from "next";
import "@fontsource-variable/inter/index.css";
import "@fontsource-variable/manrope/index.css";
import "./globals.css";
import "./desk.css";
import { AppNavigation } from "@/components/ui/app-navigation";
import { DbUsageBanner } from "@/components/ui/db-usage-banner";

export const viewport: Viewport = {
  themeColor: "#0c0e12",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export const metadata: Metadata = {
  title: "Keel",
  description: "Keel tokens, locks, Intel and wallets",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <DbUsageBanner />
        <AppNavigation />
        {children}
      </body>
    </html>
  );
}
