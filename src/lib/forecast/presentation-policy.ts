/** This is a display policy only. The archived v3 model and internal callers retain their behavior.
 * The old loader selects a latest token_score_history row without an immutable quote receipt/pool
 * or frozen feature cut-off; a date and non-null score are not proof of point-in-time provenance. */
export const FORECAST_ABSTENTION={
 title:"Numeric forecast withheld",
 reason:"No verified point-in-time model input anchor is retained by this live forecast path, and the model is not prospectively validated for live display.",
 note:"Stored market observations, lifecycle and lock evidence remain available. This is not a negative token outcome or a change to eligibility/scoring.",
} as const;
export async function loadForecastForPresentation<T>(publicPresentation:boolean,loadArchiveModel:()=>Promise<T>):Promise<T|null>{
 return publicPresentation?null:loadArchiveModel();
}
