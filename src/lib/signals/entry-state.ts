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
  const candidates=entries.filter(e=>e.score!=null&&e.score>=65&&e.qualification!=null&&
    e.reasons.includes("Incomplete or stale safety checks")&&
    !(e.cooldownUntil!=null&&now<e.cooldownUntil)&&
    e.reasons.every(s=>s==="Incomplete or stale safety checks"||s==="Score below 80")&&
    (e.safetyAt===0||now-e.safetyAt>=30*60000))
    .sort((a,b)=>(b.score??0)-(a.score??0)||a.safetyAt-b.safetyAt||a.mint.localeCompare(b.mint));
  // Rotate the strongest five so a provider failure cannot monopolize the next run.
  return candidates[Math.floor(now/120000)%Math.min(5,candidates.length)];
}

// The server recorded an immutable qualifying event; a later sample cannot erase it.
export function notifyRecorded(s:Signal,now:number,optIn:number,last:number){
  return s.at>optIn&&s.at<=now&&s.entry.at<=s.at&&now-s.entry.at<TTL&&s.at>last;
}
