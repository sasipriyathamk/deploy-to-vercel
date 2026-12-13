"use client";
import { RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";

export function Refresh({ updatedAt }: { updatedAt?: string }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <button
      type="button"
      className="reload"
      disabled={pending}
      aria-label="Refresh page data"
      title="Refresh page data"
      onClick={() => start(() => router.refresh())}
    >
      {updatedAt && <span>{updatedAt}</span>}
      <RefreshCw size={16} />
    </button>
  );
}
