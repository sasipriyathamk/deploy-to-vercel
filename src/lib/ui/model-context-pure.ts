import type {ModelContext} from "./model-context";
export function freshV2(at:string|null,now:number){const age=at?now-Date.parse(at):Infinity;return age>=0&&age<=20*60000;}
export function timelySetup(c:ModelContext){if(!c.setup_at||!c.setup_journal_at)return false;const delta=Date.parse(c.setup_journal_at)-Date.parse(c.setup_at);return delta>=0&&delta<=15*60000;}
