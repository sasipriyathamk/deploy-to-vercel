import {isSolanaAddress} from "@/lib/logic/address";
export const LEGACY_COHORT_CAP=1200;
export const LEGACY_V1_EVALUATION_CAP=200;
export const LEGACY_BUY_RECEIPT_CAP=500;
export const LEGACY_BUY_LOOKBACK_DAYS=30;
export function legacyFeedLimit(value:unknown,cap=200){const n=typeof value==="number"||typeof value==="string"&&value.trim()?Number(value):NaN;return Number.isFinite(n)?Math.max(10,Math.min(cap,Math.floor(n))):80;}
export function legacyMinConf(value:unknown){const n=Number(value);return Number.isFinite(n)?Math.max(0,Math.min(100,n)):0;}
export function legacySearch(value:unknown){return typeof value==="string"?value.trim().slice(0,100):"";}
export function legacySearchMatch(c:{mint:string;symbol:string;name:string|null},q:string){if(!q)return true;if(isSolanaAddress(q))return c.mint===q;const lower=q.toLowerCase();return c.symbol.toLowerCase().includes(lower)||(c.name?.toLowerCase().includes(lower)??false)||c.mint.toLowerCase().includes(lower);}
export function legacyV1Filter<T extends {combined:{verdict:string};runState:{phase:string}}>(items:readonly T[],opts:{verdict?:string;phase?:string;limit:number;uncapped?:boolean}){const matched=items.filter(i=>(!opts.verdict||opts.verdict==="all"||i.combined.verdict===opts.verdict)&&(!opts.phase||opts.phase==="all"||i.runState.phase===opts.phase));return {matched:matched.length,displayed:opts.uncapped?matched:matched.slice(0,opts.limit)};}
export function legacySelectedBuyerLabel(card:{selectedBuyers:readonly {label:string}[];selectedBuyerScope?:{available:boolean;days:number;capped:boolean}}){const scope=card.selectedBuyerScope;if(!scope?.available)return "Buyer receipts unavailable";const labels=[...new Set(card.selectedBuyers.map(b=>b.label).filter(Boolean))];if(!labels.length)return `No dated receipts in ${scope.days}d`;return `${labels.slice(0,3).join(" + ")}${labels.length>3?" +"+(labels.length-3):""} · ${scope.days}d${scope.capped?" · capped sample":" retained"}`;}
