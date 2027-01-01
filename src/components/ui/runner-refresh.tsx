"use client";
import {useEffect} from "react";
import {useRouter} from "next/navigation";
export function RunnerRefresh(){
 const router=useRouter();
 useEffect(()=>{
  const tick=()=>{if(document.visibilityState==="visible")router.refresh()};
  const timer=window.setInterval(tick,60_000);
  return ()=>window.clearInterval(timer);
 },[router]);
 return null;
}
