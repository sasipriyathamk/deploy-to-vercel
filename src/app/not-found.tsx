import Link from "next/link";
import { Shell } from "@/components/ui/shell";

export default function NotFound() {
  return (
    <Shell current={null}>
      <div className="card empty">
        <p>That token or page isn&apos;t in Keel.</p>
        <Link href="/keel" className="chip on">Back to tokens</Link>
      </div>
    </Shell>
  );
}
