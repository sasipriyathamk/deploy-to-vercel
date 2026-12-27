export const eligible = (stamp,at) => stamp != null && new Date(stamp).getTime() <= at;

export function capture(row,at) {
  if (!eligible(row.completed_at,at)) return null;
  const age = at-new Date(row.completed_at).getTime();
  const fields = {};
  for (const [name,[source,status,value,fetchedAt]] of Object.entries(row.signals || {})) {
    const ok = name==="website" ? typeof value==="boolean" :
      name==="holder_count" ? source!=="rugcheck" && Number.isSafeInteger(value) && value>0 :
      Number.isFinite(value) && value>=0 && value<=100;
    fields[name] = {source,value:source && status==="landed" && eligible(fetchedAt,at) && ok && age<=120000 ? value : null};
  }
  return {at:row.completed_at,kind:row.kind,status:row.status,ageMs:age,fields};
}

export function path(samples,at) {
  const points=(samples || []).filter(([t,p])=>eligible(t,at) && Number.isFinite(p) && p>0);
  if (!points.length) return null;
  let high=0, low=0, waves=0, dipped=false;
  for(const [,price] of points) {
    if(dipped && price>=high) { waves++; dipped=false; }
    high=Math.max(price,high);
    if(price<=high*.8) dipped=true;
    low=Math.min(low,price/high-1);
  }
  const [last,price,flow]=points.at(-1);
  return {last,n:points.length,waves,maxDrawdown:low,drawdown:price/high-1,flow:flow??null};
}
