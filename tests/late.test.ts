import { expect, it } from "vitest";
import { actionablePrice, lateMomentum } from "../src/lib/buyer-quality/late";
const lock = { mint: "Ab", pool: "p", at: 0, timelyB: false };
const event = (t: number) => ({ mint: "Ab", observedAt: t, receivedAt: t, momentum: 95, id: String(t) });
const price = (t: number) => ({ ...event(t), pool: "p", marketCap: 200, unit: "USD", stale: false });
it("uses actual arrival through the inclusive fifteen minute cutoff", () => {
  for (const t of [3000, 900000]) {
    const rows = [{ ...event(t), observedAt: 0 }];
    expect(lateMomentum(lock, rows, t-1).status).toBe("pending");
    expect(lateMomentum(lock, rows, t)).toMatchObject({status:"signal", at:t});
  }
  expect(lateMomentum(lock,[event(901000)],901000).status).toBe("no-signal");
  expect(lateMomentum({...lock,timelyB:true},[event(3000)],4000).status).toBe("already-timely");
});
it("ignores retries, skew and case mismatches", () => {
  expect(lateMomentum(lock,[event(0), {...event(1),id:"0"}, {...event(2),mint:"ab"},
    {...event(3), observedAt:4}],900000).status).toBe("no-signal");
});
it("selects the first usable receipt, never the cheapest or earliest observation", () => {
  const rows = [{...price(1),receivedAt:5, marketCap:80},price(4),{...price(3),stale:true},
    {...price(2),pool:"other"},price(0)];
  expect(actionablePrice(lock,0,rows,6)).toMatchObject({at:4, marketCap:200});
  expect(actionablePrice(lock,0,[price(4),{...price(4),marketCap:50}],6).status).toBe("ambiguous");
});
it("does not extend the five minute deadline", () => {
  expect(actionablePrice(lock,0,[],299999).status).toBe("pending");
  expect(actionablePrice(lock,0,[price(300000)],300000).status).toBe("priced");
  expect(actionablePrice(lock,0,[price(300001)],300001).status).toBe("unpriced");
});
