// Feed the JSON array returned by rf-training.sql on stdin. No database credentials.
import {readFileSync} from "node:fs"
const transform=x=>x.map((v,i)=>v==null?null:i===0||i===1||i===4?Math.log1p(Math.max(0,v)):i===5?Math.asinh(v/100):v)
function train(rows){
const avg=x=>x.reduce((a,b)=>a+b,0)/x.length
const X=rows.map(r=>transform(r[2]))
const mean=X[0].map((_,i)=>avg(X.map(x=>x[i]).filter(Number.isFinite)))
const sd=mean.map((m,i)=>Math.sqrt(avg(X.map(x=>((x[i]??m)-m)**2)))||1)
const norm=x=>[1,...x.map((v,i)=>Math.max(-4,Math.min(4,((v??mean[i])-mean[i])/sd[i])))]
const z=X.map(norm)
const weights=[3,4,5,6].map(k=>{
const w=Array(8).fill(0)
for(let step=0;step<300;step++){
const grad=w.map((a,j)=>j?10*a:0)
for(let i=0;i<rows.length;i++){
 const err=1/(1+Math.exp(-w.reduce((s,b,j)=>s+b*z[i][j],0)))-Number(rows[i][k])
 for(let j=0;j<8;j++)grad[j]+=err*z[i][j]
}
for(let j=0;j<8;j++)w[j]-=.4*grad[j]/rows.length
}
return w})
const times=rows.filter(r=>r[3]).map(r=>r[7]).sort((a,b)=>a-b)
return {mean,sd,weights,n:rows.length,medianWinMinutes:times[Math.floor(times.length/2)],nWins:times.length}
}
function score(model,x){
 const {mean,sd,weights}=model
 const z=[1,...transform(x).map((v,i)=>Math.max(-4,Math.min(4,((v??mean[i])-mean[i])/sd[i])))]
 return weights.map(w=>1/(1+Math.exp(-w.reduce((s,b,j)=>s+b*z[j],0))))
}
const rows=JSON.parse(readFileSync(0,"utf8"))
const models=[0,30].map(g=>{
 const part=rows.filter(x=>x[0]===g)
 const model=train(part.filter(x=>!x[1]))
 const test=part.filter(x=>x[1])
 const p=test.map(x=>score(model,x[2]))
 for(let k=0;k<4;k++){
  const y=test.map(x=>Number(x[k+3]))
  const pos=y.reduce((s,v)=>s+v,0)
  const pairs=pos*(y.length-pos)
  const concordant=p.reduce((s,a,i)=>s+(y[i]?p.reduce((t,b,j)=>t+(y[j]?0:a[k]>b[k]?1:a[k]===b[k]?.5:0),0):0),0)
  console.error({g,k,n:y.length,pos,auc:pairs?concordant/pairs:null,brier:p.reduce((s,a,i)=>s+(a[k]-y[i])**2,0)/y.length})
 }
 return model
})
console.log(JSON.stringify(models,null,2))
