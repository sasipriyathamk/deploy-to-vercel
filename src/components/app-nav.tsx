import Link from "next/link";
import type { ReactNode } from "react";

type Section = "tokens" | "wallets" | "locks" | "intel" | "coverage" | "review" | "curve";

const secondaryLinks: { current: Section; href: string; label: string }[] = [
  { current: "wallets", href: "/wallets", label: "Wallets" },
  { current: "review", href: "/wallets/review", label: "Wallet review" },
  { current: "locks", href: "/locks", label: "Conf80 locks" },
  { current: "curve", href: "/intel/curve", label: "Curve watch" },
  { current: "coverage", href: "/coverage", label: "Data coverage" },
];

export function AppNav({ current, children }: { current: Section; children?: ReactNode }) {
  const secondaryCurrent = secondaryLinks.find((item) => item.current === current);

  return (
    <nav className="k-nav" aria-label="Main">
      <Link className={`k-btn k-nav-primary${current === "tokens" ? " k-nav-on" : ""}`} href="/" aria-current={current === "tokens" ? "page" : undefined}>Tokens</Link>
      <Link className={`k-btn k-nav-primary${current === "intel" ? " k-nav-on" : ""}`} href="/intel" aria-current={current === "intel" ? "page" : undefined}>Keel Intel</Link>
      <details className={`k-nav-more${secondaryCurrent ? " k-nav-more-on" : ""}`}>
        <summary className="k-btn" aria-label={secondaryCurrent ? `More sections. Current section: ${secondaryCurrent.label}` : "More sections"}>
          <span>{secondaryCurrent ? secondaryCurrent.label : "More"}</span>
          <span className="k-nav-chevron" aria-hidden="true">⌄</span>
        </summary>
        <div className="k-nav-menu" aria-label="More sections">
          {secondaryLinks.map((item) => (
            <Link key={item.current} href={item.href} prefetch={false} aria-current={current === item.current ? "page" : undefined}>
              {item.label}
            </Link>
          ))}
        </div>
      </details>
      {children ? <div className="k-nav-actions">{children}</div> : null}
    </nav>
  );
}

