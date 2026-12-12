import Link from "next/link";
import type { ReactNode } from "react";

type Section = "tokens" | "fresh" | "review" | "wallets" | "figures" | "pro-stats" | "quality" | "omega";
const NAV: { key: Section; href: string; label: string }[] = [
  { key: "tokens", href: "/", label: "Tokens" },
  { key: "omega", href: "/omega", label: "Omega Score" },
  { key: "fresh", href: "/fresh", label: "Fresh Tokens" },
  { key: "review", href: "/review", label: "Review" },
  { key: "pro-stats", href: "/pro-stats", label: "PRO Stats" },
  { key: "quality", href: "/research/buyer-quality", label: "Buyer Quality" },
  { key: "wallets", href: "/wallets", label: "Wallets" },
  { key: "figures", href: "/figures", label: "Public Figures" },
];

export function Shell({ current, children, updatedAt }: { current: Section | null; children: ReactNode; updatedAt?: string }) {
  return (
    <div className="app">
      <header className="top">
        <div className="top-in">
          <Link href="/" className="logo" aria-label="Keel home">
            <span className="logo-mark" aria-hidden>K</span>keel
          </Link>
          <nav className="nav" aria-label="Main">
            {NAV.map((n) => (
              <Link key={n.key} href={n.href} className={n.key === current ? "on" : undefined} aria-current={n.key === current ? "page" : undefined}>
                {n.label}
              </Link>
            ))}
          </nav>
          {updatedAt ? <span className="upd" title="Data as of (IST)"><i className="dot" />{updatedAt}</span> : null}
        </div>
      </header>
      <main className="wrap">{children}</main>
    </div>
  );
}
