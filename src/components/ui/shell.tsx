import Link from "next/link";
import type { ReactNode } from "react";

type Section = "tokens" | "fresh" | "review" | "wallets" | "figures" | "pro-stats" | "quality" | "omega";
// Omega Score is the home page. Every earlier Keel page lives unchanged under the Keel section.
const KEEL_NAV: { key: Section; href: string; label: string }[] = [
  { key: "tokens", href: "/keel", label: "Tokens" },
  { key: "fresh", href: "/fresh", label: "Fresh Tokens" },
  { key: "review", href: "/review", label: "Review" },
  { key: "pro-stats", href: "/pro-stats", label: "PRO Stats" },
  { key: "quality", href: "/research/buyer-quality", label: "Buyer Quality" },
  { key: "wallets", href: "/wallets", label: "Wallets" },
  { key: "figures", href: "/figures", label: "Public Figures" },
];

export function Shell({ current, children, updatedAt }: { current: Section | null; children: ReactNode; updatedAt?: string }) {
  const omega = current === "omega";
  const inKeel = current != null && !omega;
  return (
    <div className={omega ? "app app-omega" : "app"}>
      <header className="top">
        <div className="top-in">
          <Link href="/" className="logo" aria-label="Omega Score home">
            <span className="logo-mark" aria-hidden>Ω</span>omega
          </Link>
          <nav className="nav" aria-label="Main">
            <Link href="/" className={omega ? "on" : undefined} aria-current={omega ? "page" : undefined}>Omega Score</Link>
            <Link href="/keel" className={inKeel ? "on" : undefined}>Keel</Link>
          </nav>
          {updatedAt ? <span className="upd" title="Data as of (IST)"><i className="dot" />{updatedAt}</span> : null}
        </div>
        {omega ? null : (
          <div className="top-sub">
            <nav className="nav subnav" aria-label="Keel">
              {KEEL_NAV.map((n) => (
                <Link key={n.key} href={n.href} className={n.key === current ? "on" : undefined} aria-current={n.key === current ? "page" : undefined}>
                  {n.label}
                </Link>
              ))}
            </nav>
          </div>
        )}
      </header>
      <main className="wrap">{children}</main>
    </div>
  );
}
