import { isSolanaAddress } from "@/lib/logic/address";
import { day } from "@/lib/desk/model";
import { loadDay } from "@/lib/degen/read";
import Board from "./Board";
export const preferredRegion = "sin1";
export const dynamic = "force-dynamic";
export const metadata = { title: "Degen Mode · Keel" };
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ day?: string; mint?: string }>;
}) {
  const params = await searchParams;
  const mint =
    typeof params.mint === "string" && isSolanaAddress(params.mint)
      ? params.mint.trim()
      : "";
  const today = day(new Date().getTime()),
    date = params.day ?? today;
  if (
    typeof date !== "string" ||
    !/^20\d\d-\d\d-\d\d$/.test(date) ||
    date > today ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    return (
      <main className="wrap">
        Invalid review day. <a href="/degen">Open today</a>
      </main>
    );
  const data = await loadDay(date).catch((error: unknown) => {
    const loadError =
      error instanceof Error ? error.message.slice(0, 160) : "unknown error";
    console.error("[degen] load failed", loadError);
    return null;
  });
  return data ? (
    <Board key={date + mint} initialMint={mint} data={data} today={today} />
  ) : (
    <main className="wrap">
      Lock history unavailable.{" "}
      <a href={"/degen?day=" + date + (mint ? "&mint=" + mint : "")}>Retry</a>
    </main>
  );
}
