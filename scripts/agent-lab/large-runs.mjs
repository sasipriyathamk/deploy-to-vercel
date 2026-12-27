import {runnerSignal} from '../../src/lib/research/runner.mjs'
import fs from 'node:fs'
const read=n=>JSON.parse(fs.readFileSync(n+'.json'))
const d=new Map(Array.from({length:8},(_,i)=>read('d'+i)).flat())
const ranks=new Map(),result=[]
for(const [m,t,price,mc,liq,conf,mom,,,,,,flow] of read('rank')){
 if(!ranks.has(m)) ranks.set(m,[])
 ranks.get(m).push({at:t*1000,price,mc,liq,conf,mom,flow,source:'rank'})
}
for(const [m,symbol,start,base,,,,,,,,source] of read('locks')){
 const a=d.get(m)||[],h=a.map(([t,p])=>[1000*t,p])
 const peak=Math.max(...a.map(v=>v[1]))/base
 const row={m,symbol,source,peak,start}
 result.push(row)
 for(const q of (ranks.get(m)||[]).sort((a,b)=>a.at-b.at)){
  if(q.at>start*1000+7*86400000) break
  const s=runnerSignal(q,q,h,q.at)
  if(!s || (process.argv.includes("--strict") && s.reasons.length<2))continue
  Object.assign(row,s,{source})
  const i=a.findIndex(([t])=>t>q.at/1000)
  if(i<0||a[i][0]-q.at/1000>600)break
  const [t,p]=a[i]; row.fill=t;row.mult=p/base
  const v=a.slice(i);row.remaining=Math.max(...v.map(x=>x[1]))/p
  for(const hours of [1,6,24]){
   const j=v.findIndex(x=>x[0]>=t+3600*hours)
   if(j<0||v[j][0]>t+3600*hours+600||v.slice(1,j+1).some((x,k)=>x[0]-v[k][0]>900))continue
   const path=v.slice(0,j+1).map(x=>x[1]/p)
   row['max'+hours]=Math.max(...path);row['net'+hours]=(path.at(-1)-1)*100-5
   row['first'+hours]=path.find(x=>x>=3||x<=.5)??null
  }
  break
 }
}
fs.writeFileSync(process.argv.includes('--strict')?'strict.json':'large.json',JSON.stringify(result))
