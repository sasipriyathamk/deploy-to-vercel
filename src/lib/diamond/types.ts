export type Sample = {
  at: string // ISO UTC
  mc: number
  price?: number | null
  liq?: number | null
  confidence?: number | null
  holders?: number | null
  smart?: number | null
  bundler?: number | null // fraction
  insider?: number | null
  dev?: number | null
  top10?: number | null
  safety?: number | null
  buyShare?: number | null // percent 0–100
  pace?: number | null // five minute volume / hourly average five minutes
  volume5m?: number | null
  trades5m?: number | null
  returning?: number | null // prior buy before recent window, then a recent tracked buy
  wallets?: number | null // distinct recent tracked wallets
  posts?: number | null
  social?: string | null
  migrated?: boolean
  conflict?: boolean
  lock?: boolean
  source: string
}
export type Metadata = {name?:string|null; image?:string|null; confidence?:number|null; confidenceAt?:string|null; holders?:number|null; smart?:number|null; bundler?:number|null; insider?:number|null; dev?:number|null; top10?:number|null; safety?:number|null; holderAt?:string|null; dex?:string|null; social?:string|null; socialAt?:string|null; website?:string|null; telegram?:string|null; twitter?:string|null};
export type Series = {mint:string; symbol:string; metadata?:Metadata; samples: Sample[]; recorded?: {kind:Kind;at:string;mc:number;reason:string;prospective:boolean}[]}
export type Kind = 'Momentum'|'Migration'|'Survival'|'Revival'|'Second wave'|'Wallets'|'Social'|'Distribution'
export type Signal = {kind:Kind; at:string; mc:number; reason:string; peak:number|null; low:number|null; latest:number|null; recorded?:boolean; prospective?:boolean} // multiples from signal
export type Candidate = {mint:string; symbol:string; metadata?:Metadata; first:Sample; latest:Sample; peakMc:number; score:number; coverage:number; risks:string[]; evidence:string[]; signals:Signal[]; locks:Sample[]; stale:boolean}
export type Board = {updatedAt:string; rows:Candidate[]; warning?:string; scopeLimit?:number; research?:import("@/lib/research/types").ResearchEvidence[]; researchUnavailable?:boolean}
