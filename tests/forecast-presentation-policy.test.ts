import {describe,it,expect,vi} from "vitest";
import {FORECAST_ABSTENTION,loadForecastForPresentation} from "../src/lib/forecast/presentation-policy";
import {readFileSync} from "node:fs";
const read=(path:string)=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
describe("live forecast abstention",()=>{
 it("does not even invoke the archived loader in public presentation, but internal callers retain their exact result",async()=>{
  const result={status:"ok",forecastAt:"2026-12-31T15:00:00Z",risk6h:{pDrop70:.42}};
  const load=vi.fn(async()=>result);
  expect(await loadForecastForPresentation(true,load)).toBeNull();expect(load).not.toHaveBeenCalled();
  expect(await loadForecastForPresentation(false,load)).toBe(result);expect(load).toHaveBeenCalledOnce();
  expect(FORECAST_ABSTENTION.reason).toContain("point-in-time");expect(FORECAST_ABSTENTION.note).toContain("not a negative token outcome");
 });
 it("canonical overview skips legacy query and cards; legacy public pages opt into abstention",()=>{
  const canonical=read('src/app/tokens/[mint]/page.tsx');expect(canonical).not.toContain('loadTokenForecast');expect(canonical).toContain('<ForecastAbstention');
  for(const route of ['src/app/v01/[mint]/page.tsx','src/app/v1/[mint]/page.tsx']){const s=read(route);expect(s).toContain('publicPresentation:true');expect(s).toContain('<ForecastAbstention');expect(s).not.toContain('<ForecastCard');}
  expect(read('src/app/v01/[mint]/page.tsx')).not.toContain('"25.8%"');
  for(const route of ['src/app/api/v01/tokens/[mint]/route.ts','src/app/api/v1/tokens/[mint]/route.ts'])expect(read(route)).toMatch(/publicPresentation:\s*true/);
  const v1api=read('src/app/api/v1/tokens/[mint]/route.ts');expect(v1api).toContain('forecast:null,v01Signals:null');expect(v1api).toContain('withheld_unverified_anchor');
 });
});
