import { describe, expect, it } from "vitest";
import {
  istStamp,
  linksFrom,
  linksFromCacheSocials,
  parseDexListPayload,
  parseOrders,
  twitterHandle,
  twitterUrl,
} from "@/lib/socials/parse";
import { applySocials, type TokenSocialRow } from "@/lib/socials/store";

const CTO = "HkRQ6Qcadi5yuoNpZdA1Q7yVF3r7LdEmAw1aKkSxpump";
const PAID = "3rPDVvCpXeUSszaPg9dYoTkGkMVtWfDoAsUs1s6ZFE4u";

describe("socials parse", () => {
  it("extracts X handles from urls, @handles and status links", () => {
    expect(twitterHandle("https://x.com/SantaCoin2027")).toBe("SantaCoin2027");
    expect(twitterHandle("https://x.com/hiitsmarvin/status/2127182020119793869")).toBe("hiitsmarvin");
    expect(twitterHandle("@sasi")).toBe("sasi");
    expect(twitterHandle("https://x.com/intent/tweet")).toBeNull();
    expect(twitterUrl("https://twitter.com/foo")).toBe("https://x.com/foo");
  });

  it("parses /orders/v1 including communityTakeover, tokenProfile, tokenAd and boosts", () => {
    const parsed = parseOrders({
      orders: [
        { chainId: "solana", tokenAddress: CTO, type: "communityTakeover", status: "approved", paymentTimestamp: 1795995086731 },
        { chainId: "solana", tokenAddress: CTO, type: "tokenProfile", status: "approved", paymentTimestamp: 1794800863755 },
        { type: "tokenAd", status: "rejected", paymentTimestamp: 1795995086731 },
      ],
      boosts: [{ id: "abc", amount: 50, paymentTimestamp: 1795707914161 }],
    });
    expect(parsed.cto).toBe(true);
    expect(parsed.dexPaid).toBe(true);
    expect(parsed.ctoAt).toBe(1795995086731);
    expect(parsed.orders).toHaveLength(3);
    expect(parsed.boosts[0]?.amount).toBe(50);
    expect(parsed.orders[0]?.paidAtIst).toMatch(/IST$/);
    expect(istStamp(1795995086731)).toMatch(/Nov 2026.*IST/);
    expect(parseOrders({ orders: [] }).dexPaid).toBe(false);
    expect(parseOrders({ orders: [{ type: "tokenProfile", status: "approved", paymentTimestamp: 1 }] }).cto).toBe(false);
  });

  it("parses Dex list payloads (CTO, profile, boost, ad) for Solana only, including socials", () => {
    const ctos = parseDexListPayload([{
      chainId: "solana",
      tokenAddress: CTO,
      description: "Marvin",
      claimDate: "2026-11-29T23:46:36.331Z",
      links: [
        { label: "Website", url: "https://itsmarvin.vip/" },
        { type: "twitter", url: "https://x.com/hiitsmarvin/status/1" },
      ],
    }, { chainId: "ethereum", tokenAddress: "0xabc", links: [] }], "cto");
    expect(ctos).toHaveLength(1);
    expect(ctos[0]).toMatchObject({ mint: CTO, kind: "cto", cto: true, paid: true, twitterHandle: "hiitsmarvin", website: "https://itsmarvin.vip/" });
    expect(ctos[0].ctoAt).toBe(Date.parse("2026-11-29T23:46:36.331Z"));

    const profiles = parseDexListPayload([{ chainId: "solana", tokenAddress: PAID, cto: false, links: [{ label: "Website", url: "https://example.com" }] }], "profile");
    expect(profiles[0]).toMatchObject({ paid: true, cto: false, website: "https://example.com" });

    const ads = parseDexListPayload([{ chainId: "solana", tokenAddress: PAID, type: "tokenAd", date: "2026-11-29T23:36:54.110Z" }], "ad");
    expect(ads[0]).toMatchObject({ paid: true, kind: "ad" });
  });

  it("reads socials from a Dex pair cache snapshot and from link arrays", () => {
    const fromCache = linksFromCacheSocials({ twitter: "https://x.com/SantaCoin2027", telegram: "https://t.me/SantaCoin2027", website: "https://santa2027.fun/" });
    expect(fromCache).toMatchObject({ twitterHandle: "SantaCoin2027", telegram: "https://t.me/SantaCoin2027", website: "https://santa2027.fun/" });
    const links = linksFrom([{ type: "telegram", url: "https://t.me/foo" }, { type: "twitter", url: "https://x.com/foo" }]);
    expect(links.twitterHandle).toBe("foo");
    expect(links.telegram).toBe("https://t.me/foo");
  });

  it("attaches display badges onto intel/wallet rows without inventing flags", () => {
    const row: TokenSocialRow = {
      mint: CTO, dexPaid: true, cto: true, ctoAt: 1, ctoAtIst: "x", orders: [], boosts: [],
      twitterHandle: "hiitsmarvin", twitterUrl: "https://x.com/hiitsmarvin", telegram: null, website: null,
      sources: {}, description: null, fetchedAt: 1, updatedAt: 1, payerNote: "",
    };
    const out = applySocials([{ m: CTO, s: "MARVIN" }, { m: PAID, s: "OTHER" }], new Map([[CTO, row]]));
    expect(out[0]).toMatchObject({ m: CTO, paid: true, cto: true, x: "https://x.com/hiitsmarvin" });
    expect(out[1].paid).toBeUndefined();
    expect(out[1].x).toBeUndefined();
  });
});
