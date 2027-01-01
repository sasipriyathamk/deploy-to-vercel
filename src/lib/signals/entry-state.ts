import {TTL,type Entry} from "./entry";
import type {EntryView,Signal} from "./store";

export function entryState(e:Entry,now:number){
  if(e.reasons.some(s=>/^(Risk check|Excluded)/.test(s)))return "Blocked";
  if(e.cooldownUntil!=null&&now<e.cooldownUntil)return "Cooldown";
  if(e.score==null||now-e.at>=TTL||e.at>now||e.reasons.some(s=>/^(Incomplete or stale safety|Missing hourly|Need a second same-pool|Confidence awaiting|Quote mismatch|Quote older)/.test(s)))return "Data pending";
  if(e.reasons.some(s=>/^(MC outside|Need \$8,500 liquidity)/.test(s)))return "Blocked";
  return e.ready?"Ready":"Watching";
}

export function safetyRefreshCandidate(entries:EntryView[],now:number){
  const candidates=entries.filter(e=>{
    if(e.score==null||e.score<65||e.qualification==null||
      !e.reasons.includes("Incomplete or stale safety checks")||
      (e.cooldownUntil!=null&&now<e.cooldownUntil)||
      (e.safetyAt!==0&&now-e.safetyAt<30*60000))return false;
    // Prewarm one near-ready market condition, never relax the actual entry gate.
    const remaining=e.reasons.filter(s=>s!=="Incomplete or stale safety checks"&&s!=="Score below 80");
    return remaining.length===0||(remaining.length===1&&(
      (remaining[0]==="Move declining, extended or inconsistent"&&e.move!=null&&e.move>=-10&&e.move<=0)||
      (remaining[0]==="5m volume below pace or missing"&&e.pace!=null&&e.pace>=.5)||
      (remaining[0]==="Need 10 swaps and 52% buys over 5m"&&e.trades>=6&&e.share!=null&&e.share>=.45)
    ));
  }).sort((a,b)=>(b.score??0)-(a.score??0)||Number(b.runnerMultiple!=null)-Number(a.runnerMultiple!=null)||a.safetyAt-b.safetyAt||a.mint.localeCompare(b.mint));
  // Rotate the strongest five so a provider failure cannot monopolize the next run.
  return candidates.length?candidates[Math.floor(now/120000)%Math.min(5,candidates.length)]:undefined;
}

// The server recorded an immutable qualifying event; a later sample cannot erase it.
export function notifyRecorded(s:Signal,now:number,optIn:number,last:number){
  return s.at>optIn&&s.at<=now&&s.entry.at<=s.at&&now-s.entry.at<TTL&&s.at>last;
}
