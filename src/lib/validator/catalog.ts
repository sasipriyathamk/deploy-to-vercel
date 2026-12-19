export type Rule = { path: string; type?: "number" | "array" | "object" | "string" | "boolean" };
export type Probe = {
  id: string; route: string; method: "GET" | "POST" | "PATCH"; mode: "read" | "protected" | "contract" | "cron" | "premium";
  rules?: Rule[]; sample?: "lock" | "alert"; expectedEmpty?: string[]; maxAgeMinutes?: number;
};
const rule = (path: string, type?: Rule["type"]): Rule => ({ path, type });
const cron = (name: string, maxAgeMinutes?: number): Probe =>
  ({ id: "cron/"+name, route: "/api/cron/"+name, method: "GET", mode: "cron", maxAgeMinutes });
const contract = (route: string, method: Probe["method"]="POST", mode: Probe["mode"]="contract", sample?: Probe["sample"]): Probe =>
  ({ id: method+" "+route, route, method, mode, sample });
export const catalog: Probe[] = [
  {id:"health",route:"/api/health",method:"GET",mode:"read",rules:[rule("ok","boolean"),rule("database","string"),rule("queue"),rule("runs"),rule("dataQuality")]},
  {id:"db-usage",route:"/api/db-usage",method:"GET",mode:"contract"}, // May call Neon management API.
  {id:"desk/locked",route:"/api/desk/locked?limit=1",method:"GET",mode:"read",rules:[rule("items","array"),rule("total","number"),rule("matches","number"),rule("summary","object"),rule("items.0.mint","string"),rule("items.0.at","number"),rule("items.0.lock","number")],expectedEmpty:["otherGains"]},
  {id:"desk/token",route:"/api/desk/token/[mint]",method:"GET",mode:"read",sample:"lock",rules:[rule("t","object"),rule("t.mint","string"),rule("t.lock","number"),rule("t.lockScore","number"),rule("t.safety","number"),rule("t.momentum","number"),rule("t.flow","number"),rule("t.smart","number"),rule("t.top","number"),rule("t.latest","object"),rule("evidence","object"),rule("snapshots","array"),rule("series","array"),rule("ratings"),rule("flow","array")],expectedEmpty:["rankHolders","story","theses"]},
  {id:"desk/replay",route:"/api/desk/replay?day=[day]",method:"GET",mode:"read",rules:[rule("at","number"),rule("rows","array")]},
  {id:"desk/manual",route:"/api/desk/manual/[mint]",method:"GET",mode:"protected",sample:"lock",rules:[rule("revision","number"),rule("status","string")],expectedEmpty:["history","social","fomo","manual","intel","socialNotes","fomoText","deepnetsNotes","lesson","reason","editor","updated"]},
  contract("/api/desk/manual/[mint]","POST","contract","lock"),
  {id:"pro-alerts",route:"/api/pro-alerts?limit=1",method:"GET",mode:"read",rules:[rule("alerts","array")],expectedEmpty:["nextOffset"]},
  {id:"pro-alerts/stats",route:"/api/pro-alerts/stats?limit=1",method:"GET",mode:"read",rules:[rule("rules","object"),rule("summary","object"),rule("groups","array"),rule("trades","array")],expectedEmpty:["nextOffset"]},
  {id:"pro-alerts/token",route:"/api/pro-alerts/[mint]",method:"GET",mode:"read",sample:"alert",rules:[rule("alert","object")]},
  {id:"deepnets-capture",route:"/api/deepnets-capture?mint=[mint]",method:"GET",mode:"protected",sample:"lock",rules:[],expectedEmpty:["job"]},
  contract("/api/deepnets-capture"),
  contract("/api/deepnets-reviews"),
  contract("/api/public-mentions","POST","premium","lock"),
  contract("/api/social-research","POST","premium","lock"),
  contract("/api/chankeel/tools","POST","premium","lock"),
  contract("/api/pumpfomo","POST","premium","lock"),
  contract("/api/token-ai/[mint]","GET","premium","lock"),
  contract("/api/token-fomo/[mint]","GET","premium","lock"),
  ...["token-safety","token-safety-history","social-research","holder-graph"].map(endpoint=>({id:"deepnets/"+endpoint,route:"/api/deepnets-api?mint=[mint]&endpoint="+endpoint,method:"POST",mode:"premium",sample:"lock"} as Probe)),
  contract("/api/figures"),contract("/api/figures","PATCH"),
  {id:"omega",route:"/api/omega",method:"GET",mode:"read",rules:[rule("now","number"),rule("version","string"),rule("items","array")]},
  contract("/api/webhooks/helius"),
  ...[cron("alerts"),cron("archive",420),cron("buyer-quality"),cron("capture"),cron("gains",45),cron("keelo"),cron("live"),cron("omega"),cron("parse",15),cron("poll",20),cron("pro-alerts"),cron("recheck",45),cron("socials"),cron("sources"),cron("wallet-follow"),cron("wallet-scan")],
  {id:"validator",route:"/api/validator",method:"GET",mode:"contract"},
  cron("validator"),
];
