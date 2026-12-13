import { day } from "@/lib/desk/model";
import { loadDay } from "@/lib/degen/read";
import Board from "./Board";
export const preferredRegion = "sin1";
export const dynamic = "force-dynamic";
export const metadata = { title: "Degen Mode · Keel" };
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ day?: string }>;
}) {
  const today = day(new Date().getTime()),
    date = (await searchParams).day ?? today;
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
  let loadError = "";
  const data = await loadDay(date).catch((error: unknown) => {
    loadError = error instanceof Error ? error.message.slice(0, 160) : "unknown error";
    console.error("[degen] load failed", loadError);
    return null;
  });
  return data ? (
    <Board key={date} data={data} today={today} />
  ) : (
    <main className="wrap">
      Lock history unavailable{loadError ? ": " + loadError : ""}. <a href={"/degen?day=" + date}>Retry</a>
    </main>
  );
}
