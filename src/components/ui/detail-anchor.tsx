"use client";
import {useEffect} from "react";
import {useRouter} from "next/navigation";
export function DetailAnchor({view}:{view:string}) {
  const router=useRouter();
  useEffect(()=>{
    function follow(){
      const {hash,pathname}=window.location;
      const target=hash==="#market-history"?"timeline":
        ["#observations","#socials","#keywords","#research-brief","#theses","#tracked-wallet-buys"].includes(hash)?"evidence":null;
      if(target && target!==view) router.replace(pathname+"?view="+target+hash);
    }
    follow();
    window.addEventListener("hashchange",follow);
    return ()=>window.removeEventListener("hashchange",follow);
  },[view,router]);
  return null;
}
