import { NextResponse } from "next/server";
import { admitManualProvider } from "@/lib/manual-provider-admission";
import { getDb } from "@/lib/db/index";
import { isSolanaAddress } from "@/lib/logic/address";
import { runTokenAi } from "@/lib/ai/token-ai";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * AI story (thesis summary) and, for locked tokens, the experimental verdict. Display only.
 * Cached in token_ai_story / token_ai_verdict; at most one model call per kind per 30 min per mint.
 */
export async function GET(request: Request, { params }: { params: Promise<{ mint: string }> }) {
  const { mint } = await params;
  if (!isSolanaAddress(mint)) return NextResponse.json({ ok: false, reason: "bad_mint" }, { status: 400 });
  const admission = await admitManualProvider(request, getDb);
    if ("denied" in admission) return admission.denied;
    const { db } = admission;
  const r = await runTokenAi(db, mint).catch(() => null);
  if (!r) return NextResponse.json({ ok: false, reason: "not_found" }, { status: 404 });
  return NextResponse.json({
    ok: true,
    story: r.story.ok ? { text: r.story.story.text, thesisCount: r.story.story.thesisCount, at: r.story.story.createdAt, generated: r.story.generated } : { reason: r.story.reason },
    verdict: r.verdict.ok ? { ...r.verdict.verdict, generated: r.verdict.generated } : { reason: r.verdict.reason },
  }, { headers: { "cache-control": "no-store" } });
}
