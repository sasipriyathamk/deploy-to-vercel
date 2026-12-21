import { z } from "zod/v4";
export const ResearchAiSchema=z.object({
  classification:z.enum(["catalyst_to_verify","risk_to_verify","mixed","insufficient_evidence"]),
  summary:z.string().trim().min(1).max(380),
  observations:z.array(z.object({text:z.string().trim().min(1).max(220),sources:z.array(z.string().max(80)).min(1).max(4)})).max(3),
  milestones:z.string().trim().min(1).max(280),
  gaps:z.array(z.string().trim().min(1).max(150)).max(4),
  nextCheck:z.string().trim().min(1).max(200),
});
export type ResearchAiResult=z.infer<typeof ResearchAiSchema>;
export type ResearchAiView={status:string;attemptAt:string|null;generatedAt:string|null;asOf:string|null;model:string|null;result:ResearchAiResult|null;costUsd:number|null};
