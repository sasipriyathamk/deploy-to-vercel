import Link from "next/link";
import type { ReactNode } from "react";

export function AppNav({ current, children }: { current: "tokens" | "wallets" | "locks" | "intel" | "logs"; children?: ReactNode }) {
  return (
    <nav className="k-nav" aria-label="Main">
      <Link className={`k-btn${current === "tokens" ? " k-nav-on" : ""}`} href="/">Tokens</Link>
      <a className={`k-btn${current === "intel" ? " k-nav-on" : ""}`} href="/intel">Keel Intel</a>
      <a className={`k-btn${current === "wallets" ? " k-nav-on" : ""}`} href="/wallets">Wallets</a>
      <Link className={`k-btn${current === "logs" || current === "locks" ? " k-nav-on" : ""}`} href="/logs">Logs</Link>
      {children}
    </nav>
  );
}

