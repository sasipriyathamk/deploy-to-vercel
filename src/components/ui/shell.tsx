import Link from "next/link";
import type { ReactNode } from "react";
import {
  Compass,
  Sprout,
  History,
  Wallet,
  ChartNoAxesCombined,
  Users,
  FlaskConical,
  Sailboat,
  Gauge,
  LayoutDashboard,
} from "lucide-react";
import { Refresh } from "./refresh";

const nav = [
  ["tokens", "/", "Tokens", Compass],
  ["fresh", "/fresh", "Fresh Tokens", Sprout],
  ["review", "/review", "Review", History],
  ["wallets", "/wallets", "Wallets", Wallet],
  ["pro-stats", "/pro-stats", "PRO Stats", ChartNoAxesCombined],
  ["quality", "/research/buyer-quality", "Buyer Quality", FlaskConical],
  ["figures", "/figures", "Public Figures", Users],
  ["omega", "/omega", "Omega Score", Gauge],
  ["desk", "/desk", "Trader Desk", LayoutDashboard],
  ["history", "/research/history", "Historical Research", History],
  ["pumpfomo", "/pumpfomo", "PumpFomo", FlaskConical],
] as const;
type Section = (typeof nav)[number][0];

export function Shell({
  current,
  children,
  updatedAt,
}: {
  current: Section | null;
  children: ReactNode;
  updatedAt?: string;
}) {
  return (
    <div className="app">
      <header className="mast">
        <div className="bar">
          <Link href="/" className="brand" aria-label="Keel home">
            <Sailboat aria-hidden size={32} />
            Keel
          </Link>
          <nav className="routes" aria-label="Main">
            {nav.map(([key, href, label, Icon]) => (
              <Link
                key={key}
                href={href}
                aria-current={
                  key === (current ?? "tokens") ? "page" : undefined
                }
              >
                <Icon size={17} aria-hidden />
                {label}
              </Link>
            ))}
          </nav>
          <div className="utilities">
            <span className="network">
              <i />
              Solana
            </span>
            <Refresh updatedAt={updatedAt} />
          </div>
        </div>
      </header>
      <main className="wrap">{children}</main>
      <nav className="dock" aria-label="Quick navigation">
        {nav.slice(0, 4).map(([key, href, label, Icon]) => (
          <Link
            href={href}
            key={key}
            aria-current={key === (current ?? "tokens") ? "page" : undefined}
          >
            <Icon size={20} />
            {key === "fresh" ? "Fresh" : label}
          </Link>
        ))}
        <details key={current}>
          <summary
            aria-label="More sections"
            data-active={nav.slice(4).some(([key]) => key === current)}
          >
            <span aria-hidden>•••</span>More
          </summary>
          <div>
            {nav.slice(4).map(([key, href, label, Icon]) => (
              <Link
                href={href}
                key={key}
                aria-current={key === current ? "page" : undefined}
              >
                <Icon size={18} />
                {label}
              </Link>
            ))}
          </div>
        </details>
      </nav>
    </div>
  );
}
