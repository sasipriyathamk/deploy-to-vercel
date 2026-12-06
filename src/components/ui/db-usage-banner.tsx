"use client";

import { useEffect, useState } from "react";
import type { DbUsagePayload } from "@/lib/db/usage";

function formatPercent(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}%` : `${rounded.toFixed(1)}%`;
}

function formatBytes(bytes: number): string {
  const mb = bytes / 1_000_000;
  if (mb >= 1000) return `${(bytes / 1_000_000_000).toFixed(2)} GB`;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

function formatHours(hours: number): string {
  const rounded = Math.round(hours * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
}

const HINT = "Upgrade the Neon plan in Vercel Storage, or switch the database after copying data.";

function alarmText(data: DbUsagePayload): string {
  if (data.dbError && data.dbError !== "down") {
    const reason =
      data.dbError === "compute_limit" ? "compute limit reached"
      : data.dbError === "suspended" ? "database suspended"
      : "quota reached";
    return `Database is refusing queries (${reason}). ${HINT}`;
  }
  const parts: string[] = [];
  if (data.highestPercent != null) parts.push(`Database ${formatPercent(data.highestPercent)} used`);
  const detail: string[] = [];
  if (data.compute) detail.push(`compute ${formatPercent(data.compute.percent)} · ${formatHours(data.compute.hours)}/${data.compute.capHours} CU-hours`);
  else if (data.computeHint === "add_key") detail.push("compute: add NEON_API_KEY");
  else if (data.computeHint === "unavailable") detail.push("compute: unavailable");
  if (data.storage) detail.push(`storage ${formatPercent(data.storage.percent)} · ${formatBytes(data.storage.bytes)}`);
  if (detail.length) parts.push(`(${detail.join("; ")})`);
  parts.push(HINT);
  return parts.join(". ").replace(". (", " (");
}

export function DbUsageBanner() {
  const [data, setData] = useState<DbUsagePayload | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      fetch("/api/db-usage")
        .then((response) => (response.ok || response.status < 500 ? response.json() : Promise.reject(new Error("usage unavailable"))))
        .then((payload: DbUsagePayload) => {
          if (!cancelled) setData(payload);
        })
        .catch(() => {
          /* keep the last good reading, if any */
        });
    };
    load();
    const id = setInterval(load, 10 * 60 * 1000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);

  if (!data) return null;

  const alarm = data.level === "amber" || data.level === "red";
  if (alarm) {
    return (
      <div className={`db-banner ${data.level}`} role="status">
        {alarmText(data)}
      </div>
    );
  }

  if (data.computeHint === "add_key") {
    const storage = data.storage ? `Storage ${formatPercent(data.storage.percent)} · ${formatBytes(data.storage.bytes)}. ` : "";
    return (
      <div className="db-banner mute" role="status">
        {storage}compute: add NEON_API_KEY
      </div>
    );
  }

  return null;
}
