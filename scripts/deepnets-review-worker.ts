/** User-operated one-job worker: waits for an explicit Review click, then exits.
 * No scheduled research or credit consumption. Provider permission needed for recurring/bulk use.
 */
import { chromium } from "playwright";
import { isSolanaAddress } from "../src/lib/logic/address";
const base=process.env.KEEL_REVIEW_URL||"https://deploy-to-vercel-three.vercel.app";
const endpoint=new URL("/api/deepnets-capture",base);
const passcode=process.env.KEEL_WRITE_PASSCODE;
const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
async function post(body:Record<string,unknown>){
  const res=await fetch(endpoint,{method:"POST",headers:{"content-type":"application/json","x-keel-passcode":passcode!},
    body:JSON.stringify(body),redirect:"error",signal:AbortSignal.timeout(20000)});
  if(!res.ok)throw new Error("Keel HTTP "+res.status);
  return await res.json();
}
async function main(){
  if(!passcode||endpoint.protocol!=="https:"||endpoint.username||endpoint.password)throw new Error("Set KEEL_WRITE_PASSCODE and a trusted HTTPS KEEL_REVIEW_URL");
  console.log("Waiting for a single Review capture request (up to 15 minutes)...");
  let job:{mint:string;lease:string}|null=null;
  const end=Date.now()+15*60000;
  while(Date.now()<end){
    job=(await post({action:"claim"})).job;
    if(job)break;
    await sleep(30000);
  }
  if(!job){console.log("No capture requested; exiting.");return}
  const {mint,lease}=job;
  if(!isSolanaAddress(mint))throw Error("Invalid job mint");
  let browser:Awaited<ReturnType<typeof chromium.launch>>|undefined;
  let evidence:null|{url:string;text:string;visibleMintConfirmed:boolean}=null;
  let reason="Public report unavailable";
  try{
    browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||undefined});
    const page=await browser.newPage();
    const url="https://deepnets.ai/token/"+mint;
    const res=await page.goto(url,{waitUntil:"domcontentloaded",timeout:30000});
    if(!res?.ok())throw Error("Public page unavailable (HTTP "+(res?.status()??"unknown")+")");
    await page.getByRole("heading",{name:"Liquidity",exact:true}).waitFor({state:"visible",timeout:45000});
    const link=page.locator('a[href="https://solscan.io/token/'+mint+'"]');
    if(page.url()!==url||await link.count()===0||!await link.first().isVisible())throw Error("Token identity could not be verified");
    const text=await page.locator("body").innerText();
    if(text.length>30000)throw Error("Rendered report exceeded size limit");
    evidence={url:page.url(),text,visibleMintConfirmed:true};
  }catch(error){reason=String((error as Error).message).split("\n")[0].slice(0,200)}
  finally{await browser?.close().catch(()=>{})}
  await post({action:"finish",mint,lease,evidence,reason});
  console.log(evidence?"Draft returned to Review. Check it before saving.":"Capture could not complete. Check Review.");
}
main().catch(error=>{console.error(String(error.message).split("\n")[0]);process.exitCode=1});
