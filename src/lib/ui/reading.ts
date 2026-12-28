export function quoteState(mc: number|null, at: number|null, now:number) {
  if (mc == null || !Number.isFinite(mc) || mc<=0) return "Missing quote";
  if (!at || !Number.isFinite(at) || at<0 || at>now) return "Time unverified";
  return now-at<=900_000 ? "Recent quote" : now-at<=3_600_000 ? "Older quote" : "Stale quote";
}
export function detailView(view: unknown) {
  return view==="timeline" || view==="evidence" ? view : "overview";
}

export function usableCap(pair:{chainId?:string; marketCap?:number}, mint:string|undefined, batch:string[]){
  return pair.chainId==="solana" && !!mint && batch.includes(mint) &&
    Number.isFinite(pair.marketCap) && (pair.marketCap??0)>0;
}
