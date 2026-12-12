import Link from "next/link";
import type { ReactNode } from "react";
import "./chankeel.css";

export const metadata = { title: "Chankeel" };

export default function Layout({ children }: { children: ReactNode }) {
  return <div className="chankeel">
    <header className="chankeel-header"><div className="chankeel-shell">
      <Link href="/chankeel" className="chankeel-brand"><span aria-hidden>C</span> Chankeel</Link>
      <nav aria-label="Chankeel"><Link href="/chankeel">Tokens</Link><Link href="/chankeel/tools">Tools</Link><Link href="/pro-stats">PRO Stats</Link><Link href="/keel">Keel home ↗</Link></nav>
    </div></header>
    <main className="chankeel-shell">{children}</main>
  </div>;
}
