import { Shell } from "@/components/ui/shell";
import { Desk } from "./omega/desk";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const metadata = { title: "Omega Score" };
// The board loads from the CDN-cached /api/omega so opening the page does not run the heavy query itself.
export default function Home() {
  return (
    <Shell current="omega">
      <Desk initial={null} />
    </Shell>
  );
}
