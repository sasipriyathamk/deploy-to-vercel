import Link from "next/link";
import type { ReactNode } from "react";

export function AppNav({ current, children }: { current: "tokens" | "wallets" | "locks" | "intel" | "callouts"; children?: ReactNode }) {
  return (
    <nav className="k-nav" aria-label="Main">
      <Link className={`k-btn${current === "tokens" ? " k-nav-on" : ""}`} href="/">Tokens</Link>
      <a className={`k-btn${current === "locks" ? " k-nav-on" : ""}`} href="/locks">Locks</a>
      <a className={`k-btn${current === "callouts" ? " k-nav-on" : ""}`} href="/callouts">Callouts</a>
      <a className={`k-btn${current === "intel" ? " k-nav-on" : ""}`} href="/intel">Keel Intel</a>
      <a className={`k-btn${current === "wallets" ? " k-nav-on" : ""}`} href="/wallets">Wallets</a>
      <a className="k-btn" href="/wallets/review">Wallet review</a>
      <a className="k-btn" href="/keelo">Keelo</a>
      {children}
    </nav>
  );
}
