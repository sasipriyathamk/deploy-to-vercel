import { TrackedWallets } from "./tracked";
import { AppNav } from "@/components/app-nav";

export const metadata = { title: "Keel · Wallets" };

export default function WalletsPage() {
  return <div className="k-page"><header className="k-head"><h1>Wallets</h1><AppNav current="wallets" /></header><TrackedWallets /></div>;
}

