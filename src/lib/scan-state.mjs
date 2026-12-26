// One statement keeps the displayed scan and its candidate statuses consistent.
export const scanStateSql = `
select a.state, (select count(*)::int from keel_candidates where status='Review') review,
 (select jsonb_object_agg(k.mint||':'||k.lock_id,k.status)
  from jsonb_array_elements(a.state->'scan') e
  join keel_candidates k on k.mint=e->>'mint' and k.lock_id=(e#>>'{facts,lockId}')::bigint
 ) statuses from keel_agent a where a.id=1`;

export function scanState({ state, review, statuses }) {
  return {
    ...state,
    intake: { added: 0, ...state.intake, review },
    scan: (state.scan ?? []).map((x) => {
      const status = statuses?.[x.mint + ":" + x.facts?.lockId];
      return status === "Expired" || (!status && x.kind === "Wait" && x.retry === false)
        ? { ...x, kind: "Expired", retry: false }
        : x;
    }),
  };
}
