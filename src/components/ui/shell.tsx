import Link from "next/link";
import type { ReactNode } from "react";

type Section = "tokens" | "fresh" | "review" | "wallets";
const NAV: { key: Section; href: string; label: string }[] = [
  { key: "tokens", href: "/", label: "Discovery" },
  { key: "fresh", href: "/fresh", label: "Fresh" },
  { key: "review", href: "/review", label: "Outcomes" },
  { key: "wallets", href: "/wallets", label: "Sources" },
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
          {updatedAt ? <span className="upd" title="This is the page render time, not market-data freshness"><i className="dot" />Rendered {updatedAt}</span> : null}
        </div>
      </header>
      <main className="wrap">{children}</main>
    </div>
  );
}
