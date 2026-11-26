import type { ReactNode } from "react";

export function AppNav({ current, children }: { current: "tokens" | "wallets"; children?: ReactNode }) {
  return (
    <nav className="k-nav" aria-label="Main">
      <a className={`k-btn${current === "tokens" ? " k-nav-on" : ""}`} href="/">Tokens</a>
      <a className={`k-btn${current === "wallets" ? " k-nav-on" : ""}`} href="/wallets">Wallets</a>
      {children}
    </nav>
  );
}
