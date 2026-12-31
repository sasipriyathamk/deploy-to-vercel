"use client";

import Link, { useLinkStatus } from "next/link";
import { usePathname } from "next/navigation";
import { Compass, Wallet, ChartNoAxesCombined, Sailboat, Gauge, SlidersHorizontal } from "lucide-react";
import { Refresh } from "./refresh";

const nav = [
 ["/","Live",Compass],
 ["/scores","Scores",SlidersHorizontal],
 ["/wallets","Wallets",Wallet],
 ["/performance","Performance",ChartNoAxesCombined],
 ["/system","Health",Gauge],
] as const;

function Pending() {
  const { pending } = useLinkStatus();
  return pending ? <span className="nav-pending" role="status" aria-label="Loading section" /> : null;
}

export function AppNavigation() {
  const path = usePathname();
  // Legacy independent boards retain their own existing layouts.
  // Canonical pages share this navigation; legacy standalone layouts remain until parity review.
  if (/^\/(agent|chankeel|degen|keel|v01)(\/|$)/.test(path)) return null;
  const active = (href: string) => href === "/" ? path === "/" || path.startsWith("/tokens/") : path === href || path.startsWith(href + "/");
  const item = ([href, label, Icon]: typeof nav[number], mobile = false) =>
    <Link key={href} prefetch={false} href={href} aria-current={active(href) ? "page" : undefined}>
      <Icon size={mobile ? 20 : 17} aria-hidden />{label}<Pending />
    </Link>;
  return <>
    <header className="mast keel-persistent-nav">
      <div className="bar">
        <Link href="/" prefetch={false} className="brand" aria-label="Keel home"><Sailboat aria-hidden size={30}/>Keel</Link>
        <nav className="routes" aria-label="Main">
          {nav.map(n => item(n))}

        </nav>
        <div className="utilities"><span className="network"><i/>Solana</span><Refresh/></div>
      </div>
    </header>
    <nav className="dock keel-primary-dock" aria-label="Quick navigation">
      {nav.map(n => item(n, true))}

    </nav>
  </>;
}
