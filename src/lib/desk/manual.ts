import { sql } from "drizzle-orm";
import { z } from "zod";
import type { AppDb } from "@/lib/db";
import { asRows } from "@/lib/db/rows";
import { blank, type Notes } from "./model";
const slider = z.number().int().min(0).max(100).nullable();
const note = z.string().trim().max(3000);
export const input = z
  .object({
    social: slider,
    fomo: slider,
    manual: slider,
    intel: z.number().int().min(0).max(1000000).nullable(),
    socialNotes: note,
    fomoText: note,
    deepnetsNotes: note,
    lesson: note,
    reason: z
      .string()
      .trim()
      .max(220)
      .regex(/^[^\r\n]*$/),
    status: z.enum(["Unreviewed", "Reviewed", "Needs follow-up"]),
    editor: z.string().trim().min(1).max(60),
    revision: z.number().int().nonnegative(),
    safetyChecked: z.boolean(),
    socialChecked: z.boolean(),
    thesisChecked: z.boolean(),
  })
  .refine(
    (r) =>
      (r.manual == null || r.reason.length > 0) &&
      (r.status !== "Reviewed" || r.manual != null),
  );
export async function notes(db: AppDb, mint: string) {
  const [row] = asRows<Notes>(
    await db.execute(sql`
 select (select jsonb_agg(x order by revision desc) from (select revision,body->>'lesson' lesson,body->>'manual_reason' reason,body->>'manual_score' score,body->>'review_status' status,extract(epoch from updated_at)*1000 stamp from desk_review_history where mint=c.mint order by revision desc limit 10) x) history,d.social_score social,d.fomo_score fomo,d.manual_score manual,d.deepnets_intel_count intel,
 d.social_notes "socialNotes",d.fomo_text "fomoText",d.deepnets_notes "deepnetsNotes",d.lesson,
 d.manual_reason reason,d.review_status status,d.editor,d.revision,d.safety_checked "safetyChecked",d.thesis_checked "thesisChecked",d.social_checked "socialChecked",
 (extract(epoch from d.updated_at)*1000)::float8 updated
 from conf80_locks c left join desk_manual_inputs d using(mint) where c.mint=${mint}`),
  );
  return row?.revision ? row : row ? blank : null;
}
export async function save(db: AppDb, mint: string, r: z.infer<typeof input>) {
  const [saved] = asRows<{ revision: number; updated: number }>(
    await db.execute(sql`
 with saved as (insert into desk_manual_inputs as d(mint,social_score,social_notes,fomo_score,fomo_text,deepnets_intel_count,deepnets_notes,manual_score,manual_reason,review_status,lesson,safety_checked,thesis_checked,social_checked,editor)
 select mint,${r.social},${r.socialNotes},${r.fomo},${r.fomoText},${r.intel},${r.deepnetsNotes},${r.manual},${r.reason},${r.status},${r.lesson},${r.safetyChecked},${r.thesisChecked},${r.socialChecked},${r.editor} from conf80_locks where mint=${mint}
 on conflict(mint) do update set social_score=excluded.social_score,social_notes=excluded.social_notes,
 fomo_score=excluded.fomo_score,fomo_text=excluded.fomo_text,deepnets_intel_count=excluded.deepnets_intel_count,deepnets_notes=excluded.deepnets_notes,
 manual_score=excluded.manual_score,manual_reason=excluded.manual_reason,review_status=excluded.review_status,lesson=excluded.lesson,
 safety_checked=excluded.safety_checked,thesis_checked=excluded.thesis_checked,social_checked=excluded.social_checked,
 editor=excluded.editor,updated_at=now(),revision=d.revision+1 where d.revision=${r.revision}
 returning *) insert into desk_review_history select mint,revision,updated_at,to_jsonb(saved) from saved returning revision,(extract(epoch from updated_at)*1000)::float8 updated`),
  );
  return saved;
}
