import {unstable_cache} from "next/cache";
import {getDb} from "@/lib/db";
import {loadCoverage,type CoverageHours} from "./coverage";
export const coverageSnapshot=(hours:CoverageHours)=>unstable_cache(async()=>loadCoverage(await getDb(),hours),["keel-coverage-v1",String(hours)],{revalidate:30})();
