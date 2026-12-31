import {keyedFallbackCap,providerCooldown,validBirdeyeMint} from "./provider-failure.mjs";
import {claimModel,modelBackoff} from "./ai/model-admission.mjs";
import { contexts } from "./research/decision-context.mjs";
import { compact } from "./research/context-summary.mjs";
import { policy, researchDepth } from "./rules.mjs";
import { cachedMarketsSql } from "./agent-coverage.mjs";
import { getVercelOidcToken } from "@vercel/oidc";
const env = process.env;
export const valid = (m) =>
  typeof m === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(m);
export const isPumpfunCurveDex = (dexId) =>
  String(dexId || "").toLowerCase() === "pumpfun";

async function json(url, options = {}, timeoutMs = 4500, trace) {
  const r = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(timeoutMs),
    cache: "no-store",
  });
  if(trace) trace.status=r.status;
  if (!r.ok) {
    const error=Error("HTTP "+r.status);error.status=r.status;error.retryAfter=r.headers?.get("retry-after");
    const raw=r.headers?.get("retry-after");
    const delay=Number(raw)*1000 || Date.parse(raw)-Date.now();
    if(delay>0) error.retryMs=delay;
    throw error;
  }
  return r.json();
}

function latestPairList(body) {
  if (Array.isArray(body)) return body.filter(Boolean);
  const list = body?.pairs;
  if (list === null) return [];
  if (!Array.isArray(list)) throw new SyntaxError("Unexpected pair response");
  return list.filter(Boolean);
}

function pairMint(p) {
  return p?.baseToken?.address;
}

export function onlyPumpfunCurve(mint, list) {
  const mine = list.filter((p) => pairMint(p) === mint && p?.chainId === "solana");
  return mine.length > 0 && mine.every((p) => isPumpfunCurveDex(p.dexId));
}

export function hasNonCurvePool(mint, list) {
  return list.some(
    (p) => pairMint(p) === mint && p?.chainId === "solana" && !isPumpfunCurveDex(p.dexId),
  );
}

/**
 * Mirrors src/lib/curve-pair.ts replaceDeadCurvePairs:
 * When /tokens/v1 returns only a pumpfun curve pair (or no usable pair) for a mint,
 * replace it with non-curve pools from /latest/dex/tokens if available.
 */
export function replaceDeadCurvePairs(mints, v1Pairs, latestPairs) {
  let out = Array.isArray(v1Pairs) ? v1Pairs.filter(Boolean) : [];
  const latest = Array.isArray(latestPairs) ? latestPairs.filter(Boolean) : [];
  for (const mint of mints) {
    const mineV1 = out.filter((p) => pairMint(p) === mint && p?.chainId === "solana");
    const hasUsableNonCurveV1 = mineV1.some(
      (p) =>
        !isPumpfunCurveDex(p.dexId) &&
        +p.priceUsd > 0 &&
        p.marketCap > 0 &&
        Number.isFinite(p.liquidity?.usd) &&
        p.liquidity.usd >= 0,
    );
    if (hasUsableNonCurveV1) continue;
    const latestNonCurve = latest.filter(
      (p) =>
        pairMint(p) === mint &&
        p?.chainId === "solana" &&
        !isPumpfunCurveDex(p.dexId),
    );
    if (latestNonCurve.length > 0) {
      out = [
        ...out.filter((p) => pairMint(p) !== mint),
        ...latestNonCurve,
      ];
    } else if (onlyPumpfunCurve(mint, out)) {
      // If /latest shows no curve pair either (dead curve on a graduated token), drop the curve pair
      const latestHasCurve = latest.some(
        (p) =>
          pairMint(p) === mint &&
          p?.chainId === "solana" &&
          isPumpfunCurveDex(p.dexId) &&
          Number.isFinite(p.liquidity?.usd) &&
          p.liquidity.usd > 0,
      );
      if (!latestHasCurve) {
        out = out.filter((p) => pairMint(p) !== mint);
      }
    }
  }
  return out;
}

export function providerCode(error) {
  if(error?.message==="Truncated review")return "TRUNCATED_REVIEW";
  if (error?.name === "TimeoutError" || error?.name === "AbortError") return "TIMEOUT";
  if (error?.message === "Empty model output") return "EMPTY_REVIEW";
  if (error?.message === "Invalid review action") return "INVALID_ACTION";
  if (error?.message === "Placeholder review text") return "INVALID_REVIEW_TEXT";
  if (error instanceof SyntaxError) return "INVALID_RESPONSE";
  if (error?.message === "HTTP 429") return "RATE_LIMIT";
  return /^HTTP [0-9]{3}$/.test(error?.message) ? error.message.replace(" ", "_") : "NETWORK_ERROR";
}

function rejectedPairCode(mint, rows) {
  const mine = rows.filter(p => p.chainId === "solana" && pairMint(p) === mint);
  if (!mine.length) return rows.some(p => p.quoteToken?.address === mint) ? "QUOTE_SIDE_ONLY" : "NO_PAIR";
  const pools = mine.filter(p => !isPumpfunCurveDex(p.dexId));
  if (!pools.length) return "CURVE_UNCONFIRMED";
  const priced = pools.filter(p => Number.isFinite(+p.priceUsd) && +p.priceUsd > 0);
  if (!priced.length) return "MISSING_PRICE";
  if (!priced.some(p => Number.isFinite(p.marketCap) && p.marketCap > 0)) return "MISSING_CAP";
  return "MISSING_LIQUIDITY";
}

export function pairs(data) {
  const list = Array.isArray(data) ? data : [];
  // Track which mints have at least one non-curve pool so dead pumpfun curves never win.
  const nonCurveMints = new Set();
  for (const x of list) {
    const m = x?.baseToken?.address;
    if (valid(m) && x.chainId === "solana" && !isPumpfunCurveDex(x.dexId)) {
      nonCurveMints.add(m);
    }
  }
  const out = {};
  for (const x of list) {
    const m = x?.baseToken?.address;
    if (!valid(m) || x.chainId !== "solana") continue;
    if (nonCurveMints.has(m) && isPumpfunCurveDex(x.dexId)) continue;
    if (
      !(
        Number.isFinite(+x.priceUsd) && +x.priceUsd > 0 && Number.isFinite(x.marketCap) &&
        x.marketCap > 0 &&
        Number.isFinite(x.liquidity?.usd) &&
        x.liquidity.usd >= 0
      ) ||
      out[m]?.liq >= x.liquidity.usd
    )
      continue;
    out[m] = {
      mint: m,
      symbol: String(x.baseToken.symbol || "?").slice(0, 14),
      price: +x.priceUsd,
      mc: x.marketCap,
      liq: x.liquidity.usd,
      volume: x.volume?.h1,
      buys: x.txns?.m5?.buys,
      sells: x.txns?.m5?.sells,
      change: x.priceChange?.m5 ?? NaN,
      hour: x.priceChange?.h1 ?? NaN,
      age: Number.isFinite(x.pairCreatedAt) && x.pairCreatedAt > 0
        ? Math.floor((Date.now() - x.pairCreatedAt) / 60000) : NaN,
      pair: x.pairAddress || null,
      receivedAt: x.receiptAt ?? Date.now(),
      dexId: x.dexId || null,
    };
  }
  return out;
}

const PLACEHOLDER_RE =
  /^(invalidation|risk|none|n\/?a|na|unknown|tbd|placeholder|short thesis|reason|null|undefined)\.?$/i;

export function parseReviewResponse(rawContent) {
  if (Array.isArray(rawContent)) {
    if (!rawContent.every(p => p?.type === "text" && typeof p.text === "string"))
      throw Error("Empty model output");
    rawContent = rawContent.map(p => p.text).join("");
  } else if (rawContent && typeof rawContent === "object") {
    rawContent = JSON.stringify(rawContent);
  }
  if (typeof rawContent !== "string" || !rawContent.trim()) {
    throw Error("Empty model output");
  }
  let cleaned = rawContent.trim();
  const fence = cleaned.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fence) cleaned = fence[1].trim();
  // Never promote embedded examples, refusals or partially truncated envelopes.
  const result = JSON.parse(cleaned);
  if (!["SUPPORT","WAIT","VETO"].includes(result?.action) || Object.keys(result).length !== 3) throw Error("Invalid review action");
  const reason = typeof result.reason === "string" ? result.reason.trim() : "";
  const risk = typeof result.risk === "string" ? result.risk.trim() : "";
  if (
    reason.length < 8 ||
    risk.length < 8 ||
    PLACEHOLDER_RE.test(reason) ||
    PLACEHOLDER_RE.test(risk)
  ) {
    throw Error("Placeholder review text");
  }
  return {
    action: result.action,
    reason: reason.slice(0, 180),
    risk: risk.slice(0, 140),
  };
}

function estimateCostUsd(providerSlug, model, promptTokens, completionTokens, usageCost) {
  if (Number.isFinite(usageCost) && usageCost >= 0) return usageCost;
  if (providerSlug === "groq" || String(model).endsWith(":free")) return 0;
  if (model === "google/gemini-2.5-flash") {
    const pt = Number.isFinite(promptTokens) ? promptTokens : 0;
    const ct = Number.isFinite(completionTokens) ? completionTokens : 0;
    return Math.round(((pt * 0.3 + ct * 2.5) / 1e6) * 1e7) / 1e7;
  }
  return null;
}

export function providers(warn, onAiUsage = null, query = null) {
  const dex = "https://api.dexscreener.com";
  return {
    async quotes(ids, diagnostics = {}) {
      const uniqueIds = [...new Set((ids || []).filter(valid))];
      if (!uniqueIds.length) return {};
      // /tokens/v1/solana accepts up to 30 addresses per request. With uncapped Primary
      // positions the open + post-2x list can exceed 30, so request in chunks of 30.
      // A single chunk (<= 30 ids) behaves exactly as before, including throwing on failure.
      const v1Chunks = [];
      for (let i = 0; i < uniqueIds.length; i += 30) v1Chunks.push(uniqueIds.slice(i, i + 30));
      const v1Results = await Promise.all(
        v1Chunks.map((chunk) =>
          json(dex + "/tokens/v1/solana/" + chunk.join(","))
            .then(body=>{const at=Date.now();return latestPairList(body).map(p=>({...p,receiptAt:at}));})
            .catch((error) => {
              if (v1Chunks.length === 1) throw error;
              for (const mint of chunk) diagnostics[mint] = providerCode(error);
              return [];
            }),
        ),
      );
      const v1List = v1Results.flat();
      const initial = pairs(v1List);

      // Mints with no usable quote or only a pumpfun curve pair need /latest/dex/tokens fallback
      // (queried 4 mints at a time because /latest caps response at 30 pairs).
      const needLatest = uniqueIds.filter(
        (m) => !initial[m] || onlyPumpfunCurve(m, v1List),
      );
      if (!needLatest.length) return initial;

      const chunks = [];
      for (let i = 0; i < needLatest.length; i += 4) {
        chunks.push(needLatest.slice(i, i + 4));
      }
      const latestLists = await Promise.all(
        chunks.map((chunk) =>
          json(dex + "/latest/dex/tokens/" + chunk.join(","))
            .then(body=>{const at=Date.now();return latestPairList(body).map(p=>({...p,receiptAt:at}));})
            .catch((error) => {
              for (const mint of chunk) diagnostics[mint] = providerCode(error);
              return [];
            }),
        ),
      );
      const mergedLatest = latestLists.flat();
      const fixedList = replaceDeadCurvePairs(needLatest, v1List, mergedLatest);
      const result = pairs(fixedList);
      for (const mint of needLatest) {
        if (!result[mint] && !diagnostics[mint]) {
          diagnostics[mint] = rejectedPairCode(mint, [...v1List, ...mergedLatest]);
        }
      }
      return result;
    },
    async backup(m) {
      if (!env.BIRDEYE_API_KEY || !validBirdeyeMint(m) || !query) return null;
      const cap=keyedFallbackCap();
      if(!cap)return null;
      // DB-owned paced slot, UTC cap shared with TypeScript fallback. Missing
      // receipt or DB error suppresses the optional request.
      const slot=await query(`INSERT INTO provider_slots(provider,next_at) VALUES('birdeye',clock_timestamp()+interval '1100 ms')
        ON CONFLICT(provider) DO UPDATE SET next_at=clock_timestamp()+interval '1100 ms'
        WHERE provider_slots.next_at<=clock_timestamp() AND (provider_slots.backoff_until IS NULL OR provider_slots.backoff_until<=clock_timestamp())
        RETURNING provider`);
      if(slot?.length!==1)return null;
      const admission=await query(`INSERT INTO provider_daily_admissions(provider,day_utc,admitted)
        VALUES('birdeye',(clock_timestamp() AT TIME ZONE 'UTC')::date,1)
        ON CONFLICT(provider,day_utc) DO UPDATE SET admitted=provider_daily_admissions.admitted+1
        WHERE provider_daily_admissions.admitted<$1 RETURNING admitted`,[cap]);
      if(admission?.length!==1)return null;
      let body;
      try {body=await json(
        "https://public-api.birdeye.so/defi/token_overview?address="+encodeURIComponent(m),
        {headers:{"accept":"application/json","x-chain":"solana","X-API-KEY":env.BIRDEYE_API_KEY}},4500);
      }catch(error){
        await query("INSERT INTO provider_calls(provider,status) VALUES('birdeye',$1)",[error.status??0]);
        const delay=providerCooldown(error.status??0,error.retryAfter);
        if(delay)await query(`UPDATE provider_slots SET backoff_until=GREATEST(COALESCE(backoff_until,clock_timestamp()),clock_timestamp()+($1*interval '1 millisecond')),
          next_at=GREATEST(next_at,clock_timestamp()+($1*interval '1 millisecond')) WHERE provider='birdeye'`,[delay]);
        throw error;
      }
      await query("INSERT INTO provider_calls(provider,status) VALUES('birdeye',200)");
      const {data}=body;
      if (
        data?.address !== m ||
        ![data.price, data.mc ?? data.marketCap, data.liquidity].every(
          Number.isFinite,
        )
      )
        return null;
      return {
        price: data.price,
        mc: data.mc ?? data.marketCap,
        liq: data.liquidity,
      };
    },
    cached: query ? (mints, at) => query(cachedMarketsSql,[mints,at]) : null,
    async secondary(m, pair, observedAt = Date.now()) {
      if (!valid(m)) return null;
      const base = "https://api.geckoterminal.com/api/v2/networks/solana/";
      // Query the actual pool directly. A token's highest-volume pool can change.
      const path = pair ? "pools/" + encodeURIComponent(pair) : "tokens/" + m + "/pools";
      const {data} = await json(base + path, {}, 1400);
      const list = Array.isArray(data) ? data : [data];
      const p = list.filter(x => x?.relationships?.base_token?.data?.id === "solana_"+m &&
        x.attributes?.address && (!pair || x.attributes.address === pair) &&
        !/^(pumpfun|pump-fun)$/.test(x.relationships?.dex?.data?.id))
        .sort((a,b)=>Number(b.attributes.reserve_in_usd)-Number(a.attributes.reserve_in_usd))[0]?.attributes;
      if (!p) return null;
      const created = typeof p.pool_created_at === "string" ? Date.parse(p.pool_created_at) : NaN;
      const age = created > 0 && created <= observedAt ? Math.floor((observedAt-created)/60000) : null;
      return {mint:m,pair:p.address,receivedAt:Date.now(),price:p.base_token_price_usd,mc:p.market_cap_usd,
        liq:p.reserve_in_usd,volume:p.volume_usd?.h1,buys:p.transactions?.m5?.buys,
        sells:p.transactions?.m5?.sells,change:p.price_change_percentage?.m5,
        hour:p.price_change_percentage?.h1,age};
    },
    async safety(m) {
      const key = env.GMGN_API_KEY?.trim();
      const params = new URLSearchParams({chain:"sol",address:m,timestamp:String(Math.floor(Date.now()/1000)),client_id:crypto.randomUUID()});
      const gmgnRead=async()=>{
        const raw=env.KEEL_AGENT_GMGN_DAILY_CAP??"0",cap=/^\d{1,3}$/.test(raw)?Number(raw):0;
        if(!key||!query||cap<=0||cap>100)return null;
        try{
          const admitted=await query(`WITH slot AS(
            INSERT INTO provider_slots(provider,next_at) VALUES('gmgn-agent',clock_timestamp()+interval '1300 ms')
            ON CONFLICT(provider) DO UPDATE SET next_at=clock_timestamp()+interval '1300 ms'
            WHERE provider_slots.next_at<=clock_timestamp() AND (provider_slots.backoff_until IS NULL OR provider_slots.backoff_until<=clock_timestamp()) RETURNING provider)
            INSERT INTO provider_daily_admissions(provider,day_utc,admitted)
            SELECT 'gmgn-agent',(clock_timestamp() AT TIME ZONE 'UTC')::date,1 FROM slot
            ON CONFLICT(provider,day_utc) DO UPDATE SET admitted=provider_daily_admissions.admitted+1
            WHERE provider_daily_admissions.admitted<$1 RETURNING admitted`,[cap]);
          if(admitted?.length!==1)return null;
          const result=await json("https://openapi.gmgn.ai/v1/token/info?"+params,{headers:{"X-APIKEY":key}},2500);
          await query("INSERT INTO provider_calls(provider,status) VALUES('gmgn-agent',200)");
          return result;
        }catch(error){
          try{
            const status=error.status??0,delay=providerCooldown(status,error.retryAfter);
            await query("INSERT INTO provider_calls(provider,status) VALUES('gmgn-agent',$1)",[status]);
            if(delay)await query(`UPDATE provider_slots SET backoff_until=GREATEST(COALESCE(backoff_until,clock_timestamp()),clock_timestamp()+($1*interval '1 millisecond')) WHERE provider='gmgn-agent'`,[delay]);
          }catch{}
          return null;
        }
      };
      const [report, gmgn] = await Promise.all([
        json("https://api.rugcheck.xyz/v1/tokens/" + m + "/report"),
        gmgnRead(),
      ]);
      const info=gmgn?.data?.data ?? gmgn?.data;
      const rate=info?.address===m && Number(gmgn.code??0)===0 &&
        Number(gmgn.data?.code??0)===0 ? Number(info.stat?.top_10_holder_rate) : null;
      return {...report,gmgnTop10Rate:rate};
    },
    async think(q, {routesLog=[],cooldowns={},researchKey=null,shadowBatch=null}={}) {
      if (shadowBatch) {
        const rows = await contexts(shadowBatch,query);
        for (const row of rows) console.info("Keel shadow", JSON.stringify({row,
          dryRunBytes:[200,350,500].map(n=>Buffer.byteLength(JSON.stringify(compact(row,n))))}));
        return null;
      }
      const deadline=Date.now()+29000;
      // Match src/lib/ai/usage-log.ts: Vercel OIDC first, then KEEL_AI_API_KEY.
      // Never use the stale AI_GATEWAY_API_KEY.
      let gateway = env.VERCEL_OIDC_TOKEN?.trim() || "";
      if (!researchKey && !gateway && env.VERCEL) {
        try {
          gateway = (await getVercelOidcToken()) || "";
        } catch {
          warn("Gateway identity");
        }
      }
      if (!gateway) gateway = env.KEEL_AI_API_KEY?.trim() || "";

      const routes = researchKey ? [["Groq","groq","https://api.groq.com/openai/v1",researchKey,"openai/gpt-oss-120b"]] : [
        [
          "Gateway",
          "vercel-ai-gateway",
          "https://ai-gateway.vercel.sh/v1",
          gateway,
          "google/gemini-2.5-flash",
        ],
        [
          "Groq",
          "groq",
          "https://api.groq.com/openai/v1",
          env.GROQ_API_KEY,
          "openai/gpt-oss-120b",
        ],
        [
          "OpenRouter",
          "openrouter",
          "https://openrouter.ai/api/v1",
          env.OPENROUTER_API_KEY,
          "google/gemma-4-31b-it:free",
        ],
        [
          "OpenRouter GLM",
          "openrouter",
          "https://openrouter.ai/api/v1",
          env.OPENROUTER_API_KEY,
          "z-ai/glm-5.3:free",
        ],
      ];

      if(!researchKey){const gatewayRoute=routes.shift();if(gatewayRoute)routes.push(gatewayRoute);}
      const { mint, symbol, ...facts } = q;
      const threshold = (q.wallets || 0) >= 2 ? 80 : 85;
      const prompt = [
        "You are a disciplined Solana paper-trade risk reviewer. You may only support, defer (WAIT), or veto an entry that ALREADY passed all hard gates.",
        `Hard gates already verified: market cap $11K-$600K, liquidity >= $${(researchKey ? researchDepth : policy.depth) / 1000}K, pool age >= 10 min, 5m change -10%..+60%, 1h change -30%..+500%, 1h volume >= $5K, 5m buys >= 12 and buys > sells, RugCheck clean (not rugged, mint & freeze revoked, norm score < 70, insiders < 30%, top-10 <= 45%).`,
        researchKey ? "Research C: evaluate the market and safety evidence without applying a score threshold." : "Scoring rubric: 70 base + 10 if liquidity >= $20K + 10 if 5m buys >= 1.5x sells + 10 if 1h volume >= $15K. Entry threshold is " +
          threshold +
          " (85 standard, 80 with >=2 tracked wallets). This candidate scored " +
          q.score +
          ".",
        "Units: mc, liq, volume (1h) are USD; buys/sells and change are 5m; hour is 1h % change; age is minutes; rug is RugCheck normalised score (0-100, lower is safer).",
        "Rules: Base your reason and risk strictly on the numeric facts below — never contradict them (e.g., do not claim thin liquidity when liq >= $20K). Veto only on genuine numeric weaknesses (e.g., overextended 1h pump, weak buy/sell ratio, elevated rug score, or liq/mc imbalance).",
        'Return ONLY valid JSON: {"action": "SUPPORT" | "WAIT" | "VETO", "reason": "concise metric-backed thesis or veto reason (max 160 chars)", "risk": "specific numeric invalidation trigger (e.g. Liq < $15K or 5m sells > buys) — NEVER write literal placeholder words like invalidation or risk"}.',
        "Use 8–160 characters for reason and 8–140 for risk. Write complete statements, no placeholders, no reasoning transcript. Respond immediately with the three JSON fields.",
        "Facts: " + JSON.stringify(facts),
      ].join("\n");

      for (const [name, providerSlug, url, credential, model] of routes) {
        const key=credential?.trim();
        const trace={name,status:null,code:"NO_KEY"};
        routesLog.push(trace);
        if (!key) continue;
        if(cooldowns[providerSlug]>Date.now()){
          Object.assign(trace,{code:"COOLDOWN",until:cooldowns[providerSlug]});
          continue;
        }
        const remaining=deadline-Date.now();
        if(remaining<1000){trace.code="TIME_BUDGET";continue}
        if(query||env.NODE_ENV!=="test"){if(!await claimModel(query,providerSlug,model)){trace.code="MODEL_CAP_OR_COOLDOWN";continue;}}
        let promptTokens = null;
        let completionTokens = null;
        let usageCost = null;
        try {
          const body = {
            model,
            max_tokens: 1800,
            messages: [{ role: "user", content: prompt }],
          };
          if (name === "Gateway" || name === "Groq") {
            body.response_format={type:"json_schema",json_schema:{name:"entry_review",strict:true,schema:{
              type:"object",additionalProperties:false,required:["action","reason","risk"],
              properties:{action:{type:"string",enum:["SUPPORT","WAIT","VETO"]},reason:{type:"string"},risk:{type:"string"}}
            }}};
          }
          if (name === "Groq" || name === "Gateway") {
            body.reasoning_effort = "low";
          }
          const data = await json(
            url + "/chat/completions",
            {
              method: "POST",
              headers: {
                authorization: "Bearer " + key,
                "content-type": "application/json",
              },
              body: JSON.stringify(body),
            },
            Math.min(12000,remaining),trace,
          );
          promptTokens = data?.usage?.prompt_tokens ?? null;
          completionTokens = data?.usage?.completion_tokens ?? null;
          usageCost = data?.usage?.cost ?? null;

          const choice = data?.choices?.[0];
          const reasoning = data?.usage?.completion_tokens_details?.reasoning_tokens;
          if (Number.isFinite(reasoning)) trace.reasoningTokens = reasoning;
          if (choice?.finish_reason === "length") throw Error("Truncated review");
          if (choice?.message?.refusal || (choice?.finish_reason && choice.finish_reason !== "stop"))
            throw Error("Invalid review action");
          const parsed = parseReviewResponse(choice?.message?.content ?? choice?.message?.parsed);
          const costUsd = estimateCostUsd(
            providerSlug,
            model,
            promptTokens,
            completionTokens,
            usageCost,
          );
          if (onAiUsage) {
            await onAiUsage({
              feature: "agent_review",
              mint: mint || null,
              provider: providerSlug,
              model,
              promptTokens,
              completionTokens,
              costUsd,
              ok: true,
            });
          }
          trace.code=parsed.action;
          return {
            model,
            provider: providerSlug,
            action: parsed.action,
            reason: parsed.reason,
            risk: parsed.risk,
          };
        } catch (e) {
          trace.code=providerCode(e);
          if(query)await modelBackoff(query,providerSlug,model,trace.status);
          if(trace.status===429 || trace.status>=500 || trace.code==="TIMEOUT"){
            const delay=e.retryMs || (trace.status===429? 900000:60000);
            trace.until=cooldowns[providerSlug]=Date.now()+Math.min(86400000,delay);
          }
          if (onAiUsage) {
            const costUsd = estimateCostUsd(
              providerSlug,
              model,
              promptTokens,
              completionTokens,
              usageCost,
            );
            await onAiUsage({
              feature: "agent_review",
              mint: mint || null,
              provider: providerSlug,
              model,
              promptTokens,
              completionTokens,
              costUsd,
              ok: false,
            });
          }
          warn(name, e);
        }
      }
      return null;
    },
  };
}
