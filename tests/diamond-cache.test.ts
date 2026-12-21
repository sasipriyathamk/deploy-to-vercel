import { expect, it } from "vitest";
import { createHash } from "node:crypto";
import { encodeBoard, decodeBoard } from "@/lib/diamond/cache-codec";
import { compactBoard } from "@/lib/diamond/compact";
import type { Board, Candidate, Signal } from "@/lib/diamond/types";

const hash=(key:string)=>createHash("sha256").update(key).digest("hex");
it("losslessly caches a full retained board above the observed 2.23 MB failure",()=>{
  const firstAt="2026-12-16T00:00:00.000Z";
  const latestAt="2026-12-20T12:00:00.000Z";
  const kinds:Signal["kind"][]=["Momentum","Migration","Survival","Revival","Second wave","Wallets","Social","Distribution"];
  const rows:Candidate[]=Array.from({length:600},(_,i)=>{
    const first={at:firstAt,mc:11000+i,price:.00001+i/1e9,liq:4500,confidence:85,source:"Lock",lock:true};
    const latest={at:latestAt,mc:39000+i*13,price:.00003+i/1e9,liq:13000+i,source:"Live market",holders:100+i,bundler:.12,smart:12,volume5m:32000};
    return {mint:hash("mint"+i).slice(0,44),symbol:"TOKEN"+i,first,latest,peakMc:70000+i,score:60,coverage:80,stale:false,
      metadata:{name:"Research token "+i,image:"https://images.example/"+hash("img"+i),website:"https://"+hash("web"+i).slice(0,32)+".example",holderAt:latestAt},
      locks:Array.from({length:5},(_,j)=>({...first,at:new Date(Date.parse(firstAt)+j*3600000).toISOString(),mc:first.mc+j*1000})),
      risks:["Bundlers ≥20%"],evidence:["Liquidity at or above lock","Holder growth ≥10%","Momentum · Revival in 24h"],
      signals:Array.from({length:24},(_,j)=>({kind:kinds[j%8],at:new Date(Date.parse(firstAt)+(j+10)*3600000).toISOString(),mc:18000+i*31+j*123,reason:"Observed catalyst and validated liquidity "+hash(i+":"+j).slice(0,24),peak:2.5,low:.8,latest:1.3,recorded:j%2===0,prospective:j%2===0}))};
  });
  const board:Board={updatedAt:latestAt,rows};
  const raw=Buffer.byteLength(JSON.stringify(board));
  const encoded=encodeBoard(board);
  const cachedBytes=Buffer.byteLength(JSON.stringify(encoded));
  console.info("Diamond cache size test", {raw,cachedBytes});
  expect(raw).toBeGreaterThan(2_225_164);
  // Leave generous headroom for cache serialization overhead.
  expect(cachedBytes).toBeLessThan(1_500_000);
  const restored=decodeBoard(encoded);
  expect(restored).toEqual(board);
  expect(compactBoard(restored)).toEqual(compactBoard(board));
  expect(restored.rows[599].signals).toHaveLength(24);
  expect(restored.rows[599].locks).toHaveLength(5);
});
it("preserves empty boards and their actual observation timestamp",()=>{
  const board:Board={updatedAt:"2026-12-20T12:00:00.000Z",rows:[]};
  expect(decodeBoard(encodeBoard(board))).toEqual(board);
});

it("round-trips a large forward-study payload without truncating historical observations",async()=>{
  const {encodeSnapshot,decodeSnapshot}=await import("@/lib/diamond/cache-codec");
  const study={builtAt:1700000000000,rows:Array.from({length:500},(_,i)=>({mint:"mint"+i,metadata:"evidence".repeat(600),quotes:Array.from({length:150},(_,j)=>({at:1700000000000+j*60000,mc:3000+j*100+i}))})),pairs:[]};
  expect(JSON.stringify(study).length).toBeGreaterThan(2_000_000);
  const encoded=encodeSnapshot(study);
  expect(encoded.length).toBeLessThan(2_000_000);
  expect(decodeSnapshot(encoded)).toEqual(study);
});
