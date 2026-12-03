import { collectDeepnetsResearch, readDeepnetsResearch } from "@/lib/deepnets-research";
import { HttpError, withDb } from "@/lib/http";

export const runtime = "nodejs";
export const maxDuration = 60;

function run(request: Request, refresh: boolean) {
  const mint = new URL(request.url).searchParams.get("mint");
  if (!mint || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) {
    return Response.json({ error: "Invalid Solana mint." }, { status: 400 });
  }

  return withDb(async db => {
    const report = refresh ? await collectDeepnetsResearch(db, mint) : await readDeepnetsResearch(db, mint);
    if (!report) throw new HttpError(404, "This token is not tracked by Chanakya.");
    return report;
  });
}

export function GET(request: Request) {
  return run(request, false);
}

export function POST(request: Request) {
  return run(request, true);
}
