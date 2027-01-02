import { describe, expect, it } from "vitest";
import { parseTheses, cleanText } from "@/lib/fomo/theses";
import { snapFromRow, snapshotTiming } from "@/lib/ui/snapshots";
import { pickTheses, thesisStats, storyDue, pathLine, VerdictSchema } from "@/lib/ai/token-ai";

const th = (i: number, text = `thesis ${i}`, handle = `u${i}`) => ({ id: String(i), handle, text, mcap: 1000 * i, likes: 0, at: i * 60_000 });

describe("fomo thesis parse", () => {
  it("keeps only handle, text, mcap, likes, time and drops control chars", () => {
    const out = parseTheses({ responseObject: { count: 7, hasNextPage: true, items: [
      { id: "a", userHandle: "alice", createdAt: "2026-12-05T10:00:00.000Z", pnl: 99, comment: { comment: "hello\u0000  world", marketCapAtCreation: "12345.5", numLikes: 3 } },
      { id: "b", userHandle: "x", createdAt: "bad", comment: { comment: "no date" } },
    ] } });
    expect(out.items).toHaveLength(1);
    expect(out.items[0]).toEqual({ id: "a", handle: "alice", text: "hello world", mcap: 12345.5, likes: 3, at: Date.parse("2026-12-05T10:00:00.000Z") });
    expect(out.hasNext).toBe(true);
    expect(out.count).toBe(7);
  });
  it("truncates long text", () => expect(cleanText("x".repeat(500)).length).toBe(400));
});

describe("snapshot flatten", () => {
  it("keeps market fields but uses dated GMGN ownership instead of mixed-source holder_count", () => {
    const s = snapFromRow({ id: 1, kind: "lock", created_at: "2026-12-05T10:00:00Z", completed_at: "2026-12-05T10:00:00Z", status: "complete", source_times:{dex:"2026-12-05T10:00:00Z"},
      fields: { mcap_usd: { v: 50000, s:"dex" }, vol_h1: { v: 25000, s:"dex" }, liq_usd: { v: 9000 }, holder_count: { v: 321 }, bundler_pct: { v: 4.5 } },
      keel_state: { confidence: 82, gmgn: { at: Date.parse("2026-12-05T09:59:00Z"), holderCount: 111, safety: 70, momentum: 60, flow: 55, renowned: 2, smartDegen: 1 } } });
    expect(s).toMatchObject({ kind: "lock", conf: 82, safety: 70, mcap: 50000, liq: 9000, holders: 111, bundler: 4.5, kol: 2, smart: 1, volMc: 0.5 });
  });
  it("rejects stale ownership even with a recent failed refresh",()=>{
    expect(snapFromRow({created_at:new Date(200000),keel_state:{gmgn_at:new Date(199999),gmgn:{at:1,holderCount:42,top10Rate:0.3}},fields:{holder_count:{v:500}}})).toMatchObject({holders:null,top10:null});
  });
  it("keeps frozen state separate from delayed source data and excludes look-ahead",()=>{
    const frozen="2026-12-05T10:00:00Z", complete="2026-12-05T10:01:00Z", later="2026-12-05T10:15:00Z";
    const row={id:3,kind:"f15",created_at:frozen,due_at:frozen,completed_at:complete,status:"retrying",
      fields:{mcap_usd:{v:45000,s:"dex"},vol_h1:{v:10000,s:"jup"}},source_times:{dex:later,jup:complete},keel_state:{confidence:85,gmgn:{at:1,safety:90}}};
    const snap=snapFromRow(row);
    expect(snap).toMatchObject({at:Date.parse(frozen),marketAt:Date.parse(later),availableAt:Date.parse(later),conf:85,safety:null,volMc:null});
    expect(snapshotTiming(snap)).toContain("+15m vs due");
    expect(snapFromRow({...row,source_times:{}}).availableAt).toBeNull();
    expect(snapFromRow({...row,fields:{},keel_state:{mcap_usd:20000,mcap_at:frozen}})).toMatchObject({marketAt:Date.parse(frozen),marketSource:"keel_state"});
  });
  it("missing fields stay null", () => expect(snapFromRow({ id: 2, kind: "f15", fields: {}, keel_state: {} })).toMatchObject({ conf: null, mcap: null, volMc: null }));
});

describe("ai helpers", () => {
  it("caps theses at 40 keeping earliest and newest", () => {
    const all = Array.from({ length: 100 }, (_, i) => th(i + 1));
    const p = pickTheses(all);
    expect(p).toHaveLength(40);
    expect(p[0]!.id).toBe("1");
    expect(p[39]!.id).toBe("100");
  });
  it("counts repeated texts and repeat authors", () => {
    const s = thesisStats([th(1, "Buy NOW!!", "a"), th(2, "buy now", "b"), th(3, "unique idea", "a")]);
    expect(s).toEqual({ authors: 2, repeatedTexts: 2, repeatAuthors: 1 });
  });
  it("story rule: none → generate, <30m reuse, ≥30m only on >25% growth", () => {
    const now = 10_000_000;
    expect(storyDue(null, 3, now)).toBe(true);
    expect(storyDue(null, 0, now)).toBe(false);
    expect(storyDue({ text: "x", thesisCount: 10, model: "m", createdAt: now - 5 * 60_000 }, 40, now)).toBe(false);
    expect(storyDue({ text: "x", thesisCount: 10, model: "m", createdAt: now - 40 * 60_000 }, 12, now)).toBe(false);
    expect(storyDue({ text: "x", thesisCount: 10, model: "m", createdAt: now - 40 * 60_000 }, 13, now)).toBe(true);
  });
  it("path line is relative to lock", () => expect(pathLine([{ t: 0, mc: 1000 }, { t: 600_000, mc: 3000 }], 0)).toBe("0m: $1.0K, 10m: $3.0K"));
  it("verdict schema rejects bad stance", () => {
    const ok = { stance: "watch", confidence: 40, bullPoints: ["a"], risks: ["b"], invalidation: "c", rationale: "d" };
    expect(VerdictSchema.safeParse(ok).success).toBe(true);
    expect(VerdictSchema.safeParse({ ...ok, stance: "strong" }).success).toBe(false);
  });
});
