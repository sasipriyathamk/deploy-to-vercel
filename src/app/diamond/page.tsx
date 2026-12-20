import { Shell } from "@/components/ui/shell";
import { readBoard } from "@/lib/diamond/board";
import Radar from "./Radar";
import { compactBoard } from "@/lib/diamond/compact";

export const dynamic = "force-dynamic";
export const metadata = { title: "Keel · Diamond Radar" };

export default async function DiamondPage() {
  return <Shell current="/diamond"><Radar initial={compactBoard(await readBoard())} /></Shell>;
}
