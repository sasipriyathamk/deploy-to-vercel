// Conservative UTF-8 byte budgets for offline prompt sizing. Never sent to a model.
export function compact(context,limit) {
  const out={};
  for(const [key,value] of Object.entries(context)) {
    if(Buffer.byteLength(JSON.stringify({...out,[key]:value}))<=limit) out[key]=value;
  }
  return out;
}
