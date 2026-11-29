"use client";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Re-render the server page every 60s so prices and P&L stay current. */
export function KeeloRefresher() {
  const router = useRouter();
  useEffect(() => {
    const id = setInterval(() => router.refresh(), 60_000);
    return () => clearInterval(id);
  }, [router]);
  return null;
}
