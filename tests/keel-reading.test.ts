import {describe,it,expect} from "vitest";
import {quoteState,detailView} from "@/lib/ui/reading";

describe("token display integrity",()=>{
  it("does not give an old, missing or future reading a fresh label",()=>{
    const now=5_000_000;
    expect(quoteState(null,now,now)).toBe("Missing quote");
    expect(quoteState(0,now,now)).toBe("Missing quote");
    expect(quoteState(9,null,now)).toBe("Time unverified");
    expect(quoteState(9,now+1,now)).toBe("Time unverified");
    expect(quoteState(9,now-900000,now)).toBe("Recent quote");
    expect(quoteState(9,now-900001,now)).toBe("Older quote");
    expect(quoteState(9,now-3600000,now)).toBe("Older quote");
    expect(quoteState(9,now-3600001,now)).toBe("Stale quote");
  });
  it("only requests optional panels for explicit valid sections",()=>{
    expect(detailView("timeline")).toBe("timeline");
    expect(detailView("evidence")).toBe("evidence");
    for (const value of [null,undefined,"other",["evidence"]]) expect(detailView(value)).toBe("overview");
  });
});

import {usableCap} from "@/lib/ui/reading";
it("accepts only genuine market caps on requested Solana mints",()=>{
  const pair={chainId:"solana",fdv:90000};
  expect(usableCap(pair,"a",["a"])).toBe(false);
  expect(usableCap({...pair,marketCap:500},"b",["a"])).toBe(false);
  expect(usableCap({...pair,chainId:"base",marketCap:500},"a",["a"])).toBe(false);
  expect(usableCap({...pair,marketCap:500},"a",["a"])).toBe(true);
});
