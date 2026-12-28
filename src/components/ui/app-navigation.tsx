"use client";

import Link, { useLinkStatus } from "next/link";
import { usePathname } from "next/navigation";
import { Compass, Gem, Sprout, History, Wallet, ChartNoAxesCombined, Users, FlaskConical, Sailboat, Gauge, LayoutDashboard, ChevronDown, Sparkles } from "lucide-react";
import { Refresh } from "./refresh";

const nav = [
  ["/", "Discover", Compass],
  ["/fresh", "Fresh", Sprout],
  ["/research/history", "Research", History],
  ["/agent", "Agent", Sailboat],
  ["/wallets", "Wallets", Wallet],
  ["/desk", "Trader Desk", LayoutDashboard],
  ["/diamond", "Diamond Radar", Gem],
  ["/pro-stats", "PRO Stats", ChartNoAxesCombined],
  ["/research/buyer-quality", "Buyer Quality", FlaskConical],
  ["/figures", "Public Figures", Users],
  ["/omega", "Omega Score", Gauge],
  ["/review", "Lock review", History],
  ["/research/recoveries", "Recoveries", History],
  ["/diamond/study", "Diamond study", Gem],
  ["/degen", "Activity", Gauge],
  ["/chankeel", "Token directory", Compass],
  ["/v1", "V1 research", Sparkles],
  ["/v01", "V0.1 archive", Sparkles],
  ["/pumpfomo", "PumpFomo", FlaskConical],
] as const;

function Pending() {
  const { pending } = useLinkStatus();
  return pending ? <span className="nav-pending" role="status" aria-label="Loading section" /> : null;
}

export function AppNavigation() {
  const path = usePathname();
  // Legacy independent boards retain their own existing layouts.
  if (/^\/(agent|chankeel|degen|keel|v01)(\/|$)/.test(path)) return null;
  const active = (href: string) => href === "/" ? path === "/" || path.startsWith("/tokens/") : path === href || path.startsWith(href + "/");
  const item = ([href, label, Icon]: typeof nav[number], mobile = false) =>
    <Link key={href} prefetch={false} href={href} aria-current={active(href) ? "page" : undefined}>
      <Icon size={mobile ? 20 : 17} aria-hidden />{mobile && href === "/fresh" ? "Fresh" : label}<Pending />
    </Link>;
  return <>
    <header className="mast keel-persistent-nav">
      <div className="bar">
        <Link href="/" prefetch={false} className="brand" aria-label="Keel home"><Sailboat aria-hidden size={30}/>Keel</Link>
        <nav className="routes" aria-label="Main">
          {nav.slice(0, 5).map(n => item(n))}
          <details key={path} className="nav-more">
            <summary data-active={nav.slice(5).some(([href]) => active(href))}>More <ChevronDown size={14} aria-hidden /></summary>
            <div>{nav.slice(5).map(n => item(n))}</div>
          </details>
        </nav>
        <div className="utilities"><span className="network"><i/>Solana</span><Refresh/></div>
      </div>
    </header>
    <nav className="dock" aria-label="Quick navigation">
      {nav.slice(0, 4).map(n => item(n, true))}
      <details key={path} className="nav-more">
        <summary aria-label="More sections" data-active={nav.slice(4).some(([href]) => active(href))}><span aria-hidden>•••</span>More</summary>
        <div>{nav.slice(4).map(n => item(n, true))}</div>
      </details>
    </nav>
  </>;
}
